import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker/index";
import { digest, newSession, type Env } from "../worker/auth";
import { SESSION_IDLE_MS, SESSION_MAX_MS } from "../shared/session";
import { canonical } from "../worker/store";
import { redactEvidence } from "../shared/parser";
import {
  planEmailRecovery,
  recoveryInsertSql,
  recoverySnapshotSql,
  parseD1Results,
} from "../scripts/email-recovery";
import {
  completedCard,
  receivedPayNow,
  sentPayNow,
  netsScanPay,
} from "./fixtures/dbs-email";

/** Run real schema and SQL against SQLite; only D1's transport is adapted. */
class SQLiteD1 {
  sqlite = new DatabaseSync(":memory:");
  prepare(sql: string) {
    const prepare = (values: unknown[] = []) => ({
      bind: (...next: unknown[]) => prepare(next),
      first: async () =>
        this.sqlite.prepare(sql).get(...(values as never[])) ?? null,
      all: async () => ({
        results: this.sqlite.prepare(sql).all(...(values as never[])),
        success: true,
      }),
      run: async () => {
        const result = this.sqlite.prepare(sql).run(...(values as never[]));
        return { meta: { changes: Number(result.changes) }, success: true };
      },
    });
    return prepare();
  }
  async batch(statements: { run: () => Promise<unknown> }[]) {
    this.sqlite.exec("BEGIN");
    try {
      const result = [];
      for (const s of statements) result.push(await s.run());
      this.sqlite.exec("COMMIT");
      return result;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
}
const walletToken = "b".repeat(64),
  gmailToken = "c".repeat(64),
  session = "a".repeat(64),
  otherSession = "d".repeat(64);
async function fixture() {
  const db = new SQLiteD1();
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0001_mvp.sql", import.meta.url),
      "utf8",
    ),
  );
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0002_session_activity.sql", import.meta.url),
      "utf8",
    ),
  );
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0003_email_reprocessing.sql", import.meta.url),
      "utf8",
    ),
  );
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0004_monthly_budgets.sql", import.meta.url),
      "utf8",
    ),
  );
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0005_duplicate_decisions.sql", import.meta.url),
      "utf8",
    ),
  );
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0006_ocbc_instruments.sql", import.meta.url),
      "utf8",
    ),
  );
  db.sqlite.exec(
    "INSERT INTO users VALUES('me','Alex'),('partner','Jamie'); INSERT INTO instruments VALUES('card-1','me','DBS card','dbs','1234'),('card-2','partner','POSB card','posb','5678');",
  );
  for (const [secret, owner] of [
    [session, "me"],
    [otherSession, "partner"],
  ])
    await db
      .prepare(
        "INSERT INTO sessions(hash,owner_id,expires_at,last_active_at) VALUES(?,?,?,?)",
      )
      .bind(await digest(secret), owner, Date.now() + 3600000, Date.now())
      .run();
  for (const [id, secret, source, instrument] of [
    ["wallet", walletToken, "apple_pay", "card-1"],
    ["gmail", gmailToken, "bank_email", null],
  ])
    await db
      .prepare(
        "INSERT INTO tokens(id,owner_id,hash,source,label,instrument_id,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .bind(
        id,
        "me",
        await digest(secret!),
        source,
        id,
        instrument,
        new Date().toISOString(),
      )
      .run();
  const env = {
    DB: db as unknown as D1Database,
    APP_ORIGIN: "http://localhost:8787",
    ASSETS: { fetch: async () => new Response("asset") },
  } as Env;
  const call = (
    path: string,
    method = "GET",
    value?: unknown,
    headers: Record<string, string> = {},
  ) =>
    worker.fetch(
      new Request("http://localhost:8787/api" + path, {
        method,
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: `expense_session=${session}`,
          ...(value ? { "Content-Type": "application/json" } : {}),
          ...headers,
        },
        body: value ? JSON.stringify(value) : undefined,
      }),
      env,
    );
  const intake = (value: Record<string, unknown>, token = walletToken) =>
    call("/ingest", "POST", value, {
      Authorization: `Bearer ${token}`,
      Cookie: "",
    });
  return { db, env, call, intake };
}
const wallet = (id = "wallet-1") => ({
  version: 1,
  source: "apple_pay",
  eventId: id,
  amount: "12.34",
  currency: "SGD",
  merchant: "TEST CAFE",
  occurredAt: new Date(Date.now() - 30000).toISOString(),
});
const email = (id = "gmail:sample") => ({
  version: 1,
  source: "bank_email",
  eventId: id,
  provider: "dbs",
  sender: "SYNTHETIC-SENDER@dbs.com",
  authenticationPassed: true,
  subject: "Transaction alert",
  body: "You have sent SGD 25.00 to TEST PERSON via PayNow.",
  emailReceivedAt: new Date(Date.now() - 60000).toISOString(),
});

async function historicalReview(
  f: Awaited<ReturnType<typeof fixture>>,
  payload: ReturnType<typeof email>,
) {
  const id = await digest(`event/me/bank_email/${payload.eventId}`);
  await f.db
    .prepare(
      "INSERT INTO events(id,owner_id,token_id,source,external_id,payload_hash,evidence_json,received_at,outcome,message) VALUES(?,'me','gmail','bank_email',?,?,?,?, 'review','Historical parser did not recognize this layout.')",
    )
    .bind(
      id,
      payload.eventId,
      await digest(canonical(payload)),
      redactEvidence(payload),
      new Date().toISOString(),
    )
    .run();
  return id;
}
function recoverySnapshot(f: Awaited<ReturnType<typeof fixture>>) {
  const [events, instruments, transactions, rules] = recoverySnapshotSql
    .split(";")
    .filter((s) => s.trim())
    .map((s) => f.db.sqlite.prepare(s).all());
  return { events, instruments, transactions, rules } as any;
}

test("recovery recognizes Wrangler import success after progress lines and rejects failures", () => {
  const result = [
    { success: true, results: [{ "Total queries executed": 1 }] },
  ];
  assert.deepEqual(parseD1Results(JSON.stringify(result)), result);
  assert.deepEqual(
    parseD1Results(
      "🌀 Starting import...\n🌀 Processed 1 queries.\n" +
        JSON.stringify(result),
    ),
    result,
  );
  for (const output of [
    "[]",
    '{"error":"failed"}',
    '[{"success":false,"results":[]}]',
    "progress only",
    JSON.stringify(result) + "\nfailed",
  ])
    assert.throws(() => parseD1Results(output));
});

