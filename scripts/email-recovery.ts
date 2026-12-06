import { createHash } from "node:crypto";
import { parseEmail, validTimestamp } from "../shared/parser";
import type { Transaction } from "../shared/model";

export const recoverySnapshotSql = `
SELECT e.*,k.instrument_id AS bound_instrument_id,i.provider AS bound_provider,i.last4 AS bound_last4,r.transaction_id AS recovered_transaction_id
FROM events e JOIN tokens k ON k.id=e.token_id
LEFT JOIN instruments i ON i.id=k.instrument_id AND i.owner_id=e.owner_id
LEFT JOIN event_reprocessings r ON r.event_id=e.id WHERE e.source='bank_email';
SELECT id,owner_id,provider,last4 FROM instruments;
SELECT owner_id,original_json FROM transactions;
SELECT owner_id,merchant,category FROM category_rules;`;

export interface RecoverySnapshot {
  events: Record<string, any>[];
  instruments: Record<string, any>[];
  transactions: { owner_id: string; original_json: string }[];
  rules: Record<string, any>[];
}
export interface RecoveryItem {
  eventId: string;
  status: "ready" | "already_recovered";
  transaction: Transaction;
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function parseD1Results(
  output: string,
): { success: true; results: any[] }[] {
  // Wrangler's file-import path can prepend progress lines even with --json.
  const trimmed = output.trim();
  const start = trimmed.startsWith("[") ? 0 : trimmed.lastIndexOf("\n[") + 1;
  const batches = JSON.parse(trimmed.slice(start));
  if (
    !Array.isArray(batches) ||
    !batches.length ||
    batches.some((b) => b.success !== true || !Array.isArray(b.results))
  )
    throw new Error("Database response did not confirm success.");
  return batches;
}

export function planEmailRecovery(
  snapshot: RecoverySnapshot,
  prefixes: string[],
): RecoveryItem[] {
  if (!prefixes.length || prefixes.some((p) => !/^[a-f0-9]{12,64}$/.test(p)))
    throw new Error(
      "Provide explicit event IDs or prefixes of at least 12 hexadecimal characters.",
    );
  const selected = prefixes.map((prefix) => {
    const matches = snapshot.events.filter((e) => e.id.startsWith(prefix));
    if (matches.length !== 1)
      throw new Error(`Event prefix ${prefix} is missing or ambiguous.`);
    return matches[0];
  });
  if (new Set(selected.map((e) => e.id)).size !== selected.length)
    throw new Error("Each approved event must be selected exactly once.");
  const originals = snapshot.transactions.map((row) => ({
    ...JSON.parse(row.original_json),
    ownerId: row.owner_id,
  })) as Transaction[];
  const plan: RecoveryItem[] = [];
  for (const e of selected) {
    if (e.source !== "bank_email" || e.outcome !== "review" || e.transaction_id)
      throw new Error(`Event ${e.id.slice(0, 12)} is not a bank-email review.`);
    if (e.recovered_transaction_id) {
      const transaction = originals.find(
        (t) => t.id === e.recovered_transaction_id && t.ownerId === e.owner_id,
      );
      if (!transaction)
        throw new Error("Recovery audit has no matching transaction.");
      plan.push({ eventId: e.id, status: "already_recovered", transaction });
      continue;
    }
    const input = JSON.parse(e.evidence_json);
    if (
      input.version !== 1 ||
      input.source !== e.source ||
      input.eventId !== e.external_id ||
      !["dbs", "posb", "ocbc"].includes(input.provider) ||
      typeof input.subject !== "string" ||
      typeof input.body !== "string" ||
      !validTimestamp(input.emailReceivedAt) ||
      !validTimestamp(e.received_at) ||
      input.authenticationPassed !== true ||
      hash(`event/${e.owner_id}/${e.source}/${e.external_id}`) !== e.id
    )
      throw new Error(
        "Stored evidence does not match its original authenticated event.",
      );
    const result = parseEmail({
      provider: input.provider,
      subject: input.subject,
      body: input.body,
      receivedAt: input.emailReceivedAt,
    });
    if (result.outcome !== "parsed")
      throw new Error(
        `Event ${e.id.slice(0, 12)} still needs review: ${result.message}`,
      );
    const { last4, ...parsed } = result.transaction;
    if (
      e.bound_instrument_id &&
      (!e.bound_provider ||
        e.bound_provider !== parsed.provider ||
        (last4 && e.bound_last4 && last4 !== e.bound_last4))
    )
      throw new Error(
        "Recovery account does not match the bound intake instrument.",
      );
    const aliases = snapshot.instruments.filter(
      (i) =>
        i.owner_id === e.owner_id &&
        i.provider === parsed.provider &&
        last4 &&
        i.last4 === last4,
    );
    const id = hash(`${e.owner_id}/${e.source}/${e.external_id}`);
    const transaction: Transaction = {
      ...parsed,
      id,
      ownerId: e.owner_id,
      instrumentId:
        e.bound_instrument_id ?? (aliases.length === 1 ? aliases[0].id : null),
      receivedAt: e.received_at,
      possibleDuplicate: false,
    };
    const rule = snapshot.rules.find(
      (r) =>
        r.owner_id === e.owner_id &&
        r.merchant === transaction.merchant.toLowerCase(),
    );
    if (rule) transaction.category = rule.category;
    const overlaps = [...originals, ...plan.map((p) => p.transaction)].filter(
      (t) =>
        t.ownerId === transaction.ownerId &&
        (t.id === id ||
          (t.amountMinor === transaction.amountMinor &&
            t.currency === transaction.currency &&
            t.direction === transaction.direction &&
            (t.source === "apple_pay" ||
              t.merchant.toLowerCase() ===
                transaction.merchant.toLowerCase()))),
    );
    if (overlaps.length)
      throw new Error(
        `Event ${e.id.slice(0, 12)} overlaps an existing/planned transaction; inspect before recovery.`,
      );
    plan.push({ eventId: e.id, status: "ready", transaction });
  }
  return plan;
}

const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;
export function recoveryInsertSql(
  plan: RecoveryItem[],
  processedAt: string,
): string | null {
  if (!validTimestamp(processedAt))
    throw new Error("Invalid recovery timestamp.");
  const rows = plan.filter((p) => p.status === "ready");
  if (!rows.length) return null;
  return (
    "INSERT INTO event_reprocessings(event_id,transaction_id,transaction_json,message,processed_at) VALUES\n" +
    rows
      .map((p) =>
        [
          p.eventId,
          p.transaction.id,
          JSON.stringify(p.transaction),
          "Stored email recovered with the updated parser; original evidence retained.",
          processedAt,
        ]
          .map(sqlString)
          .join(","),
      )
      .map((row) => `(${row})`)
      .join(",\n") +
    ";"
  );
}
