import { CATEGORIES, type Category } from "./model";
import { money, toMinor } from "./money";

export interface CategoryBudget {
  month: string;
  category: Category;
  amount_minor: number;
}
export interface MonthlyBudget {
  month: string;
  amount_minor: number;
}
export interface BudgetPlan {
  month: string;
  totalMinor: number;
  categories: { category: Category; amountMinor: number }[];
}
export const BUDGET_CATEGORIES = CATEGORIES.filter((c) => c !== "Income");
export const validBudgetMonth = (month: unknown): month is string =>
  typeof month === "string" && /^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month);

// Shared by the editor and API; validate the entire plan before saving any of it.
export function validateBudgetPlan(input: unknown): BudgetPlan {
  const plan = input as BudgetPlan | null;
  if (
    !plan ||
    !validBudgetMonth(plan.month) ||
    !Number.isSafeInteger(plan.totalMinor) ||
    plan.totalMinor < 0 ||
    !Array.isArray(plan.categories) ||
    plan.categories.length > BUDGET_CATEGORIES.length
  )
    throw new Error(
      "Use a valid month and a nonnegative monthly total in SGD.",
    );
  const seen = new Set<Category>();
  let sum = 0;
  for (const row of plan.categories) {
    if (
      !row ||
      !BUDGET_CATEGORIES.includes(
        row.category as (typeof BUDGET_CATEGORIES)[number],
      ) ||
      seen.has(row.category) ||
      !Number.isSafeInteger(row.amountMinor) ||
      row.amountMinor < 0
    )
      throw new Error(
        "Use each spending category once, with a nonnegative SGD amount.",
      );
    seen.add(row.category);
    sum += row.amountMinor;
    if (!Number.isSafeInteger(sum))
      throw new Error("Category budgets are outside the supported range.");
  }
  if (sum > plan.totalMinor)
    throw new Error(
      `Category budgets exceed your monthly total by ${money(sum - plan.totalMinor)}. Reduce a category or increase the total.`,
    );
  return {
    month: plan.month,
    totalMinor: plan.totalMinor,
    categories: plan.categories.filter((row) => row.amountMinor > 0),
  };
}

export function budgetAmount(value: string): number {
  const amount = value.trim();
  return /^0(?:\.0{1,2})?$/.test(amount) ? 0 : toMinor(amount, "SGD");
}

export function planForMonth(
  month: string,
  totals: MonthlyBudget[],
  categories: CategoryBudget[],
): BudgetPlan | null {
  const total = totals.find((b) => b.month === month);
  if (!total) return null;
  return {
    month,
    totalMinor: total.amount_minor,
    categories: categories
      .filter(
        (b) =>
          b.month === month && b.amount_minor > 0 && b.category !== "Income",
      )
      .map((b) => ({ category: b.category, amountMinor: b.amount_minor })),
  };
}