test("audited recovery preserves source evidence, resolves UI/retries, and is idempotent", async () => {
  const f = await fixture();
  const cardPayload = {
    ...email("gmail:historical-card"),
    body: completedCard,
  };
  const cardId = await historicalReview(f, cardPayload);
  const netsId = await historicalReview(f, {
    ...email("gmail:historical-nets"),
    body: netsScanPay,
  });
  const before = f.db.sqlite.prepare("SELECT * FROM events ORDER BY id").all();
  const plan = planEmailRecovery(recoverySnapshot(f), [cardId, netsId]);
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM transactions").get()!.n,
    0,
  );
  f.db.sqlite.exec(recoveryInsertSql(plan, new Date().toISOString())!);
  assert.deepEqual(
    f.db.sqlite.prepare("SELECT * FROM events ORDER BY id").all(),
    before,
  );
  const tracker = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(tracker.transactions.length, 2);
  assert.ok(
    tracker.events.every(
      (e: any) => e.outcome === "parsed" && e.transaction_id,
    ),
  );
  assert.equal(tracker.evidence.length, 0);
  const details = (await f
    .call(`/events/${cardId}`)
    .then((r) => r.json())) as any;
  assert.equal(details.outcome, "parsed");
  assert.equal(
    details.evidence_json,
    before.find((e: any) => e.id === cardId)!.evidence_json,
  );
  const retry = await f.intake(cardPayload, gmailToken);
  assert.equal(retry.status, 200);
  const retried = (await retry.json()) as any;
  assert.equal(retried.outcome, "parsed");
  assert.equal(retried.transactionId, plan[0].transaction.id);
  assert.equal(
    (
      await f.intake({
        ...wallet("wallet:recovered-pair"),
        amount: "42.50",
        merchant: "TEST TICKET SHOP",
        occurredAt: "2026-11-28T04:18:00.000Z",
      })
    ).status,
    201,
  );
  // Both original records are now retained, while the expense is counted once.
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM transactions").get()!.n,
    3,
  );
  assert.equal(
    ((await f.call("/tracker").then((r) => r.json())) as any).transactions
      .length,
    2,
  );
  assert.equal(
    recoveryInsertSql(
      planEmailRecovery(recoverySnapshot(f), [cardId, netsId]),
      new Date().toISOString(),
    ),
    null,
  );
  assert.throws(
    () => f.db.sqlite.exec("UPDATE event_reprocessings SET message='changed'"),
    /immutable/,
  );
  assert.throws(
    () => f.db.sqlite.exec("DELETE FROM event_reprocessings"),
    /immutable/,
  );
  assert.throws(
    () => f.db.sqlite.exec("UPDATE events SET outcome='parsed'"),
    /immutable/,
  );
  const forbidden = await f.call(`/events/${cardId}`, "GET", undefined, {
    Cookie: `expense_session=${otherSession}`,
  });
  assert.equal(forbidden.status, 404);
});

test("recovery aborts atomically on owner mismatch and catches overlaps arriving after preview", async () => {
  const f = await fixture();
  const cardId = await historicalReview(f, {
    ...email("gmail:atomic-card"),
    body: completedCard,
  });
  const netsId = await historicalReview(f, {
    ...email("gmail:atomic-nets"),
    body: netsScanPay,
  });
  const plan = planEmailRecovery(recoverySnapshot(f), [cardId, netsId]);
  const invalid = structuredClone(plan);
  invalid[1].transaction.ownerId = "partner";
  assert.throws(
    () =>
      f.db.sqlite.exec(recoveryInsertSql(invalid, new Date().toISOString())!),
    /original bank-email review/,
  );
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM transactions").get()!.n,
    0,
  );
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM event_reprocessings").get()!
      .n,
    0,
  );
  await f.intake({
    ...wallet(),
    amount: "2.40",
    merchant: "ANOTHER WALLET MERCHANT",
  });
  assert.throws(
    () => f.db.sqlite.exec(recoveryInsertSql(plan, new Date().toISOString())!),
    /overlaps/,
  );
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM transactions").get()!.n,
    1,
  );
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM event_reprocessings").get()!
      .n,
    0,
  );
  assert.throws(
    () => planEmailRecovery(recoverySnapshot(f), [cardId, netsId]),
    /overlaps/,
  );
  assert.throws(
    () => planEmailRecovery(recoverySnapshot(f), [cardId, cardId]),
    /exactly once/,
  );
  assert.throws(
    () => planEmailRecovery(recoverySnapshot(f), ["f".repeat(64)]),
    /missing or ambiguous/,
  );
});

