import { useState, type CSSProperties } from "react";
import {
  BUDGET_CATEGORIES,
  budgetAmount,
  planForMonth,
  validBudgetMonth,
  validateBudgetPlan,
  type BudgetPlan,
  type CategoryBudget,
  type MonthlyBudget,
} from "../shared/budgets";
import { money } from "../shared/money";
import type { Category } from "../shared/model";
import { shiftCalendarMonth } from "./transaction-period";
import { categoryColours } from "./design";
import { Icon } from "./icons";

type Draft = { total: string; rows: { category: Category; amount: string }[] };
const draftFor = (plan: BudgetPlan | null): Draft => ({
  total: plan ? (plan.totalMinor / 100).toFixed(2) : "",
  rows:
    plan?.categories.map((row) => ({
      category: row.category,
      amount: (row.amountMinor / 100).toFixed(2),
    })) ?? [],
});

export function BudgetEditor({
  month,
  totals,
  categories,
  changeMonth,
  save,
}: {
  month: string;
  totals: MonthlyBudget[];
  categories: CategoryBudget[];
  changeMonth: (month: string) => void;
  save: (plan: BudgetPlan) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(() =>
    draftFor(planForMonth(month, totals, categories)),
  );
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [beforeCopy, setBeforeCopy] = useState<Draft | null>(null);
  const previousMonth = shiftCalendarMonth(month, -1)!;
  const previous = planForMonth(previousMonth, totals, categories);
  const available = BUDGET_CATEGORIES.filter(
    (c) => !draft.rows.some((row) => row.category === c),
  );
  let plan: BudgetPlan | null = null;
  let validation = "";
  let categorySum: number | null = null;
  try {
    if (!draft.total.trim()) throw new Error("Enter your monthly total.");
    let totalMinor: number;
    try {
      totalMinor = budgetAmount(draft.total);
    } catch {
      throw new Error(
        "Enter a valid monthly total in SGD, with up to two decimal places.",
      );
    }
    const rows = draft.rows.map((row) => {
      try {
        return {
          category: row.category,
          amountMinor: budgetAmount(row.amount),
        };
      } catch {
        throw new Error(
          `Enter a valid SGD amount for ${row.category}, with up to two decimal places.`,
        );
      }
    });
    categorySum = rows.reduce((sum, row) => sum + row.amountMinor, 0);
    plan = validateBudgetPlan({ month, totalMinor, categories: rows });
  } catch (error) {
    validation = (error as Error).message;
  }

  return (
    <form
      className="budget-editor"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!plan || saving) return;
        setSaving(true);
        try {
          await save(plan);
        } finally {
          setSaving(false);
        }
      }}
    >
      <p className="modal-intro">
        Set your spending limit for the month. Category budgets are optional and
        must fit within this total.
      </p>
      <fieldset disabled={saving}>
        <label>
          Month
          <input
            type="month"
            value={month}
            min="2000-01"
            max="2099-12"
            required
            onChange={(event) => {
              if (validBudgetMonth(event.target.value))
                changeMonth(event.target.value);
            }}
          />
        </label>
        <div className="budget-copy">
          <button
            type="button"
            className="text-button"
            disabled={!previous || copied}
            onClick={() => {
              if (!previous) return;
              setBeforeCopy(draft);
              setDraft(draftFor(previous));
              setCopied(true);
            }}
          >
            Copy previous month
          </button>
          <small>
            {previous
              ? `Use ${previousMonth}’s total and category budgets. Save to apply.`
              : `No budget saved for ${previousMonth}.`}
          </small>
          {copied && (
            <p className="budget-copy-status" role="status">
              Copied into this draft.{" "}
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  if (beforeCopy) setDraft(beforeCopy);
                  setCopied(false);
                }}
              >
                Undo copy
              </button>
            </p>
          )}
        </div>
        <label className="budget-total">
          Monthly total · SGD
          <input
            value={draft.total}
            inputMode="decimal"
            placeholder="2,000.00"
            required
            aria-describedby="budget-total-help budget-validation"
            onChange={(event) =>
              setDraft({ ...draft, total: event.target.value })
            }
          />
          <small id="budget-total-help">
            All spending counts toward this limit, even without a category
            budget.
          </small>
        </label>
        <section
          className="budget-category-editor"
          aria-labelledby="budget-categories-heading"
        >
          <h3 id="budget-categories-heading">
            Category budgets <small>Optional</small>
          </h3>
          {draft.rows.length === 0 && (
            <p className="budget-explanation">
              You can use just a monthly total, or set aside part of it for
              specific categories.
            </p>
          )}
          {draft.rows.map((row, index) => (
            <div className="budget-edit-row" key={row.category}>
              <label>
                {row.category}
                <span className="budget-amount-control">
                  <span aria-hidden="true">S$</span>
                  <input
                    aria-label={`${row.category} budget in SGD`}
                    inputMode="decimal"
                    value={row.amount}
                    placeholder="0.00"
                    required
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        rows: draft.rows.map((r, i) =>
                          i === index
                            ? { ...r, amount: event.target.value }
                            : r,
                        ),
                      })
                    }
                  />
                </span>
              </label>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${row.category} budget`}
                onClick={() =>
                  setDraft({
                    ...draft,
                    rows: draft.rows.filter((_, i) => i !== index),
                  })
                }
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          ))}
          {available.length > 0 && (
            <label className="budget-add">
              Add category
              <select
                value=""
                onChange={(event) => {
                  if (event.target.value)
                    setDraft({
                      ...draft,
                      rows: [
                        ...draft.rows,
                        {
                          category: event.target.value as Category,
                          amount: "",
                        },
                      ],
                    });
                }}
              >
                <option value="">Choose a category…</option>
                {available.map((category) => (
                  <option key={category}>{category}</option>
                ))}
              </select>
            </label>
          )}
          <small>
            Set a category to 0 or remove it to leave it without a limit. Its
            transactions still count toward your monthly total.
          </small>
        </section>
        {plan && categorySum !== null && (
          <div className="budget-plan-summary" aria-live="polite">
            <div>
              <span>Category budgets combined</span>
              <strong>{money(categorySum)}</strong>
            </div>
            <div>
              <span>Not assigned to categories</span>
              <strong>{money(plan.totalMinor - categorySum)}</strong>
            </div>
            <p>
              This is part of your monthly total, available for any spending.
            </p>
          </div>
        )}
        <p
          id="budget-validation"
          className={
            validation && (draft.total || draft.rows.length) ? "error" : ""
          }
          aria-live="polite"
        >
          {draft.total || draft.rows.length ? validation : ""}
        </p>
        <button className="primary wide" disabled={!plan || saving}>
          {saving ? "Saving…" : "Save changes"}
        </button>
      </fieldset>
    </form>
  );
}

export function BudgetProgress({
  budgets,
  spending,
  edit,
}: {
  budgets: CategoryBudget[];
  spending: { category: Category; amount: number }[];
  edit: () => void;
}) {
  const active = budgets.filter((b) => b.amount_minor > 0);
  if (!active.length) return null;
  return (
    <section className="panel budget-progress">
      <div className="budget-progress-heading">
        <h2>Category budgets</h2>
        <button type="button" className="text-button" onClick={edit}>
          Edit budgets
        </button>
      </div>
      <div className="budget-progress-list">
        {active.map((row) => {
          const spent =
            spending.find((s) => s.category === row.category)?.amount ?? 0;
          const remaining = row.amount_minor - spent;
          return (
            <div
              className="budget-progress-row"
              key={row.category}
              style={
                {
                  "--category-colour": categoryColours[row.category],
                } as CSSProperties
              }
            >
              <div>
                <strong>{row.category}</strong>
                <span>
                  {money(spent)} of {money(row.amount_minor)} spent
                </span>
              </div>
              <div
                className="budget-progress-track"
                role="meter"
                aria-label={`${row.category} budget used`}
                aria-valuemin={0}
                aria-valuemax={row.amount_minor}
                aria-valuenow={Math.min(row.amount_minor, Math.max(0, spent))}
                aria-valuetext={`${money(spent)} spent of ${money(row.amount_minor)}; ${money(Math.abs(remaining))} ${remaining < 0 ? "over" : "left"}`}
              >
                <span
                  style={{
                    width: `${Math.min(100, Math.max(0, (spent / row.amount_minor) * 100))}%`,
                  }}
                />
              </div>
              <small className={remaining < 0 ? "budget-over" : ""}>
                {money(Math.abs(remaining))} {remaining < 0 ? "over" : "left"}
              </small>
            </div>
          );
        })}
      </div>
      <small>
        Refunds reduce spending. Transfers and excluded transactions stay
        outside budgets.
      </small>
    </section>
  );
}
