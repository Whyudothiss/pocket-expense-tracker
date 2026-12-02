import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  planEmailRecovery,
  recoveryInsertSql,
  recoverySnapshotSql,
  parseD1Results,
} from "./email-recovery";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const remote = args.includes("--remote");
const prefixes = args.filter((a) => !["--apply", "--remote"].includes(a));
function execute(extra: string[]) {
  try {
    const output = execFileSync(
      "./node_modules/.bin/wrangler",
      [
        "d1",
        "execute",
        "DB",
        remote ? "--remote" : "--local",
        "--json",
        ...extra,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 20 * 1024 * 1024,
      },
    );
    return parseD1Results(output);
  } catch {
    // SQL and query output contain private evidence. Do not echo errors/payloads.
    throw new Error(
      "Database operation failed. No private evidence printed; inspect the saved recovery audit before retrying.",
    );
  }
}
function snapshot() {
  const batches = execute(["--command", recoverySnapshotSql]);
  if (batches.length !== 4) throw new Error("Incomplete recovery snapshot.");
  const [events, instruments, transactions, rules] = batches.map(
    (b) => b.results,
  );
  return { events, instruments, transactions, rules };
}
try {
  const plan = planEmailRecovery(snapshot(), prefixes);
  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "preview",
        events: plan.map((p) => ({
          event: p.eventId.slice(0, 12),
          status: p.status,
          amountMinor: p.transaction.amountMinor,
          currency: p.transaction.currency,
          direction: p.transaction.direction,
          flow: p.transaction.flow,
          channel: p.transaction.channel,
          timeBasis: p.transaction.timeBasis,
          instrumentMapped: Boolean(p.transaction.instrumentId),
        })),
      },
      null,
      2,
    ),
  );
  const sql = apply ? recoveryInsertSql(plan, new Date().toISOString()) : null;
  if (sql) {
    const directory = await mkdtemp(join(tmpdir(), "pocket-email-recovery-"));
    try {
      const path = join(directory, "recover.sql");
      await writeFile(path, sql, { mode: 0o600 });
      execute(["--file", path]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    const verified = planEmailRecovery(snapshot(), prefixes);
    if (verified.some((p) => p.status !== "already_recovered"))
      throw new Error("Recovery verification incomplete.");
    console.log(
      `Verified ${verified.length} recovered events, each with its own transaction and immutable audit link.`,
    );
  } else if (apply)
    console.log(
      "All selected events were already recovered; no writes needed.",
    );
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
