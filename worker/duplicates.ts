import type { Transaction } from "../shared/model";
import { parseEmail } from "../shared/parser";
import { HttpError, type Env } from "./auth";

export interface Decision {
  first_id: string;
  second_id: string;
  decision: "combined" | "separate";
}
const key = (a: string, b: string) => [a, b].sort().join("/");
const merchant = (s: string) =>
  s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export function possibleMatch(a: Transaction, b: Transaction) {
  return (
    a.source !== b.source &&
    a.amountMinor === b.amountMinor &&
    a.currency === b.currency &&
    a.direction === b.direction &&
    a.flow === b.flow &&
    merchant(a.merchant) === merchant(b.merchant) &&
    Math.abs(Date.parse(a.occurredAt) - Date.parse(b.occurredAt)) <= 120000
  );
}
// Restrict comparisons to matching merchant/money/flow groups, rather than
// comparing every transaction in the owner's history with every other one.
function bucket(t: Transaction) {
  return JSON.stringify([
    merchant(t.merchant),
    t.amountMinor,
    t.currency,
    t.direction,
    t.flow,
  ]);
}
function grouped<T extends { original: Transaction }>(records: T[]) {
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const id = bucket(record.original);
    const group = groups.get(id) ?? [];
    group.push(record);
    groups.set(id, group);
  }
  return groups;
}
export function clearMatch(a: Transaction, b: Transaction) {
  if (
    !possibleMatch(a, b) ||
    !a.instrumentId ||
    a.instrumentId !== b.instrumentId ||
    a.timeBasis !== "payment" ||
    b.timeBasis !== "payment" ||
    ![
      "apple_pay_tap",
      "apple_pay_refund",
      "physical_card",
      "online_card",
    ].includes(a.route) ||
    ![
      "apple_pay_tap",
      "apple_pay_refund",
      "physical_card",
      "online_card",
    ].includes(b.route) ||
    (a.reference && b.reference && a.reference !== b.reference)
  )
    return false;
  const precision =
    a.timePrecision === "minute" || b.timePrecision === "minute" ? 60000 : 1000;
  return (
    Math.floor(Date.parse(a.occurredAt) / precision) ===
    Math.floor(Date.parse(b.occurredAt) / precision)
  );
}

export async function duplicateState(env: Env, ownerId: string) {
  const [rows, decisions, evidence] = await Promise.all([
    env.DB.prepare(
      "SELECT original_json,overrides_json FROM transactions WHERE owner_id=? ORDER BY created_at DESC, rowid DESC LIMIT 5000",
    )
      .bind(ownerId)
      .all<{ original_json: string; overrides_json: string }>(),
    env.DB.prepare(
      "SELECT first_id,second_id,decision FROM duplicate_decisions WHERE owner_id=?",
    )
      .bind(ownerId)
      .all<Decision>(),
    // Old records did not retain timestamp precision. Recover it from their
    // redacted source text rather than guessing that :00 meant minute precision.
    env.DB.prepare(
      "SELECT e.transaction_id,e.evidence_json,e.source FROM event_results e JOIN (SELECT id FROM transactions WHERE owner_id=? ORDER BY created_at DESC,rowid DESC LIMIT 5000) t ON t.id=e.transaction_id",
    )
      .bind(ownerId)
      .all<{
        transaction_id: string;
        evidence_json: string;
        source: Transaction["source"];
      }>(),
  ]);
  const precision = new Map<string, Transaction["timePrecision"]>();
  const sources = new Map<string, Set<Transaction["source"]>>();
  const originals = new Map(
    rows.results.map((row) => {
      const original = JSON.parse(row.original_json) as Transaction;
      return [original.id, original] as const;
    }),
  );
  for (const row of evidence.results) {
    const allSources =
      sources.get(row.transaction_id) ?? new Set<Transaction["source"]>();
    allSources.add(row.source);
    sources.set(row.transaction_id, allSources);
    const original = originals.get(row.transaction_id);
    if (
      row.source !== "bank_email" ||
      original?.source !== "bank_email" ||
      original.timePrecision
    )
      continue;
    const input = JSON.parse(row.evidence_json);
    if (
      typeof input.body !== "string" ||
      typeof input.subject !== "string" ||
      !["dbs", "posb"].includes(input.provider)
    )
      continue;
    const result = parseEmail({
      body: input.body,
      subject: input.subject,
      provider: input.provider,
      receivedAt: input.emailReceivedAt,
    });
    if (result.outcome === "parsed")
      precision.set(row.transaction_id, result.transaction.timePrecision);
  }
  const records = rows.results.reverse().map((row) => {
    const original = JSON.parse(row.original_json) as Transaction;
    original.timePrecision ??= precision.get(original.id);
    const allSources =
      sources.get(original.id) ?? new Set<Transaction["source"]>();
    allSources.add(original.source);
    return {
      original,
      effective: {
        ...original,
        ...JSON.parse(row.overrides_json),
        sources: [...allSources],
      } as Transaction,
      edited: row.overrides_json !== "{}",
    };
  });
  return { records, decisions: decisions.results };
}