test("private APIs require authentication; intake token cannot read spending", async () => {
  const f = await fixture();
  assert.equal(
    (await f.call("/tracker", "GET", undefined, { Cookie: "" })).status,
    401,
  );
  assert.equal(
    (
      await f.call("/tracker", "GET", undefined, {
        Cookie: "",
        Authorization: `Bearer ${walletToken}`,
      })
    ).status,
    401,
  );
});
test("issued sessions use persistent protected cookies and a fixed 12-hour maximum", async (t) => {
  const now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const f = await fixture();
  const header = await newSession(
    { ...f.env, APP_ORIGIN: "https://example.test" },
    "me",
  );
  assert.match(
    header,
    /HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200; Secure$/,
  );
  const cookie = header.split(";")[0];
  const result = await f.call("/auth/me", "GET", undefined, { Cookie: cookie });
  assert.equal(result.status, 200);
  const data = (await result.json()) as any;
  assert.deepEqual(data.user, { id: "me", label: "Alex" });
  assert.deepEqual(data.session, {
    idleExpiresAt: now + SESSION_IDLE_MS,
    expiresAt: now + SESSION_MAX_MS,
    serverNow: now,
  });
});
test("reloads and polling restore the session but never renew its inactivity deadline", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const f = await fixture();
  const initial = now;
  for (const elapsed of [0, 15 * 60000, SESSION_IDLE_MS - 1]) {
    now = initial + elapsed;
    for (const path of ["/auth/me", "/tracker"]) {
      const result = await f.call(path);
      assert.equal(result.status, 200);
      assert.equal(
        ((await result.json()) as any).session.idleExpiresAt,
        initial + SESSION_IDLE_MS,
      );
    }
  }
  now = initial + SESSION_IDLE_MS;
  assert.equal((await f.call("/tracker")).status, 401);
  assert.equal((await f.call("/auth/me")).status, 401);
  assert.equal((await f.call("/session/activity", "POST", {})).status, 401);
  assert.equal(
    (
      await f.call("/budgets", "PUT", {
        month: "2026-11",
        totalMinor: 100,
        categories: [{ category: "Groceries", amountMinor: 100 }],
      })
    ).status,
    401,
  );
});
test("real activity renews only its session and cannot extend the absolute expiry", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const f = await fixture();
  const initial = now;
  await f.db
    .prepare("UPDATE sessions SET expires_at=? WHERE hash=?")
    .bind(initial + SESSION_MAX_MS, await digest(session))
    .run();
  const partner = f.db.sqlite
    .prepare("SELECT * FROM sessions WHERE hash=?")
    .get(await digest(otherSession));
  for (
    let elapsed = 20 * 60000;
    elapsed < SESSION_MAX_MS;
    elapsed += 20 * 60000
  ) {
    now = initial + elapsed;
    const result = await f.call("/session/activity", "POST", {});
    assert.equal(result.status, 200);
    assert.deepEqual(((await result.json()) as any).session, {
      idleExpiresAt: Math.min(now + SESSION_IDLE_MS, initial + SESSION_MAX_MS),
      expiresAt: initial + SESSION_MAX_MS,
      serverNow: now,
    });
  }
  assert.deepEqual(
    f.db.sqlite
      .prepare("SELECT * FROM sessions WHERE hash=?")
      .get(await digest(otherSession)),
    partner,
  );
  now = initial + SESSION_MAX_MS;
  assert.equal((await f.call("/tracker")).status, 401);
  assert.equal((await f.call("/session/activity", "POST", {})).status, 401);
});
test("activity requires the browser session and exact origin, and bypasses passkey attempt limits", async () => {
  const f = await fixture();
  assert.equal(
    (await f.call("/session/activity", "POST", {}, { Cookie: "" })).status,
    401,
  );
  assert.equal(
    (
      await f.call(
        "/session/activity",
        "POST",
        {},
        { Cookie: "", Authorization: `Bearer ${walletToken}` },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await f.call(
        "/session/activity",
        "POST",
        {},
        { Origin: "https://attacker.example" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await f.call("/session/activity", "POST", {}, { Origin: "" })).status,
    403,
  );
  for (let i = 0; i < 35; i++)
    assert.equal((await f.call("/session/activity", "POST", {})).status, 200);
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) AS count FROM rate_limits").get()!
      .count,
    0,
  );
});
test("explicit logout clears the cookie, invalidates the session and prevents restoration", async () => {
  const f = await fixture();
  const result = await f.call("/auth/logout", "POST", {});
  assert.equal(result.status, 200);
  assert.match(
    result.headers.get("Set-Cookie")!,
    /expense_session=;.*Max-Age=0/,
  );
  assert.equal((await f.call("/tracker")).status, 401);
  assert.equal((await f.call("/session/activity", "POST", {})).status, 401);
  assert.equal(
    (
      await f.call("/tracker", "GET", undefined, {
        Cookie: `expense_session=${otherSession}`,
      })
    ).status,
    200,
  );
});
test("session migration backfills sign-in time without changing users, passkeys or expiry", async () => {
  const db = new SQLiteD1();
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0001_mvp.sql", import.meta.url),
      "utf8",
    ),
  );
  db.sqlite.exec(
    "INSERT INTO users VALUES('legacy','Alex'); INSERT INTO passkeys VALUES('key','legacy','public',0,'[]'); INSERT INTO sessions VALUES('old','legacy',1800000000000);",
  );
  db.sqlite.exec(
    await readFile(
      new URL("../migrations/0002_session_activity.sql", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    { ...db.sqlite.prepare("SELECT * FROM sessions").get() },
    {
      hash: "old",
      owner_id: "legacy",
      expires_at: 1800000000000,
      last_active_at: 1800000000000 - SESSION_MAX_MS,
    },
  );
  assert.equal(
    db.sqlite
      .prepare("SELECT COUNT(*) AS count FROM passkeys WHERE owner_id='legacy'")
      .get()!.count,
    1,
  );
});
test("intake credentials bind owner, source and instrument", async () => {
  const f = await fixture();
  assert.equal(
    (await f.intake({ ...wallet(), ownerId: "partner" })).status,
    201,
  );
  const data = (await (await f.call("/tracker")).json()) as any;
  assert.equal(data.transactions[0].ownerId, "me");
  assert.equal(data.transactions[0].instrumentId, "card-1");
  assert.equal((await f.intake(email(), walletToken)).status, 400);
  assert.equal((await f.intake(wallet(), "f".repeat(64))).status, 401);
});
test("an exact retry is acknowledged once and conflicting evidence is rejected", async () => {
  const f = await fixture();
  const payload = wallet();
  assert.equal((await f.intake(payload)).status, 201);
  const retry = await f.intake(payload);
  assert.equal(retry.status, 200);
  assert.equal(((await retry.json()) as any).duplicate, true);
  assert.equal((await f.intake({ ...payload, amount: "99.00" })).status, 409);
  assert.equal(
    ((await f.call("/tracker").then((r) => r.json())) as any).transactions
      .length,
    1,
  );
});
test("genuine repeated identical purchases remain separate", async () => {
  const f = await fixture();
  const p = wallet();
  await f.intake(p);
  await f.intake({ ...p, eventId: "wallet-2" });
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 2);
});
test("supported synthetic email grammar captures incoming and outgoing transfers", async () => {
  const f = await fixture();
  for (const [verb, direction] of [
    ["received", "in"],
    ["transferred", "out"],
  ]) {
    const p = email(`gmail:${direction}`);
    p.body = `You have ${verb} SGD 25.00 ${direction === "in" ? "from" : "to"} TEST PERSON via FAST.`;
    assert.equal((await f.intake(p, gmailToken)).status, 201);
  }
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 2);
  assert.ok(data.transactions.every((t: any) => t.flow === "transfer"));
  assert.equal(data.evidence.length, 0);
});
test("parsing a synthetic alert or Wallet event never verifies coverage", async () => {
  const f = await fixture();
  await f.intake(wallet());
  await f.intake(email(), gmailToken);
  assert.equal(
    ((await f.call("/tracker").then((r) => r.json())) as any).evidence.length,
    0,
  );
});
test("DBS structured synthetic alerts persist the right counterparty, time and flow", async () => {
  const f = await fixture();
  for (const [id, body] of [
    ["card", completedCard],
    ["paynow", receivedPayNow],
    ["paynow-out", sentPayNow],
  ]) {
    const payload = { ...email(`gmail:${id}`), body };
    const response = await f.intake(payload, gmailToken);
    assert.equal(response.status, 201);
    assert.equal(((await response.json()) as any).outcome, "parsed");
    const retry = await f.intake(payload, gmailToken);
    assert.equal(retry.status, 200);
    assert.equal(((await retry.json()) as any).duplicate, true);
  }
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 3);
  const card = data.transactions.find((t: any) => t.route === "physical_card");
  assert.equal(card.merchant, "TEST TICKET SHOP");
  assert.equal(card.instrumentId, "card-1");
  assert.equal(card.amountMinor, 4250);
  assert.equal(card.occurredAt, "2026-11-28T04:18:00.000Z");
  const incoming = data.transactions.find((t: any) => t.direction === "in");
  assert.equal(incoming.merchant, "TEST SENDER");
  assert.equal(incoming.flow, "transfer");
  assert.equal(incoming.occurredAt, "2026-11-28T04:21:00.000Z");
  const outgoing = data.transactions.find((t: any) => t.route === "paynow_out");
  assert.equal(outgoing.merchant, "TEST RECIPIENT");
  assert.equal(outgoing.flow, "expense");
  assert.equal(outgoing.timeBasis, "email");
  assert.equal(outgoing.instrumentId, "card-1");
  assert.equal(data.evidence.length, 0);
});
test("NETS intake persists an account expense once, without matching a Wallet purchase", async () => {
  const f = await fixture();
  const payload = { ...email("gmail:nets"), body: netsScanPay };
  // Equal amount/merchant alone cannot merge receipt-time NETS with Wallet.
  await f.intake({ ...wallet(), amount: "2.40", merchant: "TEST COFFEE SHOP" });
  const response = await f.intake(payload, gmailToken);
  assert.equal(response.status, 201);
  assert.equal(((await response.json()) as any).outcome, "parsed");
  const retry = await f.intake(payload, gmailToken);
  assert.equal(retry.status, 200);
  assert.equal(((await retry.json()) as any).duplicate, true);
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 2);
  const nets = data.transactions.find((t: any) => t.source === "bank_email");
  assert.equal(nets.channel, "nets");
  assert.equal(nets.direction, "out");
  assert.equal(nets.flow, "expense");
  assert.equal(nets.amountMinor, 240);
  assert.equal(nets.instrumentId, "card-1");
  assert.equal(nets.timeBasis, "email");
  assert.equal(nets.occurredAt, payload.emailReceivedAt);
  assert.equal(data.evidence.length, 0);
});
test("excluded charges and ambiguous mail retain health events without transactions", async () => {
  const f = await fixture();
  for (const subject of [
    "Recurring charge",
    "Card refund",
    "Ambiguous alert",
  ]) {
    const p = email(`gmail:${subject.replaceAll(" ", "-")}`);
    p.subject = subject;
    p.body = "SGD 25.00";
    assert.equal((await f.intake(p, gmailToken)).status, 201);
  }
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 0);
  assert.equal(data.events.length, 3);
  assert.equal(
    data.events.filter((e: any) => e.outcome === "review").length,
    1,
  );
});
test("email sender checks are required and security content is not retained", async () => {
  const f = await fixture();
  assert.equal(
    (
      await f.intake(
        { ...email(), sender: "bank@attacker.example" },
        gmailToken,
      )
    ).status,
    400,
  );
  assert.equal(
    (await f.intake({ ...email(), authenticationPassed: false }, gmailToken))
      .status,
    400,
  );
  const r = await f.intake(
    { ...email(), subject: "OTP", body: "Your OTP is 123456." },
    gmailToken,
  );
  assert.equal(r.status, 201);
  const evidence = f.db.sqlite
    .prepare("SELECT evidence_json FROM events")
    .get() as any;
  assert.doesNotMatch(evidence.evidence_json, /123456|OTP/);
});
test("transaction edits persist across retries and original evidence is immutable", async () => {
  const f = await fixture();
  const p = wallet();
  const result = (await f.intake(p).then((r) => r.json())) as any;
  assert.equal(
    (
      await f.call(`/transactions/${result.transactionId}`, "PATCH", {
        category: "Food & drinks",
        merchant: "Edited merchant",
        note: "Dinner",
      })
    ).status,
    200,
  );
  await f.intake(p);
  const t = ((await f.call("/tracker").then((r) => r.json())) as any)
    .transactions[0];
  assert.equal(t.merchant, "Edited merchant");
  assert.equal(t.category, "Food & drinks");
  const original = f.db.sqlite
    .prepare("SELECT original_json FROM transactions")
    .get() as any;
  assert.match(original.original_json, /TEST CAFE/);
  assert.throws(
    () => f.db.sqlite.exec("UPDATE events SET evidence_json='{}'"),
    /immutable/,
  );
});
test("a user cannot read, edit or verify another user’s source", async () => {
  const f = await fixture();
  const r = (await f.intake(wallet()).then((r) => r.json())) as any;
  const headers = { Cookie: `expense_session=${otherSession}` };
  assert.equal(
    (
      await f.call(
        `/transactions/${r.transactionId}`,
        "PATCH",
        { note: "no" },
        headers,
      )
    ).status,
    404,
  );
  assert.equal(
    (await f.call(`/events/${r.eventId}`, "GET", undefined, headers)).status,
    404,
  );
  const data = (await f
    .call("/tracker", "GET", undefined, headers)
    .then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 0);
});
test("token revocation stops further intake", async () => {
  const f = await fixture();
  assert.equal((await f.call("/tokens/wallet", "DELETE")).status, 200);
  assert.equal((await f.intake(wallet())).status, 401);
});
test("browser mutations reject foreign origins and source fields cannot be edited", async () => {
  const f = await fixture();
  assert.equal(
    (
      await f.call(
        "/tokens",
        "POST",
        { source: "apple_pay", label: "x", instrumentId: "card-1" },
        { Origin: "https://attacker.example" },
      )
    ).status,
    403,
  );
  const result = (await f.intake(wallet()).then((r) => r.json())) as any;
  assert.equal(
    (
      await f.call(`/transactions/${result.transactionId}`, "PATCH", {
        ownerId: "partner",
      })
    ).status,
    400,
  );
});
test("coverage verification requires a real-test attestation on an actual owned event", async () => {
  const f = await fixture();
  const r = (await f.intake(wallet()).then((r) => r.json())) as any;
  const payload = {
    eventId: r.eventId,
    kind: "ios26_device",
    iosMajor: 26,
    reference: "private/iphone-real-test",
    testedAt: new Date(Date.now() - 1000).toISOString(),
    notes: "locked phone test",
    confirmRealTest: true,
  };
  assert.equal(
    (await f.call("/coverage", "POST", { ...payload, confirmRealTest: false }))
      .status,
    400,
  );
  assert.equal(
    (await f.call("/coverage", "POST", { ...payload, kind: "synthetic_email" }))
      .status,
    400,
  );
  assert.equal((await f.call("/coverage", "POST", payload)).status, 201);
  assert.equal(
    ((await f.call("/tracker").then((r) => r.json())) as any).evidence.length,
    1,
  );
});
test("budgets and category rules are owner-scoped and applied to future intake", async () => {
  const f = await fixture();
  await f.call("/budgets", "PUT", {
    month: "2026-11",
    totalMinor: 30000,
    categories: [{ category: "Food & drinks", amountMinor: 20000 }],
  });
  const r = (await f.intake(wallet()).then((r) => r.json())) as any;
  await f.call(`/transactions/${r.transactionId}`, "PATCH", {
    category: "Food & drinks",
    rememberCategory: true,
  });
  await f.intake(wallet("wallet-2"));
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.budgets[0].amount_minor, 20000);
  assert.ok(
    data.transactions.every((t: any) => t.category === "Food & drinks"),
  );
  assert.equal(
    (
      await f.call("/budgets", "PUT", {
        month: "2026-99",
        totalMinor: 100,
        categories: [{ category: "Food & drinks", amountMinor: 100 }],
      })
    ).status,
    400,
  );
});
test("monthly budget plans edit, remove and copy categories without affecting another month or owner", async () => {
  const f = await fixture();
  const source = {
    month: "2026-12",
    totalMinor: 200000,
    categories: [
      { category: "Food & drinks", amountMinor: 60000 },
      { category: "Transport", amountMinor: 20000 },
    ],
  };
  assert.equal((await f.call("/budgets", "PUT", source)).status, 200);
  const partnerHeaders = { Cookie: `expense_session=${otherSession}` };
  const partnerPlan = {
    month: "2026-12",
    totalMinor: 50000,
    categories: [{ category: "Shopping", amountMinor: 50000 }],
  };
  assert.equal(
    (await f.call("/budgets", "PUT", partnerPlan, partnerHeaders)).status,
    200,
  );
  const copied = { ...source, month: "2027-01" };
  assert.equal((await f.call("/budgets", "PUT", copied)).status, 200);
  // One save can rebalance and reduce the total, removing omitted categories.
  assert.equal(
    (
      await f.call("/budgets", "PUT", {
        ...copied,
        totalMinor: 70000,
        categories: [
          { category: "Food & drinks", amountMinor: 10000 },
          { category: "Shopping", amountMinor: 60000 },
        ],
      })
    ).status,
    200,
  );
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(
    data.monthlyBudgets.find((b: any) => b.month === "2027-01").amount_minor,
    70000,
  );
  assert.equal(
    data.monthlyBudgets.find((b: any) => b.month === "2026-12").amount_minor,
    200000,
  );
  assert.equal(
    data.budgets.find(
      (b: any) => b.month === "2026-12" && b.category === "Food & drinks",
    ).amount_minor,
    60000,
  );
  assert.equal(
    data.budgets.some(
      (b: any) => b.month === "2027-01" && b.category === "Transport",
    ),
    false,
  );
  const partner = (await f
    .call("/tracker", "GET", undefined, partnerHeaders)
    .then((r) => r.json())) as any;
  assert.deepEqual(partner.monthlyBudgets, [
    { month: "2026-12", amount_minor: 50000 },
  ]);
  assert.deepEqual(partner.budgets, [
    { month: "2026-12", category: "Shopping", amount_minor: 50000 },
  ]);
  assert.equal(
    (
      await f.call("/budgets", "PUT", {
        month: "2027-01",
        totalMinor: 0,
        categories: [],
      })
    ).status,
    200,
  );
  const cleared = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(
    cleared.budgets.some((b: any) => b.month === "2027-01"),
    false,
  );
  assert.equal(
    cleared.monthlyBudgets.find((b: any) => b.month === "2027-01").amount_minor,
    0,
  );
});

