import test from "node:test";
import assert from "node:assert/strict";
import {
  budgetAmount,
  planForMonth,
  validateBudgetPlan,
} from "../shared/budgets";
import { shiftCalendarMonth } from "../web/transaction-period";

test("budget amounts retain cents and accept an explicit zero", () => {
  assert.equal(budgetAmount(" 2,000.01 "), 200001);
  assert.equal(budgetAmount("0.00"), 0);
  for (const value of [
    "",
    "-1",
    "1.001",
    "1e3",
    "Infinity",
    "90071992547409.92",
  ])
    assert.throws(() => budgetAmount(value));
});

test("monthly plans allow flexible remainder, exact totals and total-only budgets", () => {
  for (const totalMinor of [50000, 60000]) {
    const plan = validateBudgetPlan({
      month: "2026-12",
      totalMinor,
      categories: [{ category: "Food & drinks", amountMinor: 50000 }],
    });
    assert.equal(plan.totalMinor, totalMinor);
  }
  assert.deepEqual(
    validateBudgetPlan({ month: "2026-12", totalMinor: 0, categories: [] })
      .categories,
    [],
  );
  assert.deepEqual(
    validateBudgetPlan({
      month: "2026-12",
      totalMinor: 100,
      categories: [{ category: "Groceries", amountMinor: 0 }],
    }).categories,
    [],
  );
  assert.throws(
    () =>
      validateBudgetPlan({
        month: "2026-12",
        totalMinor: 49999,
        categories: [{ category: "Food & drinks", amountMinor: 50000 }],
      }),
    /exceed.*0.01/,
  );
});

test("monthly plans reject invalid money, months, categories and duplicate categories", () => {
  const base = { month: "2026-12", totalMinor: 100, categories: [] };
  for (const input of [
    null,
    {},
    { ...base, month: "2026-13" },
    { ...base, month: "1999-12" },
    ...[-1, 0.1, "100", Number.MAX_SAFE_INTEGER + 1].map((totalMinor) => ({
      ...base,
      totalMinor,
    })),
    { ...base, categories: null },
    { ...base, categories: [null] },
    ...["Income", "Unknown"].map((category) => ({
      ...base,
      categories: [{ category, amountMinor: 1 }],
    })),
    ...[-1, 0.1, "1", Number.MAX_SAFE_INTEGER + 1].map((amountMinor) => ({
      ...base,
      categories: [{ category: "Groceries", amountMinor }],
    })),
    {
      ...base,
      categories: [
        { category: "Groceries", amountMinor: 1 },
        { category: "Groceries", amountMinor: 1 },
      ],
    },
    {
      ...base,
      totalMinor: Number.MAX_SAFE_INTEGER,
      categories: [
        { category: "Groceries", amountMinor: Number.MAX_SAFE_INTEGER },
        { category: "Transport", amountMinor: 1 },
      ],
    },
  ])
    assert.throws(() => validateBudgetPlan(input));
});

test("previous-month drafts use the previous calendar month and do not mutate source data", () => {
  const month = shiftCalendarMonth("2027-01", -1)!;
  assert.equal(month, "2026-12");
  const totals = [{ month, amount_minor: 200000 }];
  const categories = [
    { month, category: "Groceries" as const, amount_minor: 30000 },
  ];
  const draft = planForMonth(month, totals, categories)!;
  assert.equal(draft.totalMinor, 200000);
  draft.categories[0].amountMinor = 40000;
  assert.equal(categories[0].amount_minor, 30000);
  assert.equal(planForMonth("2026-11", totals, categories), null);
  assert.equal(
    planForMonth(month, [{ month, amount_minor: 0 }], [])!.totalMinor,
    0,
  );
});
