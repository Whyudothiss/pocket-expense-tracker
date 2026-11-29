import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker/index";
import { digest, type Env } from "../worker/auth";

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
    "INSERT INTO users VALUES('me','Alex'),('partner','Jamie'); INSERT INTO instruments VALUES('card-1','me','DBS card','dbs','1234'),('card-2','partner','POSB card','posb','5678');",
  );
  for (const [secret, owner] of [
    [session, "me"],
    [otherSession, "partner"],
  ])
    await db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .bind(await digest(secret), owner, Date.now() + 3600000)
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
    category: "Food & drinks",
    amountMinor: 20000,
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
        category: "Food & drinks",
        amountMinor: 100,
      })
    ).status,
    400,
  );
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
  assert.equal(b.transactionId, a.transactionId);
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
