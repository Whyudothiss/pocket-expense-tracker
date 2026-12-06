import test from "node:test";
import assert from "node:assert/strict";
import { parseApplePay, parseEmail, redactEvidence } from "../shared/parser";
import { toMinor, singaporeMonth } from "../shared/money";
import {
  completedCard,
  receivedPayNow,
  sentPayNow,
  netsScanPay,
} from "./fixtures/dbs-email";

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
test("DBS completed-card layout uses the recipient and Singapore payment time", () => {
  const r = email(
    completedCard.replace("pleased to confirm", "pleased to \nconfirm"),
  );
  assert.equal(r.outcome, "parsed");
  if (r.outcome !== "parsed") return;
  assert.equal(r.transaction.direction, "out");
  assert.equal(r.transaction.flow, "expense");
  assert.equal(r.transaction.route, "physical_card");
  assert.equal(r.transaction.channel, "unknown");
  assert.equal(r.transaction.merchant, "TEST TICKET SHOP");
  assert.equal(r.transaction.amountMinor, 4250);
  assert.equal(r.transaction.currency, "SGD");
  assert.equal(r.transaction.last4, "1234");
  assert.equal(r.transaction.reference, "111122223333");
  assert.equal(r.transaction.occurredAt, "2026-11-28T04:18:00.000Z");
  assert.equal(r.transaction.timeBasis, "payment");
});
test("DBS incoming PayNow layout uses the sender and explicit Singapore date", () => {
  for (const body of [
    receivedPayNow,
    receivedPayNow.replace("From:", "* From:*").replace("To:", "*To:*"),
    receivedPayNow
      .replace(/^(From:|To:)/gm, "**$1**\u202f")
      .replaceAll("\n", "\\\n"),
    receivedPayNow.replace(/^(From:|To:)/gm, "<b>$1</b>&nbsp;"),
  ]) {
    const r = email(body);
    assert.equal(r.outcome, "parsed");
    if (r.outcome !== "parsed") continue;
    assert.equal(r.transaction.direction, "in");
    assert.equal(r.transaction.flow, "transfer");
    assert.equal(r.transaction.route, "paynow_in");
    assert.equal(r.transaction.merchant, "TEST SENDER");
    assert.equal(r.transaction.last4, "5678");
    assert.equal(r.transaction.occurredAt, "2026-11-28T04:21:00.000Z");
    assert.equal(r.transaction.timeBasis, "payment");
  }
});
test("DBS outgoing PayNow confirmations without a year keep email time", () => {
  const r = email(sentPayNow);
  assert.equal(r.outcome, "parsed");
  if (r.outcome !== "parsed") return;
  assert.equal(r.transaction.direction, "out");
  assert.equal(r.transaction.route, "paynow_out");
  assert.equal(r.transaction.flow, "expense");
  assert.equal(r.transaction.merchant, "TEST RECIPIENT");
  assert.equal(r.transaction.last4, "1234");
  assert.equal(r.transaction.timeBasis, "email");
  assert.equal(r.transaction.occurredAt, "2026-11-28T04:00:00.000Z");
});
test("successful NETS Scan & Pay parses plain text, HTML and copied table fields", () => {
  for (const body of [
    netsScanPay,
    netsScanPay.replace("S$2.40", "S$6.80"),
    netsScanPay.replace("SGT was successful", "SGT was\nsuccessful"),
    netsScanPay
      .replace("&", "&amp;")
      .replace(
        /^(Date & Time|Amount|From|To): (.*)$/gm,
        "<tr><td><b>$1:</b></td><td>$2</td></tr>",
      ),
    netsScanPay
      .replace(
        /^((?:Date & Time|Amount|From|To):) (.*)$/gm,
        "| **$1&#x20;**$2 |",
      )
      .replace("S$", "&#x53;$")
      .replace("**28 Nov", "**&#x32;8 Nov")
      .replace("**DBS", "**&#68;BS")
      .replaceAll("\n", "\\\n"),
    netsScanPay.replace(/^Date & Time:.*\n/m, ""),
  ]) {
    const result = email(body);
    assert.equal(result.outcome, "parsed");
    if (result.outcome !== "parsed") continue;
    assert.equal(result.transaction.direction, "out");
    assert.equal(result.transaction.flow, "expense");
    assert.equal(result.transaction.route, "physical_card");
    assert.equal(result.transaction.channel, "nets");
    assert.equal(result.transaction.merchant, "TEST COFFEE SHOP");
    assert.equal(result.transaction.currency, "SGD");
    assert.equal(
      result.transaction.amountMinor,
      body.includes("6.80") ? 680 : 240,
    );
    assert.equal(result.transaction.last4, "1234");
    assert.equal(result.transaction.timeBasis, "email");
    assert.equal(result.transaction.occurredAt, "2026-11-28T04:00:00.000Z");
  }
});
test("NETS uses an explicit payment year and never infers a year from receipt", () => {
  const withYear = email(netsScanPay.replaceAll("28 Nov", "28 Nov 2026"));
  assert.equal(withYear.outcome, "parsed");
  if (withYear.outcome === "parsed") {
    assert.equal(withYear.transaction.timeBasis, "payment");
    assert.equal(withYear.transaction.occurredAt, "2026-11-28T04:25:00.000Z");
  }
  const delayed = parseEmail({
    body: netsScanPay.replaceAll("28 Nov", "31 Dec"),
    subject: "NETS alert",
    provider: "dbs",
    receivedAt: "2027-01-01T01:00:00+08:00",
  });
  assert.equal(delayed.outcome, "parsed");
  if (delayed.outcome === "parsed") {
    assert.equal(delayed.transaction.timeBasis, "email");
    assert.equal(delayed.transaction.occurredAt, "2026-12-31T17:00:00.000Z");
  }
});
test("NETS incomplete payments, invalid or conflicting dates, and ambiguous amounts need review", () => {
  for (const body of [
    netsScanPay.replace("was successful", "was unsuccessful"),
    netsScanPay.replace("was successful", "is pending approval"),
    netsScanPay.replace("was successful", "was requested"),
    netsScanPay.replace(/^From:.*\n/m, ""),
    netsScanPay.replace(/^To:.*\n/m, ""),
    netsScanPay.replace("TEST COFFEE SHOP", "Your account ending 5678"),
    netsScanPay.replaceAll("28 Nov", "31 Nov"),
    netsScanPay.replaceAll("12:25", "25:25"),
    netsScanPay.replace("Date & Time: 28 Nov", "Date & Time: 27 Nov"),
    netsScanPay.replace(
      "Date & Time: 28 Nov 12:25",
      "Date & Time: 28 Nov 12:26",
    ),
    netsScanPay
      .replaceAll("28 Nov", "28 Nov 2026")
      .replace("Date & Time: 28 Nov 2026", "Date & Time: 28 Nov 2025"),
    netsScanPay.replaceAll("SGT", "EST"),
    netsScanPay.replace("S$2.40", "$2.40"),
    netsScanPay + "\nFee: SGD 1.00",
    netsScanPay + "\nYou have received SGD 2.40.",
  ])
    assert.equal(email(body).outcome, "review", body);
});
test("DBS structured alerts keep incomplete, conflicting and invalid data for review", () => {
  for (const body of [
    completedCard.replace("was completed", "is pending approval"),
    completedCard.replace("was completed", "was unsuccessful"),
    completedCard.replace("was completed", "was requested"),
    completedCard.replace("DBS/POSB card ending 1234", "TEST SENDER"),
    completedCard.replace("TEST TICKET SHOP", "Your account ending 5678"),
    completedCard.replace("28 Nov 12:18", "31 Nov 12:18"),
    completedCard.replace("28/11/26", "27/11/26"),
    completedCard.replace("12:18", "25:18"),
    completedCard.replace("(SGT)", "(EST)"),
    receivedPayNow.replace("28 Nov 2026", "31 Nov 2026"),
    receivedPayNow.replace("12:21 SGT", "12:61 SGT"),
    receivedPayNow.replace("TEST SENDER", "Your account ending 1234"),
    receivedPayNow + "\nFee: SGD 1.00",
    sentPayNow.replace("was completed", "is pending approval"),
    sentPayNow.replace("28 Nov 12:25", "31 Nov 12:25"),
    sentPayNow.replace("dated 28 Nov", "dated 27 Nov"),
  ])
    assert.equal(email(body).outcome, "review", body);
});
test("Wallet symbol stripping is valid only with a separate explicit ISO currency", () => {
  assert.equal(
    parseApplePay({ ...wallet, amount: "$12.34" }, "dbs", time).outcome,
    "review",
  );
  assert.equal(
    parseApplePay({ ...wallet, amount: "$12.34".replace("$", "") }, "dbs", time)
      .outcome,
    "parsed",
  );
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

test("OCBC PayNow mobile/UEN and NETS bodies parse without envelope headers", async () => {
  const { ocbcMobile, ocbcUen, ocbcNets } =
    await import("./fixtures/ocbc-email");
  for (const [body, merchant, amountMinor, occurredAt, channel] of [
    [ocbcMobile, "TEST PERSON", 2450, "2026-11-24T05:44:00.000Z", "paynow"],
    [
      ocbcUen,
      "TEST SHOP (CENTRAL) PTE. LTD.",
      720,
      "2026-11-24T10:53:00.000Z",
      "paynow",
    ],
    [ocbcNets, "TEST NOODLE SHOP", 1560, "2026-11-24T05:22:00.000Z", "nets"],
  ] as const) {
    const table = body.replace(
      /^(Date|Time|Amount|From your account|To|Reference number|NETS merchant ID|NETS Stan ID) : (.*)$/gm,
      "| $1 | : $2 |",
    );
    const html = body
      .replace(
        /^(Date|Time|Amount|From your account|To|Reference number|NETS merchant ID|NETS Stan ID) : (.*)$/gm,
        "<tr><td>$1</td><td>: $2</td></tr>",
      )
      .replace(/\n/g, "<br>");
    for (const variant of [
      body,
      table,
      html,
      `From: forwarded envelope\nTo: WRONG RECIPIENT\n${table}`.replace(
        /^/gm,
        "> ",
      ),
    ]) {
      const result = parseEmail({
        body: variant,
        subject: "Fwd: Bank alert",
        provider: "ocbc",
        receivedAt: time,
      });
      assert.equal(result.outcome, "parsed", JSON.stringify(result));
      if (result.outcome !== "parsed") continue;
      assert.equal(result.transaction.provider, "ocbc");
      assert.equal(result.transaction.merchant, merchant);
      assert.equal(result.transaction.amountMinor, amountMinor);
      assert.equal(result.transaction.occurredAt, occurredAt);
      assert.equal(result.transaction.channel, channel);
      assert.equal(
        result.transaction.route,
        channel === "paynow" ? "paynow_out" : "physical_card",
      );
      assert.equal(result.transaction.flow, "expense");
      assert.equal(result.transaction.direction, "out");
      assert.equal(result.transaction.currency, "SGD");
      assert.equal(result.transaction.timeBasis, "payment");
      assert.equal(result.transaction.timePrecision, "minute");
      assert.equal(result.transaction.last4, "1234");
      assert.equal(result.transaction.reference, "SYNTHETIC-REF-001");
    }
  }
});

test("OCBC incomplete, conflicting and unsuccessful alerts remain in review", async () => {
  const { ocbcMobile, ocbcNets } = await import("./fixtures/ocbc-email");
  for (const body of [
    ocbcMobile.replace("has been made", "is pending approval"),
    ocbcMobile.replace("has been made", "was unsuccessful"),
    ocbcMobile.replace("24 Nov", "31 Nov"),
    ocbcMobile.replace("13:44 PM", "18:44 AM"),
    ocbcMobile.replace("13:44 PM", "24:44 PM"),
    ocbcMobile.replace("13:44 PM", "13:60 PM"),
    ocbcMobile.replace("SGT", "EST"),
    ocbcMobile.replace("Date : 24 Nov 2026", ""),
    ocbcMobile.replace(
      "Amount : SGD 24.50",
      "Amount : SGD 24.50\nAmount : USD 8.00",
    ),
    ocbcMobile.replace("From your account : OCBC FRANK Account (-991234)", ""),
    ocbcNets.replace("To : TEST NOODLE SHOP", ""),
  ])
    assert.equal(
      parseEmail({
        body,
        subject: "Bank alert",
        provider: "ocbc",
        receivedAt: time,
      }).outcome,
      "review",
    );
});
