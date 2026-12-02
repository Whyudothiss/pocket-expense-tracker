import {
  CATEGORIES,
  type Transaction,
  type Source,
  type Category,
} from "../shared/model";
import {
  parseApplePay,
  parseEmail,
  redactEvidence,
  validTimestamp,
  type ParseResult,
} from "../shared/parser";
import { body, digest, HttpError, json, type Env } from "./auth";

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export function effective(row: {
  original_json: string;
  overrides_json: string;
}): Transaction {
  return {
    ...JSON.parse(row.original_json),
    ...JSON.parse(row.overrides_json),
  };
}
export async function transactions(env: Env, ownerId: string) {
  const rows = await env.DB.prepare(
    "SELECT original_json,overrides_json FROM transactions WHERE owner_id=? ORDER BY created_at DESC LIMIT 5000",
  )
    .bind(ownerId)
    .all<{ original_json: string; overrides_json: string }>();
  return rows.results
    .map(effective)
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}
export async function ingest(request: Request, env: Env): Promise<Response> {
  const bearer = request.headers
    .get("Authorization")
    ?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!bearer) throw new HttpError(401, "Intake token required.");
  const token = await env.DB.prepare(
    "SELECT * FROM tokens WHERE hash=? AND revoked_at IS NULL",
  )
    .bind(await digest(bearer))
    .first<{
      id: string;
      owner_id: string;
      source: Source;
      instrument_id: string | null;
    }>();
  if (!token) throw new HttpError(401, "Intake token is invalid or revoked.");
  // A short per-owner lease prevents simultaneous Wallet/email arrivals from
  // racing the cross-source match. Busy intake is retried with the same eventId.
  const lease = crypto.randomUUID();
  const lock = await env.DB.prepare(
    "INSERT INTO ingestion_locks(owner_id,lease,expires_at) VALUES(?,?,?) ON CONFLICT(owner_id) DO UPDATE SET lease=excluded.lease,expires_at=excluded.expires_at WHERE ingestion_locks.expires_at<? RETURNING lease",
  )
    .bind(token.owner_id, lease, Date.now() + 60000, Date.now())
    .first<{ lease: string }>();
  if (!lock)
    throw new HttpError(
      503,
      "Another event is being stored. Retry this unchanged event automatically.",
    );
  try {
    return await ingestOwned(request, env, token);
  } finally {
    await env.DB.prepare(
      "DELETE FROM ingestion_locks WHERE owner_id=? AND lease=?",
    )
      .bind(token.owner_id, lease)
      .run();
  }
}

