import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
const code = await readFile(
  new URL("../public/integrations/Gmail.gs", import.meta.url),
  "utf8",
);
// Synthetic Gmail/Apps Script transport only. No real inbox is read.
function adapter({
  auth = "mx.google.com; dmarc=pass header.from=dbs.com;",
  sender = "Bank <synthetic@dbs.com>",
  status = 201,
  messages = 2,
  otp = false,
  threadCount = 1,
} = {}) {
  const properties = {
    INTAKE_URL: "https://test.invalid/api/ingest",
    INTAKE_TOKEN: "b".repeat(64),
    BANK_SENDERS: JSON.stringify({ "synthetic@dbs.com": "dbs" }),
    START_AT: new Date(Date.now() - 86400000).toISOString(),
  };
  const requests = [];
  const queries = [];
  const config = { status };
  const receivedAt = new Date(Date.now() - 60000);
  const message = (n) => ({
    getId: () => `synthetic-${n}`,
    getDate: () => receivedAt,
    getFrom: () => sender,
    getHeader: () => auth,
    getSubject: () => (otp ? "OTP code" : "Synthetic payment alert"),
    getPlainBody: () =>
      otp
        ? "Your OTP is 123456."
        : "You have sent SGD 25.00 to TEST PERSON via PayNow.",
  });
  const script = vm.createContext({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => properties[k] ?? null,
        setProperty: (k, v) => {
          properties[k] = v;
        },
        deleteProperty: (k) => {
          delete properties[k];
        },
        getProperties: () => ({ ...properties }),
      }),
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
    },
    GmailApp: {
      search: (query, offset) => {
        queries.push(query);
        return offset < threadCount
          ? Array.from({ length: Math.min(50, threadCount - offset) }, () => ({
              getMessages: () =>
                Array.from({ length: messages }, (_, n) => message(n)),
            }))
          : [];
      },
      getUserLabelByName: () => ({}),
    },
    UrlFetchApp: {
      fetch: (url, options) => {
        requests.push({ url, options });
        return {
          getResponseCode: () => config.status,
          getContentText: () => JSON.stringify({ outcome: "parsed" }),
        };
      },
    },
  });
  vm.runInContext(code, script);
  return {
    properties,
    requests,
    queries,
    config,
    poll: () => script.pollBankAlerts(),
  };
}
test("Gmail adapter submits every message in a thread once with stable IDs", () => {
  const a = adapter();
  a.poll();
  assert.equal(a.requests.length, 2);
  const p = JSON.parse(a.requests[0].options.payload);
  assert.equal(p.eventId, "gmail:synthetic-0");
  assert.equal(p.authenticationPassed, true);
  assert.equal(p.provider, "dbs");
  assert.equal(a.requests[0].options.followRedirects, false);
  a.poll();
  assert.equal(a.requests.length, 2);
});
test("a temporary intake failure leaves the message for an automatic retry", () => {
  const a = adapter({ status: 503, messages: 1 });
  assert.throws(() => a.poll(), /HTTP 503/);
  assert.equal(a.properties["done:synthetic-0"], undefined);
  assert.equal(a.properties.LAST_SUCCESSFUL_SCAN_AT, undefined);
  a.config.status = 201;
  a.poll();
  assert.equal(a.requests.length, 2);
  assert.equal(a.requests[0].options.payload, a.requests[1].options.payload);
  assert.ok(a.properties["done:synthetic-0"]);
});
test("successful Gmail scans narrow to an overlapping checkpoint", () => {
  const a = adapter();
  a.poll();
  const checkpoint = Date.parse(a.properties.LAST_SUCCESSFUL_SCAN_AT);
  assert.ok(Number.isFinite(checkpoint));
  assert.match(
    a.queries[0],
    new RegExp(
      `after:${Math.floor(Date.parse(a.properties.START_AT) / 1000)}$`,
    ),
  );
  a.poll();
  assert.match(
    a.queries[1],
    new RegExp(`after:${Math.floor((checkpoint - 15 * 60000) / 1000)}$`),
  );
});
test("a bounded incomplete Gmail scan retains its checkpoint", () => {
  const a = adapter({ threadCount: 1000, messages: 0 });
  a.poll();
  assert.equal(a.properties.LAST_SUCCESSFUL_SCAN_AT, undefined);
  assert.match(a.properties.LAST_POLL_RESULT, /incomplete scan/);
});
test("configured bank sender addresses are normalized before matching", () => {
  const a = adapter();
  a.properties.BANK_SENDERS = JSON.stringify({ " Synthetic@DBS.COM ": "dbs" });
  a.poll();
  assert.equal(a.requests.length, 2);
});
test("untrusted sender, failed DMARC and non-Gmail authentication results fail closed", () => {
  for (const change of [
    { sender: "Bank <synthetic@attacker.example>" },
    { auth: "mx.google.com; dmarc=fail header.from=dbs.com;" },
    { auth: "attacker.example; dmarc=pass header.from=dbs.com;" },
  ]) {
    const a = adapter(change);
    a.poll();
    assert.equal(a.requests.length, 0);
    assert.match(a.properties.LAST_POLL_RESULT, /2$/);
  }
});
test("OTP messages never leave Gmail", () => {
  const a = adapter({ otp: true });
  a.poll();
  assert.equal(a.requests.length, 0);
  assert.ok(a.properties["done:synthetic-0"]);
});

test("configured OCBC sender passes aligned Gmail authentication", () => {
  const a = adapter({
    sender: "Bank <synthetic@ocbc.com>",
    auth: "mx.google.com; dmarc=pass header.from=ocbc.com;",
  });
  a.properties.BANK_SENDERS = JSON.stringify({ "synthetic@ocbc.com": "ocbc" });
  a.poll();
  assert.equal(a.requests.length, 2);
  assert.equal(JSON.parse(a.requests[0].options.payload).provider, "ocbc");
});
