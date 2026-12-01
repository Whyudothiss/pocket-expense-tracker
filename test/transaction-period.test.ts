import test from "node:test";
import assert from "node:assert/strict";
import type { Transaction } from "../shared/model";
import {
  activityPage,
  dailySpending,
  filterActivity,
  formatPeriod,
  isCalendarDate,
  movePeriod,
  periodFor,
  shiftCalendarMonth,
  singaporeDate,
  spendingSummary,
  transactionsInPeriod,
  validPeriod,
} from "../web/transaction-period";

// SYNTHETIC transactions only; these are not captured payments or coverage evidence.
function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "synthetic",
    ownerId: "synthetic-user",
    source: "apple_pay",
    provider: "dbs",
    instrumentId: null,
    merchant: "Synthetic cafe",
    amountMinor: 1000,
    currency: "SGD",
    direction: "out",
    flow: "expense",
    route: "apple_pay_tap",
    channel: "apple_pay",
    category: "Food & drinks",
    note: "",
    occurredAt: "2026-11-30T12:00:00+08:00",
    timeBasis: "payment",
    receivedAt: "2026-11-30T12:00:01+08:00",
    reference: null,
    excluded: false,
    possibleDuplicate: false,
    ...overrides,
  };
}

test("overview daily bars reconcile net spending at Singapore boundaries", () => {
  const items = [
    transaction({ amountMinor: 2500, occurredAt: "2026-11-29T16:00:00Z" }),
    transaction({ amountMinor: 3000, flow: "refund" }),
    transaction({ amountMinor: 100, occurredAt: "2026-11-01T00:00:00+08:00" }),
    transaction({ flow: "transfer" }),
    transaction({ flow: "income" }),
    transaction({ currency: "USD" }),
    transaction({ excluded: true }),
    transaction({ occurredAt: "2026-11-30T16:00:00Z" }),
  ];
  const days = dailySpending(items, "2026-11");
  assert.equal(days.length, 30);
  assert.equal(days[0].amount, 100);
  assert.equal(days[29].amount, -500);
  assert.equal(
    days.reduce((sum, day) => sum + day.amount, 0),
    spendingSummary(
      transactionsInPeriod(items, periodFor("Month", "2026-11-01")),
    ).spent,
  );
});

test("overview daily bars retain every calendar day in empty and leap months", () => {
  const days = dailySpending([], "2028-02");
  assert.equal(days.length, 29);
  assert.equal(days[28].date, "2028-02-29");
  assert.ok(days.every((day) => day.amount === 0));
  assert.equal(dailySpending([], "2026-12").length, 31);
});

test("daily periods include both Singapore date boundaries without leaking adjacent days", () => {
  const items = [
    transaction({ id: "before", occurredAt: "2026-11-29T15:59:59.999Z" }),
    transaction({ id: "start", occurredAt: "2026-11-29T16:00:00Z" }),
    transaction({ id: "end", occurredAt: "2026-11-30T15:59:59.999Z" }),
    transaction({ id: "after", occurredAt: "2026-11-30T16:00:00Z" }),
  ];
  assert.equal(singaporeDate("2026-11-29T16:00:00Z"), "2026-11-30");
  assert.deepEqual(
    transactionsInPeriod(items, periodFor("Day", "2026-11-30")).map(
      (t) => t.id,
    ),
    ["end", "start"],
  );
});

test("weeks run Monday through Sunday across month and year boundaries", () => {
  assert.deepEqual(periodFor("Week", "2026-11-29"), {
    mode: "Week",
    start: "2026-11-23",
    end: "2026-11-29",
  });
  assert.deepEqual(periodFor("Week", "2026-11-30"), {
    mode: "Week",
    start: "2026-11-30",
    end: "2026-12-06",
  });
  assert.deepEqual(periodFor("Week", "2027-01-01"), {
    mode: "Week",
    start: "2026-12-28",
    end: "2027-01-03",
  });
});

test("month navigation preserves full months through leap days and year changes", () => {
  const january = periodFor("Month", "2024-01-31");
  assert.deepEqual(movePeriod(january, 1), {
    mode: "Month",
    start: "2024-02-01",
    end: "2024-02-29",
  });
  assert.equal(periodFor("Month", "2026-02-28").end, "2026-02-28");
  assert.deepEqual(movePeriod(periodFor("Month", "2026-12-31"), 1), {
    mode: "Month",
    start: "2027-01-01",
    end: "2027-01-31",
  });
  assert.equal(shiftCalendarMonth("2026-01", -1), "2025-12");
});