test("invalid budget plans leave the complete saved plan unchanged", async () => {
  const f = await fixture();
  const valid = {
    month: "2026-12",
    totalMinor: 200000,
    categories: [{ category: "Groceries", amountMinor: 50000 }],
  };
  await f.call("/budgets", "PUT", valid);
  const before = (await f.call("/tracker").then((r) => r.json())) as any;
  for (const invalid of [
    { ...valid, totalMinor: 49999 },
    { ...valid, totalMinor: -1 },
    { ...valid, categories: [{ category: "Income", amountMinor: 1 }] },
    { ...valid, categories: [...valid.categories, ...valid.categories] },
    { ...valid, categories: [{ category: "Groceries", amountMinor: 0.5 }] },
    {
      ...valid,
      categories: [
        { category: "Transport", amountMinor: Number.MAX_SAFE_INTEGER + 1 },
      ],
    },
    { month: valid.month, category: "Groceries", amountMinor: 60000 },
  ])
    assert.equal((await f.call("/budgets", "PUT", invalid)).status, 400);
  const after = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.deepEqual(after.budgets, before.budgets);
  assert.deepEqual(after.monthlyBudgets, before.monthlyBudgets);
});

test("a budget write failure rolls back both the monthly total and categories", async () => {
  const f = await fixture();
  const valid = {
    month: "2026-12",
    totalMinor: 200000,
    categories: [{ category: "Groceries", amountMinor: 50000 }],
  };
  await f.call("/budgets", "PUT", valid);
  f.db.sqlite.exec(
    "CREATE TRIGGER synthetic_budget_failure BEFORE INSERT ON budgets WHEN NEW.category='Shopping' BEGIN SELECT RAISE(ABORT, 'SYNTHETIC failure'); END;",
  );
  assert.equal(
    (
      await f.call("/budgets", "PUT", {
        ...valid,
        totalMinor: 300000,
        categories: [{ category: "Shopping", amountMinor: 10000 }],
      })
    ).status,
    500,
  );
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.deepEqual(data.monthlyBudgets, [
    { month: "2026-12", amount_minor: 200000 },
  ]);
  assert.deepEqual(data.budgets, [
    { month: "2026-12", category: "Groceries", amount_minor: 50000 },
  ]);
});

