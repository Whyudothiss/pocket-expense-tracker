import test from "node:test";
import assert from "node:assert/strict";
import { parseApplePay, parseEmail, redactEvidence } from "../shared/parser";
import { toMinor, singaporeMonth } from "../shared/money";

// All messages below are SYNTHETIC grammars, not captured bank emails.
const time = "2026-11-28T12:00:00+08:00";
const email = (body: string, subject = "Transaction alert") =>
  parseEmail({ body, subject, provider: "dbs", receivedAt: time });
const wallet = {
  amount: "12.34",
  currency: "SGD",
  merchant: "Test merchant",
  occurredAt: time,
};
test("Wallet intake preserves exact original-currency amount", () => {
  const result = parseApplePay(wallet, "dbs", time);
  assert.equal(result.outcome, "parsed");
  if (result.outcome === "parsed") {
    assert.equal(result.transaction.amountMinor, 1234);
    assert.equal(result.transaction.route, "apple_pay_tap");
    assert.equal(result.transaction.channel, "apple_pay");
  }
});
test("Wallet refunds are accepted only as explicit refund events", () => {
  const result = parseApplePay({ ...wallet, kind: "refund" }, "dbs", time);
  assert.equal(result.outcome, "parsed");
  if (result.outcome === "parsed") {
    assert.equal(result.transaction.flow, "refund");
    assert.equal(result.transaction.direction, "in");
  }
});
test("Wallet events never default missing or ambiguous currency to SGD", () => {
  for (const currency of [undefined, "$", "ZZZ", "sgd"])
    assert.equal(
      parseApplePay({ ...wallet, currency }, "dbs", time).outcome,
      "review",
    );
});
test("amounts require decimal strings and currency-appropriate precision", () => {
  assert.equal(toMinor("1,234.56", "SGD"), 123456);
  assert.equal(toMinor("123", "JPY"), 123);
  assert.equal(toMinor("1.234", "KWD"), 1234);
  for (const [amount, currency] of [
    [12.34, "SGD"],
    ["0", "SGD"],
    ["-1", "SGD"],
    ["1.2", "JPY"],
    ["1.001", "SGD"],
    ["1,23", "SGD"],
    ["9007199254740992", "JPY"],
  ] as const)
    assert.throws(() => toMinor(amount, currency));
});
test("Wallet timestamps require a timezone and cannot be far in the future", () => {
  for (const occurredAt of [
    "2026-11-28T12:00:00",
    "2027-01-01T00:00:00Z",
    "invalid",
  ])
    assert.equal(
      parseApplePay({ ...wallet, occurredAt }, "dbs", time).outcome,
      "review",
    );
});
test("a synthetic card alert parses with an explicit merchant and amount", () => {
  const r = email(
    "A transaction of SGD 12.34 was made using your card ending 1234.\nMerchant: TEST CAFE\nTransaction time: 2026-11-28T12:00:00+08:00",
  );
  assert.equal(r.outcome, "parsed");
  if (r.outcome === "parsed") {
    assert.equal(r.transaction.amountMinor, 1234);
    assert.equal(r.transaction.merchant, "TEST CAFE");
    assert.equal(r.transaction.last4, "1234");
    assert.equal(r.transaction.timeBasis, "payment");
  }
});
test("incoming and outgoing PayNow stay distinct", () => {
  for (const [verb, dir] of [
    ["received", "in"],
    ["sent", "out"],
  ] as const) {
    const r = email(
      `You have ${verb} SGD 25.00 ${dir === "in" ? "from" : "to"} TEST PERSON via PayNow.`,
    );
    assert.equal(r.outcome, "parsed");
    if (r.outcome === "parsed") {
      assert.equal(r.transaction.route, `paynow_${dir}`);
      assert.equal(r.transaction.direction, dir);
      if (dir === "in") assert.equal(r.transaction.flow, "transfer");
    }
  }
});
test("bank transfers do not count as expenses or assumed salary", () => {
  for (const [verb, dir] of [
    ["received", "in"],
    ["transferred", "out"],
  ] as const) {
    const r = email(
      `You have ${verb} SGD 50.00 ${dir === "in" ? "from" : "to"} TEST PERSON via FAST.`,
      "Funds transfer alert",
    );
    assert.equal(r.outcome, "parsed");
    if (r.outcome === "parsed") {
      assert.equal(r.transaction.route, `transfer_${dir}`);
      assert.equal(r.transaction.flow, "transfer");
    }
  }
});
test("PayLah outgoing supports a candidate grammar", () => {
  const r = email("You have paid SGD 4.50 to TEST STALL via PayLah.");
  assert.equal(r.outcome, "parsed");
  if (r.outcome === "parsed") assert.equal(r.transaction.route, "paylah_out");
});
test("missing transaction time is explicitly email time", () => {
  const r = email("You have sent SGD 10.00 to TEST PERSON via PayNow.");
  assert.equal(r.outcome, "parsed");
  if (r.outcome === "parsed") {
    assert.equal(r.transaction.timeBasis, "email");
    assert.equal(r.transaction.occurredAt, "2026-11-28T04:00:00.000Z");
  }
});
test("ambiguous amounts and directions never fabricate transactions", () => {
  for (const text of [
    "You have sent SGD 10.00 to TEST PERSON. Fee SGD 1.00.",
    "You have sent and you have received SGD 10.00 to TEST PERSON via PayNow.",
    "Your balance is SGD 500.00.",
    "You have sent $10.00 to TEST PERSON via PayNow.",
  ])
    assert.equal(email(text).outcome, "review");
});
test("balance lines do not replace a payment amount", () => {
  const r = email(
    "You have sent SGD 10.00 to TEST PERSON via PayNow.\nAvailable balance: SGD 500.00.",
  );
  assert.equal(r.outcome, "parsed");
  if (r.outcome === "parsed") assert.equal(r.transaction.amountMinor, 1000);
});
test("HTML body is treated as text, not executed", () => {
  const r = email(
    "<script>alert(1)</script><p>A transaction of SGD 2.00 was made using your card.</p><p>Merchant: TEST CAFE</p>",
  );
  assert.equal(r.outcome, "parsed");
});
test("recurring, GIRO and non-Apple-Pay refunds are excluded", () => {
  for (const subject of [
    "Recurring card charge",
    "GIRO deduction",
    "Card refund",
  ])
    assert.equal(
      email("Amount: SGD 10.00\nMerchant: TEST MERCHANT", subject).outcome,
      "excluded",
    );
});
test("security messages are excluded before retention", () => {
  assert.equal(email("Your OTP is 123456.", "Bank login").outcome, "excluded");
});
test("an explicitly identified Apple Pay refund alert can be captured without enabling other card refunds", () => {
  const result = email(
    "A refund of SGD 12.34 has been credited to your card ending 1234.\nMerchant: TEST CAFE",
    "Apple Pay refund",
  );
  assert.equal(result.outcome, "parsed");
  if (result.outcome === "parsed") {
    assert.equal(result.transaction.route, "apple_pay_refund");
    assert.equal(result.transaction.flow, "refund");
    assert.equal(result.transaction.channel, "apple_pay");
  }
  assert.equal(
    email(
      "A refund of SGD 12.34 has been credited to your card.\nMerchant: TEST CAFE",
      "Card refund",
    ).outcome,
    "excluded",
  );
});
test("generic security and refund footer warnings do not discard an actual purchase", () => {
  const r = email(
    "A transaction of SGD 12.34 was made using your card.\nMerchant: TEST CAFE\nFor your security, never share your OTP. Contact the merchant for refund policy.",
  );
  assert.equal(r.outcome, "parsed");
});
test("declines and reversals do not create another expense", () => {
  assert.equal(
    email("Your card transaction of SGD 12.00 was declined.").outcome,
    "review",
  );
  assert.equal(email("Your transaction was reversed.").outcome, "review");
});
test("redacted evidence removes long account numbers, emails and URLs", () => {
  const r = redactEvidence({
    body: "Account 1234567890123456. user@example.com https://example.com/private",
    amount: "12.34",
  });
  assert.doesNotMatch(r, /1234567890123456|user@example|https:/);
  assert.match(r, /12.34/);
});
test("month grouping uses Singapore time at a UTC month boundary", () => {
  assert.equal(singaporeMonth("2026-10-31T16:05:00Z"), "2026-11");
});