test("custom periods are inclusive and shift by their full span", () => {
  const period = {
    mode: "Custom" as const,
    start: "2026-11-27",
    end: "2026-11-30",
  };
  assert.deepEqual(movePeriod(period, 1), {
    mode: "Custom",
    start: "2026-12-01",
    end: "2026-12-04",
  });
  assert.deepEqual(movePeriod(period, -1), {
    mode: "Custom",
    start: "2026-11-23",
    end: "2026-11-26",
  });
  assert.equal(
    transactionsInPeriod(
      [
        transaction({ occurredAt: "2026-11-27T00:00:00+08:00" }),
        transaction({ occurredAt: "2026-11-30T23:59:59+08:00" }),
        transaction({ occurredAt: "2026-12-01T00:00:00+08:00" }),
      ],
      period,
    ).length,
    2,
  );
});

test("calendar validation rejects impossible, reversed and unsupported date ranges", () => {
  for (const date of [
    "",
    "2026-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-2-01",
    "0000-01-01",
    "+010000-01-01",
  ])
    assert.equal(isCalendarDate(date), false, date);
  assert.equal(isCalendarDate("2024-02-29"), true);
  assert.equal(
    validPeriod({ mode: "Custom", start: "2026-11-30", end: "2026-11-01" }),
    false,
  );
  assert.throws(() => periodFor("Month", "2026-02-30"));
  assert.equal(movePeriod(periodFor("Month", "9999-12-01"), 1), null);
  assert.equal(movePeriod(periodFor("Day", "0001-01-01"), -1), null);
});

test("spending categories reconcile with net totals and exclude transfers, FX, income and excluded items", () => {
  const items = [
    transaction({ amountMinor: 1000 }),
    transaction({ category: "Shopping", amountMinor: 2000 }),
    transaction({
      category: "Shopping",
      amountMinor: 500,
      flow: "refund",
      direction: "in",
    }),
    transaction({
      category: "Bills",
      amountMinor: 700,
      flow: "refund",
      direction: "in",
    }),
    transaction({ amountMinor: 9999, excluded: true }),
    transaction({ currency: "USD", amountMinor: 5000 }),
    transaction({
      currency: "JPY",
      amountMinor: 100,
      flow: "refund",
      direction: "in",
    }),
    transaction({
      amountMinor: 9999,
      flow: "income",
      direction: "in",
      category: "Income",
    }),
    transaction({ amountMinor: 2500, flow: "transfer", direction: "in" }),
    transaction({ amountMinor: 2500, flow: "transfer", excluded: true }),
  ];
  const summary = spendingSummary(items);
  assert.equal(summary.spent, 1800);
  assert.equal(summary.purchases, 2);
  assert.equal(summary.refunds, 2);
  assert.equal(summary.transfers, 1);
  assert.equal(summary.unconverted, 2);
  assert.deepEqual(
    summary.categories.map((c) => [c.category, c.amount]),
    [
      ["Shopping", 1500],
      ["Food & drinks", 1000],
      ["Bills", -700],
    ],
  );
  assert.equal(
    summary.categories.reduce((sum, c) => sum + c.amount, 0),
    summary.spent,
  );
});

test("refund-only and net-zero periods retain their category amounts", () => {
  const refund = transaction({
    amountMinor: 750,
    flow: "refund",
    direction: "in",
  });
  assert.equal(spendingSummary([refund]).spent, -750);
  const zero = spendingSummary([refund, transaction({ amountMinor: 750 })]);
  assert.equal(zero.spent, 0);
  assert.equal(zero.categories.length, 1);
  assert.equal(zero.categories[0].amount, 0);
  assert.deepEqual(spendingSummary([]).categories, []);
});

test("activity filters and five-item pages leave period spending totals intact", () => {
  const items = Array.from({ length: 12 }, (_, i) =>
    transaction({
      id: String(i),
      amountMinor: 100,
      merchant: i === 0 ? "Synthetic bakery" : "Synthetic cafe",
    }),
  );
  items.push(
    transaction({ id: "transfer", flow: "transfer", direction: "in" }),
  );
  const total = spendingSummary(items).spent;
  assert.equal(filterActivity(items, " bakery ", "All activity").length, 1);
  assert.equal(filterActivity(items, "", "Transfers").length, 1);
  const pages = [0, 1, 2].map((index) => activityPage(items, index));
  assert.deepEqual(
    pages.map((page) => page.items.length),
    [5, 5, 3],
  );
  assert.equal(
    new Set(pages.flatMap((page) => page.items.map((t) => t.id))).size,
    13,
  );
  assert.equal(activityPage(items, 99).page, 2);
  assert.equal(
    activityPage(filterActivity(items, "bakery", "All activity"), 2).page,
    0,
  );
  assert.equal(activityPage([], 99).from, 0);
  assert.equal(activityPage([], 99).to, 0);
  assert.equal(total, 1200);
  assert.equal(spendingSummary(items).spent, total);
});

test("date labels keep the year for cross-month and cross-year selections", () => {
  assert.equal(
    formatPeriod({ start: "2026-11-01", end: "2026-11-30" }),
    "1–30 Nov 2026",
  );
  assert.equal(
    formatPeriod({ start: "2026-12-28", end: "2027-01-03" }),
    "28 Dec 2026 – 3 Jan 2027",
  );
});