test("monthly budget migration preserves legacy category rows and seeds totals per owner and month", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    await readFile(
      new URL("../migrations/0001_mvp.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    "INSERT INTO users VALUES('me','Alex'),('partner','Jamie'); INSERT INTO budgets VALUES('me','2026-11','Groceries',50000),('me','2026-11','Transport',10000),('me','2026-12','Groceries',0),('partner','2026-11','Shopping',25000);",
  );
  const before = db
    .prepare("SELECT * FROM budgets ORDER BY owner_id,month,category")
    .all();
  db.exec(
    await readFile(
      new URL("../migrations/0004_monthly_budgets.sql", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    db.prepare("SELECT * FROM budgets ORDER BY owner_id,month,category").all(),
    before,
  );
  assert.deepEqual(
    db
      .prepare("SELECT * FROM monthly_budgets ORDER BY owner_id,month")
      .all()
      .map((r) => ({ ...r })),
    [
      { owner_id: "me", month: "2026-11", amount_minor: 60000 },
      { owner_id: "me", month: "2026-12", amount_minor: 0 },
      { owner_id: "partner", month: "2026-11", amount_minor: 25000 },
    ],
  );
  db.close();
});

test("an authenticated intake has a bounded request body", async () => {
  const f = await fixture();
  assert.equal(
    (await f.intake({ ...wallet(), overflow: "x".repeat(21000) })).status,
    413,
  );
});
test("passkey registration options require a valid unused invitation", async () => {
  const f = await fixture();
  assert.equal(
    (await f.call("/auth/register/options", "POST", { invite: "e".repeat(64) }))
      .status,
    403,
  );
  await f.db
    .prepare("INSERT INTO invites VALUES(?,?,?,NULL)")
    .bind(await digest("e".repeat(64)), "me", Date.now() + 60000)
    .run();
  const r = await f.call("/auth/register/options", "POST", {
    invite: "e".repeat(64),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("Set-Cookie")!, /HttpOnly/);
  const options = (await r.json()) as any;
  assert.equal(options.authenticatorSelection.userVerification, "required");
});
test("cross-source exact matches preserve edits and attach immutable evidence", async () => {
  const f = await fixture();
  const p = wallet();
  const a = (await f.intake(p).then((r) => r.json())) as any;
  await f.call(`/transactions/${a.transactionId}`, "PATCH", {
    merchant: "Friendly name",
    category: "Food & drinks",
  });
  const e = email();
  e.body = `A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: TEST CAFE\nTransaction time: ${p.occurredAt}`;
  const b = (await f.intake(e, gmailToken).then((r) => r.json())) as any;
  assert.notEqual(b.transactionId, a.transactionId);
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 1);
  assert.equal(data.transactions[0].merchant, "Friendly name");
  assert.equal(data.events.length, 2);
});
test("email receipt time never causes silent cross-source merging", async () => {
  const f = await fixture();
  await f.intake(wallet());
  const e = email();
  e.body =
    "A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: TEST CAFE";
  await f.intake(e, gmailToken);
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.transactions.length, 2);
  assert.ok(data.transactions.some((t: any) => t.possibleDuplicate));
});
test("concurrent intake gets an automatic retry response instead of racing deduplication", async () => {
  const f = await fixture();
  const r = await Promise.all([
    f.intake(wallet("first")),
    f.intake(wallet("second")),
  ]);
  assert.ok(r.some((r) => r.status === 201));
  assert.ok(r.some((r) => r.status === 503));
  assert.ok(r.find((r) => r.status === 503)!.headers.get("Retry-After"));
});
test("an expired intake lease can recover after a crashed request", async () => {
  const f = await fixture();
  await f.db
    .prepare("INSERT INTO ingestion_locks VALUES(?,?,?)")
    .bind("me", "old", Date.now() - 1000)
    .run();
  assert.equal((await f.intake(wallet())).status, 201);
});
test("remembered categories use the original merchant even after a friendly rename", async () => {
  const f = await fixture();
  const a = (await f.intake(wallet()).then((r) => r.json())) as any;
  await f.call(`/transactions/${a.transactionId}`, "PATCH", {
    merchant: "Friendly name",
    category: "Food & drinks",
    rememberCategory: true,
  });
  await f.intake(wallet("second"));
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.ok(
    data.transactions.every((t: any) => t.category === "Food & drinks"),
  );
});
test("coverage remains instrument-scoped and test evidence can be removed", async () => {
  const f = await fixture();
  const e = email();
  e.body =
    "A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: TEST CAFE";
  const event = (await f.intake(e, gmailToken).then((r) => r.json())) as any;
  const record = {
    eventId: event.eventId,
    kind: "redacted_real_email",
    reference: "private/real-redacted-bank-example",
    testedAt: new Date(Date.now() - 1000).toISOString(),
    notes: "Owner attestation; actual redacted sample checked.",
    confirmRealTest: true,
  };
  const result = await f.call("/coverage", "POST", record);
  assert.equal(result.status, 201);
  const created = (await result.json()) as any;
  const data = (await f.call("/tracker").then((r) => r.json())) as any;
  assert.equal(data.evidence[0].instrument_id, "card-1");
  assert.equal((await f.call(`/coverage/${created.id}`, "DELETE")).status, 200);
  assert.equal(
    ((await f.call("/tracker").then((r) => r.json())) as any).evidence.length,
    0,
  );
});
test("direction-inconsistent classifications are rejected", async () => {
  const f = await fixture();
  const a = (await f.intake(wallet()).then((r) => r.json())) as any;
  assert.equal(
    (
      await f.call(`/transactions/${a.transactionId}`, "PATCH", {
        flow: "refund",
      })
    ).status,
    400,
  );
});

// Synthetic duplicate scenarios: these do not establish real capture coverage.
async function duplicatePair(
  f: Awaited<ReturnType<typeof fixture>>,
  minute = true,
) {
  const p = { ...wallet(), occurredAt: "2026-11-28T06:00:24.123Z" };
  const e = {
    ...email(),
    body: `A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: test cafe\n${minute ? "Date & Time: 28 Nov 2026 14:00 SGT" : "Transaction time: 2026-11-28T06:00:55.000Z"}`,
  };
  const a = (await f.intake(p).then((r) => r.json())) as any;
  const b = (await f.intake(e, gmailToken).then((r) => r.json())) as any;
  return { p, e, a, b };
}
const trackerItems = async (f: Awaited<ReturnType<typeof fixture>>) =>
  ((await f.call("/tracker").then((r) => r.json())) as any)
    .transactions as any[];

test("minute-precision cross-source matches count once, retain both originals, and can be split", async () => {
  const f = await fixture();
  await duplicatePair(f);
  let items = await trackerItems(f);
  assert.equal(items.length, 1);
  assert.equal(
    items.reduce((sum, t) => sum + t.amountMinor, 0),
    1234,
  );
  assert.deepEqual(items[0].sources, ["apple_pay", "bank_email"]);
  assert.equal(
    f.db.sqlite.prepare("SELECT COUNT(*) n FROM transactions").get()!.n,
    2,
  );
  const [firstId, secondId] = [items[0].id, items[0].combinedWith];
  assert.equal(
    (
      await f.call("/duplicates", "POST", {
        firstId,
        secondId,
        decision: "separate",
      })
    ).status,
    200,
  );
  items = await trackerItems(f);
  assert.equal(items.length, 2);
  assert.ok(items.every((t) => !t.possibleDuplicate));
  assert.equal(
    items.reduce((sum, t) => sum + t.amountMinor, 0),
    2468,
  );
  assert.equal(
    (
      await f.call("/duplicates", "POST", {
        firstId,
        secondId,
        decision: "review",
      })
    ).status,
    200,
  );
  assert.equal((await trackerItems(f)).length, 1);
});

test("precise but different seconds require review; combine preserves the selected record's edits and is reversible", async () => {
  const f = await fixture();
  await duplicatePair(f, false);
  let items = await trackerItems(f);
  assert.equal(items.length, 2);
  assert.ok(items.every((t) => t.possibleDuplicate));
  const firstId = items[0].id,
    secondId = items[1].id;
  await f.call(`/transactions/${firstId}`, "PATCH", {
    merchant: "My coffee",
    note: "Keep this",
    category: "Food & drinks",
  });
  const evidenceBefore = f.db.sqlite
    .prepare("SELECT * FROM events ORDER BY id")
    .all();
  assert.equal(
    (
      await f.call("/duplicates", "POST", {
        firstId,
        secondId,
        decision: "combined",
      })
    ).status,
    200,
  );
  items = await trackerItems(f);
  assert.equal(items.length, 1);
  assert.equal(items[0].merchant, "My coffee");
  assert.equal(items[0].note, "Keep this");
  assert.equal(items[0].id, firstId);
  assert.deepEqual(
    f.db.sqlite.prepare("SELECT * FROM events ORDER BY id").all(),
    evidenceBefore,
  );
  assert.equal(
    (
      await f.call("/duplicates", "POST", {
        firstId,
        secondId,
        decision: "separate",
      })
    ).status,
    200,
  );
  assert.equal((await trackerItems(f)).length, 2);
});

test("same-source identical purchases remain separate; stable event retries do not add purchases", async () => {
  for (const source of ["apple_pay", "bank_email"]) {
    const f = await fixture();
    const { p, e } = await duplicatePair(f, false);
    const value = source === "apple_pay" ? p : e;
    const token = source === "apple_pay" ? walletToken : gmailToken;
    await f.intake({ ...value, eventId: "second-event" }, token);
    await f.intake({ ...value, eventId: "second-event" }, token);
    const items = await trackerItems(f);
    assert.equal(items.filter((t) => t.source === source).length, 2);
    const same = items.filter((t) => t.source === source);
    assert.equal(
      (
        await f.call("/duplicates", "POST", {
          firstId: same[0].id,
          secondId: same[1].id,
          decision: "combined",
        })
      ).status,
      400,
    );
    assert.equal(
      f.db.sqlite.prepare("SELECT COUNT(*) n FROM transactions").get()!.n,
      3,
    );
  }
});

test("ambiguous multiple clear candidates are not automatically collapsed", async () => {
  const f = await fixture();
  const p = { ...wallet(), occurredAt: "2026-11-28T06:00:24.123Z" };
  await f.intake(p);
  await f.intake({ ...p, eventId: "wallet-2" });
  await f.intake(
    {
      ...email(),
      body: "A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: TEST CAFE\nDate & Time: 28 Nov 2026 14:00 SGT",
    },
    gmailToken,
  );
  const items = await trackerItems(f);
  assert.equal(items.length, 3);
  assert.equal(
    items.find((t) => t.source === "bank_email").duplicateCandidates.length,
    2,
  );
});

test("duplicate decisions enforce ownership, same-origin requests, and valid pairs", async () => {
  const f = await fixture();
  await duplicatePair(f, false);
  const items = await trackerItems(f);
  const input = {
    firstId: items[0].id,
    secondId: items[1].id,
    decision: "combined",
  };
  assert.equal(
    (
      await f.call("/duplicates", "POST", input, {
        Cookie: `expense_session=${otherSession}`,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await f.call("/duplicates", "POST", input, {
        Origin: "https://untrusted.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (await f.call("/duplicates", "POST", { ...input, secondId: input.firstId }))
      .status,
    400,
  );
  assert.equal((await trackerItems(f)).length, 2);
});

test("existing records recover minute precision from evidence without rewriting originals", async () => {
  const f = await fixture();
  await duplicatePair(f);
  // Emulate pre-upgrade rows before the immutability trigger is installed.
  f.db.sqlite.exec(
    "DROP TRIGGER immutable_transaction_original; DELETE FROM duplicate_decisions; UPDATE transactions SET original_json=json_remove(original_json,'$.timePrecision');",
  );
  const originals = f.db.sqlite
    .prepare("SELECT original_json FROM transactions ORDER BY id")
    .all();
  assert.equal((await trackerItems(f)).length, 1);
  assert.deepEqual(
    f.db.sqlite
      .prepare("SELECT original_json FROM transactions ORDER BY id")
      .all(),
    originals,
  );
});

test("a later identical same-source purchase never uncombines an established pair", async () => {
  const f = await fixture();
  const { p, e } = await duplicatePair(f);
  assert.equal((await trackerItems(f)).length, 1);
  await f.intake({ ...p, eventId: "wallet-another-purchase" });
  let items = await trackerItems(f);
  assert.equal(items.length, 2);
  assert.equal(items.filter((t) => t.sources.length === 2).length, 1);
  await f.intake({ ...e, eventId: "email-another-purchase" }, gmailToken);
  items = await trackerItems(f);
  assert.equal(items.length, 2);
  assert.ok(items.every((t) => t.sources.length === 2));
  assert.equal(
    items.reduce((sum, t) => sum + t.amountMinor, 0),
    2468,
  );
});

test("intake retries retain the original source transaction ID after auto matching", async () => {
  const f = await fixture();
  const { e, b } = await duplicatePair(f);
  const retry = (await f.intake(e, gmailToken).then((r) => r.json())) as any;
  assert.equal(retry.transactionId, b.transactionId);
  assert.equal(retry.duplicate, true);
  assert.equal((await trackerItems(f)).length, 1);
});

test("duplicate matching never silently combines different mapped cards", async () => {
  const f = await fixture();
  f.db.sqlite.exec(
    "INSERT INTO instruments VALUES('card-other','me','Other synthetic card','dbs','9999');",
  );
  const p = { ...wallet(), occurredAt: "2026-11-28T06:00:24.000Z" };
  await f.intake(p);
  await f.intake(
    {
      ...email(),
      body: `A transaction of SGD 12.34 was made using your card ending 9999.\nMerchant: TEST CAFE\nTransaction time: ${p.occurredAt}`,
    },
    gmailToken,
  );
  const items = await trackerItems(f);
  assert.equal(items.length, 2);
  assert.ok(items.every((t) => t.possibleDuplicate));
});

test("combining choices cannot reuse an already combined record", async () => {
  const f = await fixture();
  const { p } = await duplicatePair(f, false);
  await f.intake({ ...p, eventId: "wallet-extra" });
  const items = await trackerItems(f);
  const bank = items.find((t) => t.source === "bank_email");
  const wallets = items.filter((t) => t.source === "apple_pay");
  const choose = (id: string) =>
    f.call("/duplicates", "POST", {
      firstId: bank.id,
      secondId: id,
      decision: "combined",
    });
  assert.equal((await choose(wallets[0].id)).status, 200);
  assert.equal((await choose(wallets[1].id)).status, 409);
  assert.equal((await trackerItems(f)).length, 2);
});

test("minute-precision pairing also works when the bank email arrives first", async () => {
  const f = await fixture();
  const p = { ...wallet(), occurredAt: "2026-11-28T06:00:24.000Z" };
  const e = {
    ...email(),
    body: "A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: TEST CAFE\nDate & Time: 28 Nov 2026 14:00 SGT",
  };
  await f.intake(e, gmailToken);
  await f.intake(p);
  const items = await trackerItems(f);
  assert.equal(items.length, 1);
  assert.equal(items[0].source, "bank_email");
  assert.deepEqual(items[0].sources, ["apple_pay", "bank_email"]);
});

test("an event write failure rolls back the automatic combination and its new source record", async () => {
  const f = await fixture();
  const p = { ...wallet(), occurredAt: "2026-11-28T06:00:24.000Z" };
  const e = {
    ...email(),
    body: "A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: TEST CAFE\nDate & Time: 28 Nov 2026 14:00 SGT",
  };
  await f.intake(p);
  f.db.sqlite.exec(
    "CREATE TRIGGER synthetic_email_failure BEFORE INSERT ON events WHEN NEW.source='bank_email' BEGIN SELECT RAISE(ABORT,'SYNTHETIC event failure'); END;",
  );
  assert.equal((await f.intake(e, gmailToken)).status, 500);
  assert.equal(
    f.db.sqlite.prepare("SELECT count(*) n FROM transactions").get()!.n,
    1,
  );
  assert.equal(
    f.db.sqlite.prepare("SELECT count(*) n FROM duplicate_decisions").get()!.n,
    0,
  );
  f.db.sqlite.exec("DROP TRIGGER synthetic_email_failure");
  assert.equal((await f.intake(e, gmailToken)).status, 201);
  assert.equal((await trackerItems(f)).length, 1);
  assert.equal(
    f.db.sqlite.prepare("SELECT count(*) n FROM transactions").get()!.n,
    2,
  );
});

test("OCBC aliases support Wallet selection and authenticated email intake", async () => {
  const f = await fixture();
  const created = await f.call("/instruments", "POST", {
    label: "Synthetic OCBC card",
    provider: "ocbc",
    last4: "1234",
  });
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as any;
  const connection = await f.call("/tokens", "POST", {
    label: "Synthetic OCBC Wallet",
    source: "apple_pay",
    instrumentId: id,
  });
  assert.equal(connection.status, 201);
  const { ocbcMobile, ocbcUen, ocbcNets } =
    await import("./fixtures/ocbc-email");
  for (const [index, body] of [ocbcMobile, ocbcUen, ocbcNets].entries()) {
    const payload = {
      ...email(`gmail:ocbc-${index}`),
      provider: "ocbc",
      sender: "synthetic@ocbc.com",
      body,
    };
    const response = await f.intake(payload, gmailToken);
    assert.equal(response.status, 201);
    assert.equal(((await response.json()) as any).outcome, "parsed");
    assert.equal(
      ((await (await f.intake(payload, gmailToken)).json()) as any).duplicate,
      true,
    );
  }
  const data = (await (await f.call("/tracker")).json()) as any;
  assert.equal(data.transactions.length, 3);
  assert.ok(
    data.transactions.every(
      (t: any) => t.provider === "ocbc" && t.instrumentId === id,
    ),
  );
  assert.equal(data.evidence.length, 0);
});

test("OCBC migration preserves existing aliases, connections and coverage references", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    await readFile(
      new URL("../migrations/0001_mvp.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(`INSERT INTO users VALUES('me','Synthetic user');
    INSERT INTO instruments VALUES('card','me','Synthetic DBS','dbs','1234');
    INSERT INTO tokens VALUES('token','me','synthetic-hash','apple_pay','Wallet','card','2026-11-24',NULL,NULL,NULL);
    INSERT INTO coverage_evidence VALUES('evidence','me','card','apple_pay_tap','apple_pay','ios26_device','Synthetic test only','2026-11-24','','2026-11-24');`);
  const before = ["users", "instruments", "tokens", "coverage_evidence"].map(
    (table) => db.prepare(`SELECT * FROM ${table}`).all(),
  );
  db.exec("BEGIN");
  db.exec(
    await readFile(
      new URL("../migrations/0006_ocbc_instruments.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec("COMMIT");
  assert.deepEqual(
    ["users", "instruments", "tokens", "coverage_evidence"].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    ),
    before,
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  db.exec(
    "INSERT INTO instruments VALUES('ocbc','me','Synthetic OCBC','ocbc','5678')",
  );
  assert.throws(() =>
    db.exec(
      "INSERT INTO instruments VALUES('bad','me','Unsupported','other',NULL)",
    ),
  );
  assert.throws(() => db.exec("DELETE FROM instruments WHERE id='card'"));
  db.close();
});
