import {
  useId,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { Transaction } from "../shared/model";
import { money } from "../shared/money";
import type { CategoryBudget } from "../shared/budgets";
import { BudgetProgress } from "./budgets";
import { categoryColours } from "./design";
import { Icon } from "./icons";
import { AnimatedMoney, useReveal } from "./motion";
import {
  formatPeriod,
  dailySpending,
  spendingSummary,
} from "./transaction-period";

export function Overview({
  transactions,
  month,
  budget,
  categoryBudgets,
  editBudget,
  viewTransactions,
  recentActivity,
}: {
  transactions: Transaction[];
  month: string;
  budget: number | null;
  categoryBudgets: CategoryBudget[];
  editBudget: () => void;
  viewTransactions: () => void;
  recentActivity: ReactNode;
}) {
  const ready = useReveal();
  const chartId = useId();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const summary = useMemo(() => spendingSummary(transactions), [transactions]);
  const daily = useMemo(
    () => dailySpending(transactions, month),
    [transactions, month],
  );
  const peak = daily.reduce((a, b) => (a.amount >= b.amount ? a : b));
  const selected = daily.find((day) => day.date === selectedDay);
  const readout = selected ?? peak;
  const purchases = transactions.filter(
    (t) => !t.excluded && t.currency === "SGD" && t.flow === "expense",
  );
  const largest = purchases.reduce<Transaction | null>(
    (a, b) => (!a || b.amountMinor > a.amountMinor ? b : a),
    null,
  );
  const hasShares =
    summary.spent > 0 && summary.categories.every((c) => c.amount >= 0);
  let offset = 0;
  const budgetPercent =
    budget !== null && budget > 0
      ? Math.min(100, Math.max(0, (summary.spent / budget) * 100))
      : 0;
  const tone = (category: keyof typeof categoryColours) =>
    ({ "--category-colour": categoryColours[category] }) as CSSProperties;
  return (
    <div className={`slate-overview${ready ? " revealed" : ""}`}>
      <div className="slate-overview-top">
        <section
          className="slate-hero overview-spending"
          aria-label="Total spending"
        >
          <div className="slate-hero-heading">
            <span>Total spent</span>
            <Icon name="wallet" size={19} />
          </div>
          <div className="slate-total">
            <AnimatedMoney amount={summary.spent} />
          </div>
          <p>
            {summary.purchases}{" "}
            {summary.purchases === 1 ? "purchase" : "purchases"}
            {summary.refunds > 0 &&
              ` · ${summary.refunds} ${summary.refunds === 1 ? "refund" : "refunds"}`}
          </p>
          <div className="slate-budget">
            <div>
              <span>
                {budget !== null ? (
                  <>
                    <b>{money(Math.abs(budget - summary.spent))}</b>{" "}
                    {summary.spent > budget ? "over budget" : "left to spend"}
                  </>
                ) : (
                  "Monthly budget"
                )}
              </span>
              <button
                type="button"
                onClick={editBudget}
                aria-label={
                  budget !== null ? "Edit monthly budget" : "Set a budget"
                }
              >
                {budget !== null ? `of ${money(budget)}` : "Set a budget"}
                <Icon name="arrow" size={13} />
              </button>
            </div>
            {budget !== null && budget > 0 && (
              <div
                className="slate-track"
                role="meter"
                aria-label="Monthly budget used"
                aria-valuenow={budgetPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuetext={`${money(summary.spent)} spent of ${money(budget)}`}
              >
                <span style={{ width: ready ? `${budgetPercent}%` : "0%" }} />
              </div>
            )}
          </div>
        </section>
        <section className="panel slate-days-panel">
          <div className="slate-section-heading">
            <h2>Day by day</h2>
            <span>
              {selected ? "" : "Peak · "}
              {formatPeriod({ start: readout.date, end: readout.date })} ·{" "}
              <b>{money(readout.amount)}</b>
            </span>
          </div>
          <div
            className="slate-days"
            role="group"
            aria-label="Daily net spending in SGD"
          >
            {daily.map((day) => (
              <button
                key={day.date}
                type="button"
                className={`${day.amount > 0 && day.date === peak.date ? "peak " : ""}${selectedDay === day.date ? "selected" : ""}`}
                aria-label={`${formatPeriod({ start: day.date, end: day.date })}: ${money(day.amount)}`}
                aria-pressed={selectedDay === day.date}
                onPointerEnter={() => setSelectedDay(day.date)}
                onFocus={() => setSelectedDay(day.date)}
                onClick={() => setSelectedDay(day.date)}
              >
                <span
                  style={{
                    height:
                      ready && peak.amount > 0
                        ? `${(Math.max(0, day.amount) / peak.amount) * 100}%`
                        : "0%",
                  }}
                />
              </button>
            ))}
          </div>
          <div className="slate-day-axis">
            <span>
              1{" "}
              {new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-GB", {
                month: "short",
                timeZone: "UTC",
              })}
            </span>
            <span>
              {daily.length}{" "}
              {new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-GB", {
                month: "short",
                timeZone: "UTC",
              })}
            </span>
          </div>
          {daily.some((day) => day.amount < 0) && (
            <small className="slate-chart-note">
              Net refund days appear at zero; their refunds reduce the total.
            </small>
          )}
        </section>
      </div>
      <BudgetProgress
        budgets={categoryBudgets}
        spending={summary.categories}
        edit={editBudget}
      />
      <section className="panel slate-categories">
        <h2>Where it went</h2>
        {summary.categories.length > 0 ? (
          <div
            className={`slate-category-split${hasShares ? "" : " without-ring"}`}
          >
            {hasShares && (
              <svg
                className="slate-donut"
                viewBox="0 0 140 140"
                role="img"
                aria-labelledby={`${chartId}-title`}
              >
                <title id={`${chartId}-title`}>
                  Spending by category: {money(summary.spent)}. Category amounts
                  are listed alongside.
                </title>
                <g transform="rotate(-90 70 70)">
                  {summary.categories
                    .filter((c) => c.amount > 0)
                    .map(({ category, amount }) => {
                      const share = (amount / summary.spent) * 100;
                      const start = offset;
                      offset += share;
                      return (
                        <circle
                          key={category}
                          cx="70"
                          cy="70"
                          r="54"
                          pathLength="100"
                          fill="none"
                          stroke={categoryColours[category]}
                          strokeWidth="16"
                          strokeLinecap="round"
                          strokeDasharray={`${ready ? Math.max(0, share - Math.min(0.8, share * 0.12)) : 0} 100`}
                          strokeDashoffset={-start}
                        />
                      );
                    })}
                </g>
                <text
                  className="slate-donut-total"
                  x="70"
                  y="68"
                  textAnchor="middle"
                >
                  {money(summary.spent)}
                </text>
                <text
                  className="slate-donut-label"
                  x="70"
                  y="84"
                  textAnchor="middle"
                >
                  total spent
                </text>
              </svg>
            )}
            <div className="slate-category-legend">
              {summary.categories.map(({ category, amount }) => (
                <div
                  className="slate-legend-row"
                  key={category}
                  style={tone(category)}
                >
                  <div>
                    <span className="slate-legend-name">
                      <i />
                      {category}
                    </span>
                    <span>
                      <b>{money(amount)}</b>
                      {hasShares && (
                        <small>
                          {((amount / summary.spent) * 100).toFixed(1)}%
                        </small>
                      )}
                    </span>
                  </div>
                  {hasShares && (
                    <span className="slate-legend-track">
                      <i
                        style={{
                          width: ready
                            ? `${(amount / summary.spent) * 100}%`
                            : "0%",
                        }}
                      />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="slate-empty">
            No SGD spending this month. Choose another month or check your
            connections.
          </p>
        )}
      </section>
      <div className="slate-stats">
        <div>
          <small>Largest purchase</small>
          <strong>{largest ? money(largest.amountMinor) : "—"}</strong>
          <span>{largest?.merchant ?? "No purchases"}</span>
        </div>
        <div>
          <small>Biggest day</small>
          <strong>{money(Math.max(0, peak.amount))}</strong>
          <span>
            {peak.amount > 0
              ? formatPeriod({ start: peak.date, end: peak.date })
              : "No spending"}
          </span>
        </div>
        <div>
          <small>Average purchase</small>
          <strong>
            {purchases.length
              ? money(
                  Math.round(
                    purchases.reduce((sum, t) => sum + t.amountMinor, 0) /
                      purchases.length,
                  ),
                )
              : "—"}
          </strong>
          <span>{purchases.length} purchases</span>
        </div>
      </div>
      <section className="panel">
        <div className="panel-heading">
          <h2>Recent activity</h2>
          <button className="text-button" onClick={viewTransactions}>
            View all
            <Icon name="arrow" size={15} />
          </button>
        </div>
        {recentActivity}
      </section>
    </div>
  );
}
