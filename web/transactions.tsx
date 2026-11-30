import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Category, Transaction } from "../shared/model";
import { money } from "../shared/money";
import { Icon } from "./icons";
import {
  activityPage,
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
  type ActivityFilter,
  type PeriodMode,
  type TransactionPeriod,
} from "./transaction-period";
import "./transactions.css";

const modes: PeriodMode[] = ["Day", "Week", "Month", "Custom"];
const categoryColours: Record<Category, string> = {
  "Food & drinks": "#587c9b",
  Groceries: "#628e88",
  Transport: "#b58a4a",
  Shopping: "#b87163",
  Entertainment: "#7b8fa2",
  Health: "#8b976d",
  Travel: "#547e8f",
  Bills: "#8b95a4",
  Income: "#8b8174",
  Uncategorised: "#777777",
};

function PeriodCalendar({
  value,
  onApply,
  onClose,
}: {
  value: TransactionPeriod;
  onApply: (period: TransactionPeriod) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [draft, setDraft] = useState(value);
  const [month, setMonth] = useState(value.start.slice(0, 7));
  const [pickingEnd, setPickingEnd] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const first = new Date(`${month}-01T12:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1);
  last.setUTCDate(0);
  const previousMonth = shiftCalendarMonth(month, -1);
  const nextMonth = shiftCalendarMonth(month, 1);
  const changeDate = (field: "start" | "end", date: string) => {
    setDraft((current) => ({ ...current, mode: "Custom", [field]: date }));
    setPickingEnd(false);
    setError("");
    if (isCalendarDate(date)) setMonth(date.slice(0, 7));
  };
  return (
    <dialog
      ref={ref}
      className="period-calendar"
      aria-labelledby={titleId}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="modal-heading">
        <h2 id={titleId}>Choose period</h2>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="Close calendar"
        >
          <Icon name="close" />
        </button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const start = String(fields.get("start") ?? "");
          const end = String(fields.get("end") ?? "");
          const selected: TransactionPeriod = {
            mode:
              start === draft.start && end === draft.end
                ? draft.mode
                : "Custom",
            start,
            end,
          };
          setDraft(selected);
          if (!validPeriod(selected)) {
            setError("Choose a valid end date on or after the start date.");
            return;
          }
          onApply(selected);
        }}
      >
        <div className="calendar-month-heading">
          <button
            type="button"
            className="icon-button"
            aria-label="Previous calendar month"
            disabled={!previousMonth}
            onClick={() => previousMonth && setMonth(previousMonth)}
          >
            <Icon name="arrow-left" size={17} />
          </button>
          <strong aria-live="polite">
            {first.toLocaleDateString("en-GB", {
              timeZone: "UTC",
              month: "long",
              year: "numeric",
            })}
          </strong>
          <button
            type="button"
            className="icon-button"
            aria-label="Next calendar month"
            disabled={!nextMonth}
            onClick={() => nextMonth && setMonth(nextMonth)}
          >
            <Icon name="arrow" size={17} />
          </button>
        </div>
        <div
          className="period-calendar-grid"
          role="group"
          aria-label="Calendar dates"
        >
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => (
            <span className="calendar-weekday" key={day}>
              {day}
            </span>
          ))}
          {Array.from({ length: offset }, (_, index) => (
            <span key={`blank-${index}`} aria-hidden="true" />
          ))}
          {Array.from({ length: last.getUTCDate() }, (_, index) => {
            const date = `${month}-${String(index + 1).padStart(2, "0")}`;
            const selected = date >= draft.start && date <= draft.end;
            const endpoint = date === draft.start || date === draft.end;
            return (
              <button
                key={date}
                type="button"
                className={`calendar-date ${selected ? "in-range" : ""} ${endpoint ? "endpoint" : ""}`}
                aria-label={formatPeriod({ start: date, end: date })}
                aria-pressed={selected}
                onClick={() => {
                  setError("");
                  if (draft.mode !== "Custom") {
                    setDraft(periodFor(draft.mode, date));
                  } else if (!pickingEnd) {
                    setDraft({ mode: "Custom", start: date, end: date });
                    setPickingEnd(true);
                  } else {
                    const [start, end] = [draft.start, date].sort();
                    setDraft({ mode: "Custom", start, end });
                    setPickingEnd(false);
                  }
                }}
              >
                {index + 1}
              </button>
            );
          })}
        </div>
        <div className="calendar-date-fields">
          <label>
            From
            <input
              type="date"
              name="start"
              min="0001-01-01"
              max="9999-12-31"
              value={draft.start}
              required
              onChange={(event) => changeDate("start", event.target.value)}
            />
          </label>
          <label>
            To
            <input
              type="date"
              name="end"
              min="0001-01-01"
              max="9999-12-31"
              value={draft.end}
              required
              onChange={(event) => changeDate("end", event.target.value)}
            />
          </label>
        </div>
        <p className="calendar-help" aria-live="polite">
          {draft.mode === "Custom"
            ? pickingEnd
              ? "Choose the end date."
              : "Choose a start and end date, or use the fields above."
            : `Choose a date to select its ${draft.mode.toLowerCase()}.`}
        </p>
        <small>Singapore time · Inclusive dates · Weeks start Monday</small>
        {error && (
          <p className="calendar-validation" role="alert">
            {error}
          </p>
        )}
        <div className="calendar-actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Apply period</button>
        </div>
      </form>
    </dialog>
  );
}

export function TransactionsPage({
  transactions,
  truncated = false,
  renderActivity,
}: {
  transactions: Transaction[];
  truncated?: boolean;
  renderActivity: (items: Transaction[], filtered: boolean) => ReactNode;
}) {
  const [anchor, setAnchor] = useState(() => singaporeDate(new Date()));
  const [period, setPeriod] = useState(() => periodFor("Month", anchor));
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ActivityFilter>("All activity");
  const [requestedPage, setRequestedPage] = useState(0);
  const [mobile, setMobile] = useState(
    () => window.matchMedia("(max-width: 600px)").matches,
  );
  const [calendarValue, setCalendarValue] = useState<TransactionPeriod | null>(
    null,
  );
  const [scrolled, setScrolled] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activityHeading = useRef<HTMLDivElement>(null);
  const scrollId = useId();
  useEffect(() => {
    const media = window.matchMedia("(max-width: 600px)");
    const change = () => setMobile(media.matches);
    media.addEventListener("change", change);
    change();
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    setRequestedPage(0);
    setScrolled(false);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [period, search, filter, mobile]);

  const periodItems = useMemo(
    () => transactionsInPeriod(transactions, period),
    [transactions, period],
  );
  // Search, list filters and pagination intentionally do not affect period totals.
  const summary = useMemo(() => spendingSummary(periodItems), [periodItems]);
  const visible = useMemo(
    () => filterActivity(periodItems, search, filter),
    [periodItems, search, filter],
  );
  const pagination = activityPage(visible, requestedPage);
  const previous = movePeriod(period, -1);
  const next = movePeriod(period, 1);
  const showShares =
    summary.spent > 0 && summary.categories.every((c) => c.amount >= 0);
  const setActivityPage = (page: number) => {
    setRequestedPage(page);
    activityHeading.current?.scrollIntoView({ block: "start" });
  };
  return (
    <div className="transactions-page">
      <div className="transaction-period-controls">
        <div
          className="transaction-period-modes"
          role="group"
          aria-label="Time period"
        >
          {modes.map((mode) => {
            const candidate =
              mode === "Custom" ? null : periodFor(mode, anchor);
            return (
              <button
                type="button"
                key={mode}
                aria-pressed={period.mode === mode}
                disabled={candidate !== null && !validPeriod(candidate)}
                onClick={() => {
                  if (candidate) setPeriod(candidate);
                  else setCalendarValue({ ...period, mode: "Custom" });
                }}
              >
                {mode}
              </button>
            );
          })}
        </div>
        <div className="transaction-range-navigation">
          <button
            className="icon-button"
            type="button"
            aria-label="Previous period"
            disabled={!previous}
            onClick={() => {
              if (previous) {
                setPeriod(previous);
                setAnchor(previous.start);
              }
            }}
          >
            <Icon name="arrow-left" size={16} />
          </button>
          <button
            className="secondary transaction-range-button"
            type="button"
            aria-label={`Choose period: ${formatPeriod(period)}`}
            aria-haspopup="dialog"
            aria-expanded={calendarValue !== null}
            onClick={() => setCalendarValue(period)}
          >
            <Icon name="calendar" size={17} />
            {formatPeriod(period)}
          </button>
          <button
            className="icon-button"
            type="button"
            aria-label="Next period"
            disabled={!next}
            onClick={() => {
              if (next) {
                setPeriod(next);
                setAnchor(next.start);
              }
            }}
          >
            <Icon name="arrow" size={16} />
          </button>
        </div>
      </div>
      {truncated && (
        <p className="transaction-period-warning" role="note">
          Only the latest 5,000 received transactions are loaded. Older activity
          may be missing from this period, so its totals may be incomplete.
        </p>
      )}
      <div className="transaction-workspace">
        <section
          className="panel transaction-activity-panel"
          aria-labelledby={`${scrollId}-heading`}
        >
          <div className="transaction-activity-heading" ref={activityHeading}>
            <h2 id={`${scrollId}-heading`}>Activity</h2>
            <small>
              {visible.length}{" "}
              {visible.length === 1 ? "transaction" : "transactions"}
            </small>
          </div>
          <label className="search transaction-activity-search">
            <Icon name="search" size={17} />
            <input
              type="search"
              placeholder="Search activity…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="Search transactions"
              aria-controls={scrollId}
            />
          </label>
          <div className="transaction-activity-toolbar">
            <small>Selected period</small>
            <select
              aria-label="Filter transactions"
              aria-controls={scrollId}
              value={filter}
              onChange={(event) =>
                setFilter(event.target.value as ActivityFilter)
              }
            >
              {(
                [
                  "All activity",
                  "Spending",
                  "Transfers",
                  "Needs attention",
                ] as const
              ).map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </div>
          <div
            id={scrollId}
            className="transaction-activity-scroll"
            ref={scrollRef}
            role="region"
            aria-label="Transactions for selected period"
            onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 2)}
          >
            {renderActivity(mobile ? pagination.items : visible, true)}
          </div>
          <div className="transaction-activity-footer">
            <span aria-live="polite">
              {mobile
                ? `${pagination.from}–${pagination.to} of ${visible.length}`
                : visible.length > 5
                  ? `Scroll for more · ${visible.length} transactions`
                  : `${visible.length} ${visible.length === 1 ? "transaction" : "transactions"}`}
            </span>
            {mobile ? (
              <div
                className="transaction-pagination"
                role="group"
                aria-label="Activity pages"
              >
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Previous five transactions"
                  aria-controls={scrollId}
                  disabled={pagination.page === 0}
                  onClick={() => setActivityPage(pagination.page - 1)}
                >
                  <Icon name="arrow-left" size={16} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Next five transactions"
                  aria-controls={scrollId}
                  disabled={pagination.page === pagination.pageCount - 1}
                  onClick={() => setActivityPage(pagination.page + 1)}
                >
                  <Icon name="arrow" size={16} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="text-button"
                disabled={!scrolled}
                onClick={() =>
                  scrollRef.current?.scrollTo({
                    top: 0,
                    behavior: window.matchMedia(
                      "(prefers-reduced-motion: reduce)",
                    ).matches
                      ? "instant"
                      : "smooth",
                  })
                }
              >
                <Icon name="up" size={15} />
                Top of list
              </button>
            )}
          </div>
        </section>
        <aside
          className="transaction-summary"
          aria-label="Spending for selected period"
        >
          <section
            className="transaction-spending-card"
            aria-label="Total spending"
          >
            <div className="transaction-spending-label">
              <span>Total spending</span>
              <Icon name="wallet" size={19} />
            </div>
            <div className="transaction-spending-amount">
              {money(summary.spent)}
            </div>
            <p>{formatPeriod(period)}</p>
            <div className="transaction-spending-meta">
              {summary.purchases}{" "}
              {summary.purchases === 1 ? "purchase" : "purchases"}
              {summary.refunds > 0 &&
                ` · ${summary.refunds} ${summary.refunds === 1 ? "refund" : "refunds"}`}
              {summary.transfers > 0 &&
                ` · ${summary.transfers} ${summary.transfers === 1 ? "transfer" : "transfers"} excluded`}
            </div>
          </section>
          <section className="panel transaction-category-panel">
            <h2>By category</h2>
            {summary.categories.length ? (
              <div className="transaction-category-list">
                {summary.categories.map(({ category, amount }) => (
                  <div className="transaction-category-row" key={category}>
                    <span
                      className="transaction-category-dot"
                      style={{ backgroundColor: categoryColours[category] }}
                    />
                    <div>
                      {category}
                      {showShares ? (
                        <small>
                          {((amount / summary.spent) * 100).toFixed(1)}% of
                          spending
                        </small>
                      ) : (
                        <small>
                          {amount < 0 ? "Net refund" : "After refunds"}
                        </small>
                      )}
                    </div>
                    <strong>{money(amount)}</strong>
                  </div>
                ))}
              </div>
            ) : (
              <p className="transaction-category-empty">
                No SGD spending this period. Choose another date range.
              </p>
            )}
            <p className="transaction-summary-note">
              Period totals exclude transfers, excluded payments and unconverted
              currencies. Refunds reduce spending.
              <br />
              Activity filters don’t change this summary.
            </p>
            {summary.unconverted > 0 && (
              <p className="transaction-currency-note">
                {summary.unconverted} foreign-currency{" "}
                {summary.unconverted === 1
                  ? "payment keeps its"
                  : "payments keep their"}{" "}
                original {summary.unconverted === 1 ? "currency" : "currencies"}{" "}
                in activity. No FX rate is guessed.
              </p>
            )}
          </section>
        </aside>
      </div>
      {calendarValue && (
        <PeriodCalendar
          value={calendarValue}
          onClose={() => setCalendarValue(null)}
          onApply={(next) => {
            setPeriod(next);
            setAnchor(next.start);
            setCalendarValue(null);
          }}
        />
      )}
    </div>
  );
}
