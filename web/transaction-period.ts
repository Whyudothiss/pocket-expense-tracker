import { CATEGORIES, type Transaction } from "../shared/model";

export type PeriodMode = "Day" | "Week" | "Month" | "Custom";
export interface TransactionPeriod {
  mode: PeriodMode;
  start: string;
  end: string;
}
export type ActivityFilter =
  "All activity" | "Spending" | "Transfers" | "Needs attention";

const dayMilliseconds = 86_400_000;
const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Singapore",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function singaporeDate(instant: string | Date): string {
  const parts = dateFormatter.formatToParts(new Date(instant));
  return ["year", "month", "day"]
    .map((type) =>
      parts
        .find((part) => part.type === type)!
        .value.padStart(type === "year" ? 4 : 2, "0"),
    )
    .join("-");
}

// Calendar arithmetic uses UTC noon, independently of the browser's time zone.
function calendarDate(date: string): Date {
  return new Date(`${date}T12:00:00Z`);
}
function dateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}
export function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "0001-01-01") return false;
  const parsed = calendarDate(date);
  return Number.isFinite(parsed.getTime()) && dateString(parsed) === date;
}
export function validPeriod(period: TransactionPeriod): boolean {
  return (
    isCalendarDate(period.start) &&
    isCalendarDate(period.end) &&
    period.start <= period.end
  );
}
export function shiftCalendarDate(date: string, days: number): string {
  const next = calendarDate(date);
  next.setUTCDate(next.getUTCDate() + days);
  return dateString(next);
}
export function shiftCalendarMonth(
  month: string,
  delta: number,
): string | null {
  const date = calendarDate(`${month}-01`);
  date.setUTCMonth(date.getUTCMonth() + delta);
  const result = dateString(date);
  return isCalendarDate(result) ? result.slice(0, 7) : null;
}
export function periodFor(
  mode: Exclude<PeriodMode, "Custom">,
  anchor: string,
): TransactionPeriod {
  if (!isCalendarDate(anchor)) throw new Error("Choose a valid calendar date.");
  if (mode === "Day") return { mode, start: anchor, end: anchor };
  if (mode === "Week") {
    const start = shiftCalendarDate(
      anchor,
      -((calendarDate(anchor).getUTCDay() + 6) % 7),
    );
    return { mode, start, end: shiftCalendarDate(start, 6) };
  }
  const start = `${anchor.slice(0, 7)}-01`;
  const end = calendarDate(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  end.setUTCDate(0);
  return { mode, start, end: dateString(end) };
}
export function movePeriod(
  period: TransactionPeriod,
  direction: -1 | 1,
): TransactionPeriod | null {
  let next: TransactionPeriod;
  if (period.mode === "Month") {
    const month = shiftCalendarMonth(period.start.slice(0, 7), direction);
    if (!month) return null;
    next = periodFor("Month", `${month}-01`);
  } else {
    const days =
      Math.round(
        (calendarDate(period.end).getTime() -
          calendarDate(period.start).getTime()) /
          dayMilliseconds,
      ) + 1;
    next = {
      mode: period.mode,
      start: shiftCalendarDate(period.start, direction * days),
      end: shiftCalendarDate(period.end, direction * days),
    };
  }
  return validPeriod(next) ? next : null;
}
export function formatPeriod(period: Pick<TransactionPeriod, "start" | "end">) {
  const format = (date: string) =>
    calendarDate(date).toLocaleDateString("en-GB", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  if (period.start === period.end) return format(period.start);
  if (period.start.slice(0, 7) === period.end.slice(0, 7))
    return `${calendarDate(period.start).getUTCDate()}–${format(period.end)}`;
  return `${format(period.start)} – ${format(period.end)}`;
}
export function transactionsInPeriod(
  transactions: Transaction[],
  period: TransactionPeriod,
): Transaction[] {
  return transactions
    .filter((transaction) => {
      const date = singaporeDate(transaction.occurredAt);
      return date >= period.start && date <= period.end;
    })
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
}
export function filterActivity(
  transactions: Transaction[],
  search: string,
  filter: ActivityFilter,
): Transaction[] {
  const query = search.trim().toLowerCase();
  return transactions.filter(
    (t) =>
      `${t.merchant} ${t.category} ${t.channel} ${t.note}`
        .toLowerCase()
        .includes(query) &&
      (filter === "All activity" ||
        (filter === "Spending"
          ? t.flow === "expense" || t.flow === "refund"
          : filter === "Transfers"
            ? t.flow === "transfer"
            : t.possibleDuplicate || t.category === "Uncategorised")),
  );
}
export function spendingSummary(transactions: Transaction[]) {
  const spendable = transactions.filter(
    (t) =>
      !t.excluded &&
      t.currency === "SGD" &&
      (t.flow === "expense" || t.flow === "refund"),
  );
  const categories = CATEGORIES.map((category) => {
    const items = spendable.filter((t) => t.category === category);
    return {
      category,
      count: items.length,
      amount: items.reduce(
        (sum, t) =>
          sum + (t.flow === "refund" ? -t.amountMinor : t.amountMinor),
        0,
      ),
    };
  })
    .filter((category) => category.count > 0)
    .sort((a, b) => b.amount - a.amount);
  return {
    spent: categories.reduce((sum, category) => sum + category.amount, 0),
    categories,
    purchases: spendable.filter((t) => t.flow === "expense").length,
    refunds: spendable.filter((t) => t.flow === "refund").length,
    transfers: transactions.filter((t) => !t.excluded && t.flow === "transfer")
      .length,
    unconverted: transactions.filter(
      (t) =>
        !t.excluded &&
        t.currency !== "SGD" &&
        (t.flow === "expense" || t.flow === "refund"),
    ).length,
  };
}

export function dailySpending(transactions: Transaction[], month: string) {
  const period = periodFor("Month", `${month}-01`);
  const days = Array.from(
    { length: Number(period.end.slice(8)) },
    (_, index) => ({
      date: `${month}-${String(index + 1).padStart(2, "0")}`,
      amount: 0,
    }),
  );
  for (const transaction of transactions) {
    if (
      transaction.excluded ||
      transaction.currency !== "SGD" ||
      (transaction.flow !== "expense" && transaction.flow !== "refund")
    )
      continue;
    const date = singaporeDate(transaction.occurredAt);
    if (date < period.start || date > period.end) continue;
    days[Number(date.slice(8)) - 1].amount +=
      transaction.flow === "refund"
        ? -transaction.amountMinor
        : transaction.amountMinor;
  }
  return days;
}
export function activityPage(
  transactions: Transaction[],
  requestedPage: number,
) {
  const pageCount = Math.max(1, Math.ceil(transactions.length / 5));
  const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
  const offset = page * 5;
  return {
    page,
    pageCount,
    items: transactions.slice(offset, offset + 5),
    from: transactions.length ? offset + 1 : 0,
    to: Math.min(offset + 5, transactions.length),
  };
}