export function projectDuplicates(
  state: Awaited<ReturnType<typeof duplicateState>>,
) {
  const { records, decisions } = state;
  const byId = new Map(records.map((r) => [r.original.id, r]));
  const rules = new Map(
    decisions.map((d) => [key(d.first_id, d.second_id), d.decision]),
  );
  const order = new Map(records.map((r, index) => [r.original.id, index]));
  const pairs = new Map<string, string>();
  const hidden = new Set<string>();
  for (const d of decisions) {
    if (
      d.decision !== "combined" ||
      !byId.has(d.first_id) ||
      !byId.has(d.second_id)
    )
      continue;
    pairs.set(d.first_id, d.second_id);
    hidden.add(d.second_id);
  }
  const free = records.filter(
    (r) =>
      !pairs.has(r.original.id) &&
      !hidden.has(r.original.id) &&
      r.effective.sources!.length === 1,
  );
  const candidates = new Map<string, string[]>();
  for (const group of grouped(free).values())
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i],
          b = group[j];
        if (
          rules.has(key(a.original.id, b.original.id)) ||
          !clearMatch(a.original, b.original)
        )
          continue;
        candidates.set(a.original.id, [
          ...(candidates.get(a.original.id) ?? []),
          b.original.id,
        ]);
        candidates.set(b.original.id, [
          ...(candidates.get(b.original.id) ?? []),
          a.original.id,
        ]);
      }
  for (const r of free) {
    const id = r.original.id,
      matches = candidates.get(id) ?? [];
    if (
      pairs.has(id) ||
      hidden.has(id) ||
      matches.length !== 1 ||
      candidates.get(matches[0])?.length !== 1
    )
      continue;
    // Count edited candidates for ambiguity, but do not hide their saved edits.
    if (byId.get(matches[0])!.edited || order.get(id)! > order.get(matches[0])!)
      continue;
    pairs.set(id, matches[0]);
    hidden.add(matches[0]);
  }
  const visible = records.filter((r) => !hidden.has(r.original.id));
  const visibleGroups = grouped(visible);
  return visible
    .map((r) => {
      const id = r.original.id,
        other = pairs.get(id);
      const duplicateCandidates =
        other || r.effective.sources!.length > 1
          ? []
          : (visibleGroups.get(bucket(r.original)) ?? [])
              .filter(
                (b) =>
                  b.original.id !== id &&
                  !pairs.has(b.original.id) &&
                  b.effective.sources!.length === 1 &&
                  rules.get(key(id, b.original.id)) !== "separate" &&
                  possibleMatch(r.original, b.original),
              )
              .map((b) => b.original.id);
      return {
        ...r.effective,
        sources: other
          ? (["apple_pay", "bank_email"] as Transaction["source"][])
          : r.effective.sources,
        possibleDuplicate: duplicateCandidates.length > 0,
        duplicateCandidates,
        combinedWith: other,
        separatedWith: decisions
          .filter(
            (d) =>
              d.decision === "separate" &&
              [d.first_id, d.second_id].includes(id),
          )
          .map((d) => (d.first_id === id ? d.second_id : d.first_id)),
        duplicateDecision: other
          ? ("combined" as const)
          : decisions.some(
                (d) =>
                  d.decision === "separate" &&
                  [d.first_id, d.second_id].includes(id),
              )
            ? ("separate" as const)
            : undefined,
      };
    })
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