async function ingestOwned(
  request: Request,
  env: Env,
  token: {
    id: string;
    owner_id: string;
    source: Source;
    instrument_id: string | null;
  },
): Promise<Response> {
  const input = await body(request);
  if (
    input.version !== 1 ||
    input.source !== token.source ||
    typeof input.eventId !== "string" ||
    !/^[A-Za-z0-9:_-]{1,160}$/.test(input.eventId)
  )
    throw new HttpError(
      400,
      "Use version 1, the token’s source and a stable eventId.",
    );
  const hash = await digest(canonical(input));
  const existing = await env.DB.prepare(
    "SELECT payload_hash,outcome,message,transaction_id FROM event_results WHERE owner_id=? AND source=? AND external_id=?",
  )
    .bind(token.owner_id, token.source, input.eventId)
    .first<{
      payload_hash: string;
      outcome: string;
      message: string;
      transaction_id: string | null;
    }>();
  if (existing) {
    if (existing.payload_hash !== hash)
      throw new HttpError(
        409,
        "This eventId already has different evidence. Reuse its original payload when retrying.",
      );
    return json({
      duplicate: true,
      outcome: existing.outcome,
      message: existing.message,
      transactionId: existing.transaction_id,
    });
  }
  const now = new Date().toISOString();
  const boundInstrument = token.instrument_id
    ? await env.DB.prepare(
        "SELECT * FROM instruments WHERE id=? AND owner_id=?",
      )
        .bind(token.instrument_id, token.owner_id)
        .first<{ id: string; provider: string; last4: string | null }>()
    : null;
  if (token.source === "apple_pay" && !boundInstrument)
    throw new HttpError(400, "Bind the Wallet token to a card during setup.");
  let parsed: ParseResult;
  if (token.source === "apple_pay")
    parsed = parseApplePay(input, boundInstrument!.provider, now);
  else {
    if (
      !["dbs", "posb"].includes(String(input.provider)) ||
      typeof input.subject !== "string" ||
      input.subject.length > 240 ||
      typeof input.body !== "string" ||
      input.body.length > 14000 ||
      !validTimestamp(input.emailReceivedAt) ||
      Date.parse(input.emailReceivedAt) > Date.now() + 300000
    )
      throw new HttpError(
        400,
        "Bank email needs provider, subject, body and a timezone-aware emailReceivedAt.",
      );
    const domain =
      typeof input.sender === "string"
        ? input.sender.toLowerCase().match(/@([a-z0-9.-]+)>?$/)?.[1]
        : null;
    if (
      !domain ||
      !["dbs.com", "dbs.com.sg", "posb.com", "posb.com.sg"].includes(domain) ||
      input.authenticationPassed !== true
    )
      throw new HttpError(
        400,
        "The Gmail adapter must validate an allowed bank sender and Gmail authentication results.",
      );
    parsed = parseEmail({
      provider: input.provider as "dbs" | "posb",
      subject: input.subject,
      body: input.body,
      receivedAt: input.emailReceivedAt,
    });
    if (boundInstrument && boundInstrument.provider !== input.provider)
      throw new HttpError(
        400,
        "Email provider does not match the bound instrument.",
      );
  }
  let instrumentId = boundInstrument?.id ?? null;
  let normalized: Transaction | null = null;
  if (parsed.outcome === "parsed") {
    const item = parsed.transaction;
    if (
      item.last4 &&
      boundInstrument?.last4 &&
      item.last4 !== boundInstrument.last4
    )
      parsed = {
        outcome: "review",
        message: "Alert account digits do not match the token’s instrument.",
      };
    else {
      if (!instrumentId && item.last4) {
        const matches = await env.DB.prepare(
          "SELECT id FROM instruments WHERE owner_id=? AND provider=? AND last4=?",
        )
          .bind(token.owner_id, item.provider, item.last4)
          .all<{ id: string }>();
        if (matches.results.length === 1) instrumentId = matches.results[0].id;
      }
      const { last4: _last4, ...transaction } = item;
      const id = await digest(
        `${token.owner_id}/${token.source}/${input.eventId}`,
      );
      normalized = {
        ...transaction,
        id,
        ownerId: token.owner_id,
        instrumentId,
        receivedAt: now,
        possibleDuplicate: false,
      };
      const rule = await env.DB.prepare(
        "SELECT category FROM category_rules WHERE owner_id=? AND merchant=?",
      )
        .bind(token.owner_id, normalized.merchant.toLowerCase())
        .first<{ category: Category }>();
      if (rule) normalized.category = rule.category;
    }
  }
  let transactionId = normalized?.id ?? null;
  // Only merge cross-source events with the same known card, exact amount,
  // currency and merchant, and explicit payment timestamps. Email receipt time
  // is never treated as payment time. Multiple candidates stay separate/reviewable.
  const originals = normalized
    ? (
        await env.DB.prepare(
          "SELECT original_json FROM transactions WHERE owner_id=? ORDER BY created_at DESC LIMIT 5000",
        )
          .bind(token.owner_id)
          .all<{ original_json: string }>()
      ).results.map((row) => JSON.parse(row.original_json) as Transaction)
    : [];
  if (
    normalized &&
    normalized.instrumentId &&
    normalized.timeBasis === "payment"
  ) {
    const candidates = originals.filter(
      (t) =>
        t.source !== token.source &&
        t.instrumentId === normalized!.instrumentId &&
        t.amountMinor === normalized!.amountMinor &&
        t.currency === normalized!.currency &&
        t.direction === normalized!.direction &&
        t.flow === normalized!.flow &&
        t.merchant.toLowerCase() === normalized!.merchant.toLowerCase() &&
        t.timeBasis === "payment" &&
        t.occurredAt === normalized!.occurredAt,
    );
    if (candidates.length === 1) {
      const paired = await env.DB.prepare(
        "SELECT id FROM event_results WHERE transaction_id=? AND source=?",
      )
        .bind(candidates[0].id, token.source)
        .first();
      if (!paired) transactionId = candidates[0].id;
      else normalized.possibleDuplicate = true;
    } else if (candidates.length > 1) normalized.possibleDuplicate = true;
  }
  if (normalized && transactionId === normalized.id) {
    const near = originals.some(
      (t) =>
        t.source !== token.source &&
        t.amountMinor === normalized!.amountMinor &&
        t.currency === normalized!.currency &&
        t.direction === normalized!.direction &&
        t.flow === normalized!.flow &&
        t.merchant.toLowerCase() === normalized!.merchant.toLowerCase() &&
        Math.abs(
          Date.parse(t.occurredAt) - Date.parse(normalized!.occurredAt),
        ) <= 120000,
    );
    normalized.possibleDuplicate ||= near;
  }
  const eventId = await digest(
    `event/${token.owner_id}/${token.source}/${input.eventId}`,
  );
  const statements: D1PreparedStatement[] = [];
  if (normalized && transactionId === normalized.id) {
    statements.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO transactions(id,owner_id,original_json,created_at) VALUES(?,?,?,?)",
      ).bind(normalized.id, token.owner_id, JSON.stringify(normalized), now),
    );
  }
  // Security emails retain no subject/body. Other evidence is redacted before storage.
  const evidence =
    parsed.outcome === "excluded"
      ? JSON.stringify({
          version: 1,
          source: token.source,
          eventId: input.eventId,
          excluded: true,
        })
      : redactEvidence(input);
  statements.push(
    env.DB.prepare(
      "INSERT OR IGNORE INTO events(id,owner_id,token_id,source,external_id,payload_hash,evidence_json,received_at,route,outcome,message,transaction_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(
      eventId,
      token.owner_id,
      token.id,
      token.source,
      input.eventId,
      hash,
      evidence,
      now,
      parsed.outcome === "parsed"
        ? parsed.transaction.route
        : (parsed.route ?? null),
      parsed.outcome,
      parsed.message,
      transactionId,
    ),
  );
  statements.push(
    env.DB.prepare(
      "UPDATE tokens SET last_seen_at=?,last_message=? WHERE id=?",
    ).bind(now, parsed.message, token.id),
  );
  await env.DB.batch(statements);
  const saved = await env.DB.prepare(
    "SELECT payload_hash,outcome,transaction_id FROM event_results WHERE id=?",
  )
    .bind(eventId)
    .first<{
      payload_hash: string;
      outcome: string;
      transaction_id: string | null;
    }>();
  if (saved?.payload_hash !== hash)
    throw new HttpError(409, "Conflicting retry payload.");
  return json(
    {
      eventId,
      outcome: saved!.outcome,
      transactionId: saved!.transaction_id,
      message: parsed.message,
    },
    201,
  );
}