export async function resolveDuplicate(
  env: Env,
  ownerId: string,
  input: Record<string, unknown>,
) {
  if (
    typeof input.firstId !== "string" ||
    typeof input.secondId !== "string" ||
    !["combined", "separate", "review"].includes(String(input.decision)) ||
    input.firstId === input.secondId
  )
    throw new HttpError(
      400,
      "Choose two transactions and combine or keep separate.",
    );
  const state = await duplicateState(env, ownerId);
  const a = state.records.find((r) => r.original.id === input.firstId);
  const b = state.records.find((r) => r.original.id === input.secondId);
  if (!a || !b) throw new HttpError(404, "Transaction not found.");
  if (!possibleMatch(a.original, b.original))
    throw new HttpError(400, "Choose a possible cross-source duplicate.");
  if (input.decision === "review") {
    await env.DB.prepare(
      "DELETE FROM duplicate_decisions WHERE owner_id=? AND decision='separate' AND ((first_id=? AND second_id=?) OR (first_id=? AND second_id=?))",
    )
      .bind(ownerId, a.original.id, b.original.id, b.original.id, a.original.id)
      .run();
    return;
  }
  const views = projectDuplicates(state);
  const current = views.find((t) => t.id === a.original.id);
  if (
    !current ||
    (current.combinedWith !== b.original.id &&
      !current.duplicateCandidates?.includes(b.original.id))
  )
    throw new HttpError(409, "This pair has changed. Refresh and try again.");
  // A SQL guard prevents concurrent decisions from combining a record twice.
  await env.DB.prepare(
    `INSERT INTO duplicate_decisions(owner_id,first_id,second_id,decision)
    SELECT ?,?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM duplicate_decisions WHERE owner_id=? AND decision='combined'
      AND (first_id IN (?,?) OR second_id IN (?,?))
      AND NOT (first_id=? AND second_id=?)
    ) ON CONFLICT DO UPDATE SET first_id=excluded.first_id, second_id=excluded.second_id, decision=excluded.decision`,
  )
    .bind(
      ownerId,
      a.original.id,
      b.original.id,
      input.decision,
      ownerId,
      a.original.id,
      b.original.id,
      a.original.id,
      b.original.id,
      a.original.id,
      b.original.id,
    )
    .run();
  const saved = await env.DB.prepare(
    "SELECT decision FROM duplicate_decisions WHERE owner_id=? AND first_id=? AND second_id=?",
  )
    .bind(ownerId, a.original.id, b.original.id)
    .first<{ decision: string }>();
  if (saved?.decision !== input.decision)
    throw new HttpError(409, "This pair has changed. Refresh and try again.");
}

// Freeze already-clear pairs before considering the next arrival, then remember
// any new clear pair. A later same-source purchase must not undo a prior match.
export async function automaticDecisionStatements(
  env: Env,
  ownerId: string,
  incoming: Transaction,
) {
  const state = await duplicateState(env, ownerId);
  const additions: Decision[] = [];
  const known = new Set(
    state.decisions.map((d) => key(d.first_id, d.second_id)),
  );
  const remember = () => {
    for (const t of projectDuplicates(state)) {
      if (!t.combinedWith || known.has(key(t.id, t.combinedWith))) continue;
      const decision: Decision = {
        first_id: t.id,
        second_id: t.combinedWith,
        decision: "combined",
      };
      additions.push(decision);
      state.decisions.push(decision);
      known.add(key(t.id, t.combinedWith));
    }
  };
  remember();
  state.records.push({
    original: incoming,
    effective: { ...incoming, sources: [incoming.source] },
    edited: false,
  });
  remember();
  return additions.map((d) =>
    env.DB.prepare(
      `INSERT OR IGNORE INTO duplicate_decisions(owner_id,first_id,second_id,decision)
    SELECT ?,?,?,'combined' WHERE NOT EXISTS (
      SELECT 1 FROM duplicate_decisions WHERE owner_id=? AND decision='combined'
      AND (first_id IN (?,?) OR second_id IN (?,?))
    )`,
    ).bind(
      ownerId,
      d.first_id,
      d.second_id,
      ownerId,
      d.first_id,
      d.second_id,
      d.first_id,
      d.second_id,
    ),
  );
}