export function validateEdits(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = new Set([
    "merchant",
    "category",
    "note",
    "flow",
    "excluded",
    "amountMinor",
    "currency",
    "rememberCategory",
  ]);
  if (Object.keys(input).some((k) => !allowed.has(k)))
    throw new HttpError(400, "Unsupported transaction edit.");
  if (
    input.merchant !== undefined &&
    (typeof input.merchant !== "string" ||
      !input.merchant.trim() ||
      input.merchant.length > 120)
  )
    throw new HttpError(400, "Invalid merchant.");
  if (
    input.note !== undefined &&
    (typeof input.note !== "string" || input.note.length > 500)
  )
    throw new HttpError(400, "Note must be at most 500 characters.");
  if (
    input.category !== undefined &&
    !CATEGORIES.includes(input.category as Category)
  )
    throw new HttpError(400, "Invalid category.");
  if (
    input.flow !== undefined &&
    !["expense", "income", "transfer", "refund"].includes(String(input.flow))
  )
    throw new HttpError(400, "Invalid transaction type.");
  if (input.excluded !== undefined && typeof input.excluded !== "boolean")
    throw new HttpError(400, "Invalid exclusion flag.");
  if (
    input.amountMinor !== undefined &&
    (!Number.isSafeInteger(input.amountMinor) || Number(input.amountMinor) <= 0)
  )
    throw new HttpError(400, "Invalid monetary amount.");
  if (
    input.currency !== undefined &&
    (typeof input.currency !== "string" ||
      !Intl.supportedValuesOf("currency").includes(input.currency))
  )
    throw new HttpError(400, "Invalid currency.");
  const { rememberCategory: _, ...edits } = input;
  return edits;
}
