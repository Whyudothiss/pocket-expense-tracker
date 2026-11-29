import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import {
  CATEGORIES,
  COVERAGE_ROUTES,
  type Transaction,
  type Instrument,
  type IntakeToken,
  type CoverageEvidence,
  type HealthEvent,
  type Category,
} from "../shared/model";
import {
  currencyDigits,
  money,
  singaporeMonth,
  toMinor,
} from "../shared/money";
import "./style.css";
import { ApiError, BrowserSession } from "./session";

interface Tracker {
  user: { id: string; label: string };
  transactions: Transaction[];
  instruments: Instrument[];
  tokens: IntakeToken[];
  events: HealthEvent[];
  evidence: CoverageEvidence[];
  budgets: { month: string; category: Category; amount_minor: number }[];
  truncated?: boolean;
}
type Page = "Overview" | "Transactions" | "Connections" | "Coverage";
const paths: Record<string, React.ReactNode> = {
  Overview: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  Transactions: (
    <>
      <path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4 4-4-4 4-4" />
    </>
  ),
  Connections: (
    <>
      <path
        d="m10 13 4-4m-6 7-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m4 0 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"
        transform="translate(1 -1)"
      />
    </>
  ),
  Coverage: (
    <>
      <path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  arrow: <path d="m8 5 7 7-7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  wallet: (
    <>
      <rect x="3" y="5" width="18" height="15" rx="3" />
      <path d="M3 8V6a2 2 0 0 1 2-2l12-2v3m0 7h4v4h-4a2 2 0 0 1 0-4" />
    </>
  ),
  food: (
    <>
      <path d="M6 3v7m-3-7v5a3 3 0 0 0 6 0V3M6 11v10M17 21V3c-5 4-5 10 0 10" />
    </>
  ),
  transport: (
    <>
      <rect x="5" y="3" width="14" height="15" rx="4" />
      <path d="M5 11h14M8 18l-2 3m10-3 2 3M8 14h.01M16 14h.01" />
    </>
  ),
  shopping: (
    <>
      <path d="M5 7h14l2 14H3zM8 8V6a4 4 0 0 1 8 0v2" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="3" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
    </>
  ),
  search: (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 6 6" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6m0-10v.1" />
    </>
  ),
};
function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] ?? paths.wallet}
    </svg>
  );
}
function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: React.ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="modal-heading">
        <h2>{title}</h2>
        <button
          className="icon-button"
          onClick={close}
          aria-label="Close dialog"
        >
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
const dateLabel = (value: string) =>
  new Intl.DateTimeFormat("en-SG", {
    timeZone: "Asia/Singapore",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
const timeLabel = (value: string) =>
  new Intl.DateTimeFormat("en-SG", {
    timeZone: "Asia/Singapore",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
const categoryIcon = (category: string) =>
  category === "Food & drinks" || category === "Groceries"
    ? "food"
    : category === "Transport"
      ? "transport"
      : category === "Shopping"
        ? "shopping"
        : "wallet";

function sampleData(): Tracker {
  const current = new Date();
  current.setUTCHours(4, 30, 0, 0);
  const sample = (
    id: string,
    merchant: string,
    amountMinor: number,
    category: Category,
    hoursAgo: number,
  ): Transaction => ({
    id,
    merchant,
    amountMinor,
    category,
    currency: "SGD",
    ownerId: "sample",
    instrumentId: "sample-card",
    source: "apple_pay",
    provider: "dbs",
    direction: "out",
    flow: "expense",
    route: "apple_pay_tap",
    channel: "apple_pay",
    note: "",
    occurredAt: new Date(current.getTime() - hoursAgo * 3600000).toISOString(),
    receivedAt: current.toISOString(),
    timeBasis: "payment",
    reference: null,
    excluded: false,
    possibleDuplicate: false,
  });
  return {
    user: { id: "sample", label: "Alex" },
    transactions: [
      sample("sample-1", "Toast Box", 680, "Food & drinks", 0),
      sample("sample-2", "FairPrice Finest", 4235, "Groceries", 2),
      sample("sample-3", "SimplyGo", 218, "Transport", 5),
      sample("sample-4", "UNIQLO", 3990, "Shopping", 23),
      {
        ...sample("sample-5", "Jamie", 2500, "Uncategorised", 25),
        flow: "transfer",
        direction: "in",
        route: "paynow_in",
        source: "bank_email",
        channel: "paynow",
      },
    ],
    instruments: [
      {
        id: "sample-card",
        label: "DBS daily card",
        provider: "dbs",
        last4: "1234",
      },
    ],
    tokens: [],
    events: [],
    evidence: [],
    budgets: [
      {
        month: singaporeMonth(current.toISOString()),
        category: "Food & drinks",
        amount_minor: 40000,
      },
      {
        month: singaporeMonth(current.toISOString()),
        category: "Groceries",
        amount_minor: 30000,
      },
      {
        month: singaporeMonth(current.toISOString()),
        category: "Transport",
        amount_minor: 15000,
      },
      {
        month: singaporeMonth(current.toISOString()),
        category: "Shopping",
        amount_minor: 20000,
      },
    ],
  };
}

function App() {
  const [data, setData] = useState<Tracker | null>(null);
  const [page, setPage] = useState<Page>("Overview");
  const [demo, setDemo] = useState(false);
  const [locked, setLocked] = useState(true);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState("");
  const [invite, setInvite] = useState("");
  const [register, setRegister] = useState(false);
  const [month, setMonth] = useState(singaporeMonth(new Date().toISOString()));
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All activity");
  const [edit, setEdit] = useState<Transaction | null>(null);
  const [dialog, setDialog] = useState<
    "account" | "token" | "budget" | "verify" | "guide" | null
  >(null);
  const [secret, setSecret] = useState<{
    secret: string;
    endpoint: string;
    source: string;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const session = useRef<BrowserSession<Tracker> | null>(null);
  const clearPrivateState = () => {
    setData(null);
    setLocked(true);
    setSecret(null);
    setEdit(null);
    setDialog(null);
    setNotice("");
  };
  const api = <T = { ok: boolean },>(
    path: string,
    method = "GET",
    value?: unknown,
  ) => session.current!.request<T>(path, method, value);
  const load = () => session.current!.refresh();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page, locked]);
  useEffect(() => {
    const client = new BrowserSession<Tracker>({
      onData(next) {
        setData(next);
        setDemo(false);
        setLocked(false);
        setRestoring(false);
      },
      onLock(message) {
        clearPrivateState();
        setError(message);
        setRestoring(false);
      },
      onError: (error) => setError(error.message),
      onHidden: () => setSecret(null),
      onChecking() {
        clearPrivateState();
        setRestoring(true);
      },
    });
    session.current = client;
    let mounted = true;
    void client
      .restore()
      .catch((error) => {
        if (mounted && !(error instanceof ApiError && error.status === 401))
          setError(
            "Could not restore your session. Check your connection or unlock again.",
          );
        // No existing session is normal on a first visit.
        else if (mounted) setError("");
      })
      .finally(() => {
        if (mounted) setRestoring(false);
      });
    return () => {
      mounted = false;
      client.stop();
    };
  }, []);
  const unlock = async () => {
    setLoading(true);
    setError("");
    try {
      if (register) {
        const options = await api<
          Parameters<typeof startRegistration>[0]["optionsJSON"]
        >("/auth/register/options", "POST", { invite: invite.trim() });
        const response = await startRegistration({ optionsJSON: options });
        await api("/auth/register/verify", "POST", { response });
      } else {
        const options = await api<
          Parameters<typeof startAuthentication>[0]["optionsJSON"]
        >("/auth/login/options", "POST", {});
        const response = await startAuthentication({ optionsJSON: options });
        await api("/auth/login/verify", "POST", { response });
      }
      await session.current!.restore();
      setInvite("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const mutate = async (path: string, method: string, value?: unknown) => {
    if (demo) {
      setNotice(
        "This is sample data. Sign in to connect your accounts and save changes.",
      );
      return false;
    }
    try {
      await api(path, method, value);
      await load();
      setError("");
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  const preview = () => {
    session.current!.stop();
    setData(sampleData());
    setDemo(true);
    setLocked(false);
    setError("");
  };
  const exit = async () => {
    if (!demo) {
      try {
        await api("/auth/logout", "POST", {});
      } catch {
        setError("Could not log out. Check your connection and try again.");
        return;
      }
    }
    session.current!.stop();
    clearPrivateState();
    setDemo(false);
    setError("");
  };
  const open = (which: NonNullable<typeof dialog>) => {
    if (demo && which !== "guide")
      setNotice("Sample preview only. Sign in to complete setup.");
    else {
      setError("");
      setDialog(which);
    }
  };

  if (locked || !data)
    return (
      <div className="welcome">
        <header className="welcome-header">
          <a className="brand" href="/">
            <img src="/icon.svg" alt="" />
            pocket<span className="brand-dot">.</span>
          </a>
          <span className="tag">Made for your everyday</span>
        </header>
        <main className="welcome-body">
          <section>
            <span className="eyebrow">Your everyday spending</span>
            <h1>
              Your money,
              <br />a little clearer.
            </h1>
            <p className="welcome-copy">
              A quiet home for your everyday spending.
              <br />
              Connect once. Let your payments find their way here.
            </p>
            <div className="welcome-features">
              <span>
                <Icon name="check" /> Apple Pay + bank alerts
              </span>
              <span>
                <Icon name="lock" /> Just the two of you
              </span>
            </div>
            <div className="welcome-note">
              <Icon name="info" />
              <p>
                A limited MVP for DBS & POSB. Supported payments arrive
                automatically; route coverage stays visible.
              </p>
            </div>
          </section>
          <section className="signin-card">
            <div className="signin-symbol">
              <Icon name="wallet" size={30} />
            </div>
            <h2>{register ? "Create your passkey" : "Welcome back"}</h2>
            <p>
              {register
                ? "Use your one-time invitation to create a passkey."
                : "Use your passkey to securely unlock your spending."}
            </p>
            {register && (
              <label>
                One-time invitation
                <input
                  value={invite}
                  onChange={(e) => setInvite(e.target.value)}
                  type="password"
                  autoComplete="off"
                  placeholder="Paste your private invitation"
                />
              </label>
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <button
              className="primary wide"
              disabled={loading || restoring}
              onClick={unlock}
            >
              <Icon name="lock" />
              {restoring
                ? "Restoring session…"
                : loading
                  ? "Verifying…"
                  : register
                    ? "Create passkey"
                    : "Unlock with passkey"}
            </button>
            <button
              className="text-button wide"
              disabled={loading || restoring}
              onClick={() => {
                setRegister(!register);
                setError("");
              }}
            >
              {register
                ? "Already have a passkey? Sign in"
                : "First time here? Use an invitation"}
            </button>
            <div className="signin-divider">
              <span>take a look around</span>
            </div>
            <button
              className="secondary wide"
              disabled={loading || restoring}
              onClick={preview}
            >
              View sample tracker <Icon name="arrow" size={16} />
            </button>
            <small>
              Face ID, Touch ID or your device’s supported verification.
              <br />
              No bank passwords needed.
            </small>
          </section>
        </main>
        <footer className="welcome-footer">
          <span>SGD by default · Singapore time</span>
          <span>Expenses, quietly collected.</span>
        </footer>
      </div>
    );

  const monthly = data.transactions.filter(
    (t) => singaporeMonth(t.occurredAt) === month,
  );
  const spendable = monthly.filter(
    (t) =>
      !t.excluded &&
      t.currency === "SGD" &&
      (t.flow === "expense" || t.flow === "refund"),
  );
  const spent = spendable.reduce(
    (sum, t) => sum + (t.flow === "refund" ? -t.amountMinor : t.amountMinor),
    0,
  );
  const transfers = monthly.filter(
    (t) => t.flow === "transfer" && !t.excluded,
  ).length;
  const unconverted = monthly.filter(
    (t) =>
      t.currency !== "SGD" &&
      !t.excluded &&
      ["expense", "refund"].includes(t.flow),
  ).length;
  const budgets = data.budgets.filter((b) => b.month === month);
  const totalBudget = budgets.reduce((sum, b) => sum + b.amount_minor, 0);
  const reviewCount = data.events.filter((e) => e.outcome === "review").length;
  const verificationCount = new Set(
    data.evidence.map((e) => `${e.instrument_id}/${e.route}`),
  ).size;
  const visible = monthly.filter(
    (t) =>
      `${t.merchant} ${t.category} ${t.channel} ${t.note}`
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (filter === "All activity" ||
        (filter === "Spending"
          ? ["expense", "refund"].includes(t.flow)
          : filter === "Transfers"
            ? t.flow === "transfer"
            : t.possibleDuplicate || t.category === "Uncategorised")),
  );
  const list = (items: Transaction[]) =>
    items.length ? (
      <div className="transaction-list">
        {items.map((t, index) => (
          <React.Fragment key={t.id}>
            {page === "Transactions" &&
              (index === 0 ||
                dateLabel(items[index - 1].occurredAt) !==
                  dateLabel(t.occurredAt)) && (
                <div className="day-label">{dateLabel(t.occurredAt)}</div>
              )}
            <button
              className={`transaction ${t.excluded ? "muted-transaction" : ""}`}
              onClick={() => setEdit(t)}
            >
              <span className="merchant-icon">
                <Icon
                  name={
                    t.flow === "transfer"
                      ? "Transactions"
                      : categoryIcon(t.category)
                  }
                />
              </span>
              <span className="merchant">
                <strong>{t.merchant}</strong>
                <span>
                  {t.category} <i>·</i>{" "}
                  {t.channel === "apple_pay"
                    ? "Apple Pay"
                    : t.channel === "unknown"
                      ? "Bank alert"
                      : t.channel === "paynow"
                        ? "PayNow"
                        : t.channel === "paylah"
                          ? "PayLah"
                          : t.channel.toUpperCase()}
                  {t.excluded && " · Excluded"}
                </span>
              </span>
              <span className="transaction-date">
                {dateLabel(t.occurredAt)}
                <small>
                  {timeLabel(t.occurredAt)}
                  {t.timeBasis === "email" ? " · email time" : ""}
                </small>
              </span>
              <span
                className={`transaction-amount ${t.direction === "in" ? "positive" : ""}`}
              >
                <strong>
                  {t.direction === "in" ? "+" : "−"}
                  {money(t.amountMinor, t.currency)}
                </strong>
                <small>
                  {t.possibleDuplicate
                    ? "Possible duplicate"
                    : t.flow === "transfer"
                      ? "Transfer"
                      : t.flow === "refund"
                        ? "Refund"
                        : "Captured automatically"}
                </small>
              </span>
              <Icon name="arrow" size={15} />
            </button>
          </React.Fragment>
        ))}
      </div>
    ) : (
      <div className="empty">
        <span className="empty-icon">
          <Icon name="wallet" size={30} />
        </span>
        <h3>
          {search ? "No matching activity" : "Your next payment belongs here"}
        </h3>
        <p>
          {search
            ? "Try another merchant or category."
            : "Connect a Wallet automation or bank alert inbox. Your supported transactions will arrive automatically."}
        </p>
        {!search && (
          <button className="secondary" onClick={() => setPage("Connections")}>
            Set up a connection <Icon name="arrow" size={15} />
          </button>
        )}
      </div>
    );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            setPage("Overview");
          }}
        >
          <img src="/icon.svg" alt="" />
          pocket<span className="brand-dot">.</span>
        </a>
        <p className="nav-caption">Your everyday</p>
        <nav>
          {(
            ["Overview", "Transactions", "Connections", "Coverage"] as Page[]
          ).map((p) => (
            <button
              key={p}
              className={p === page ? "nav-item active" : "nav-item"}
              aria-current={p === page ? "page" : undefined}
              onClick={() => {
                setPage(p);
                setError("");
              }}
            >
              <Icon name={p} />
              {p}
              {p === "Connections" && reviewCount > 0 && <b>{reviewCount}</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="quiet-card">
            <span className="status-dot" />
            <strong>A little more automatic.</strong>
            <p>
              One-time setup.
              <br />
              No entry after each payment.
            </p>
            <button className="text-button" onClick={() => open("guide")}>
              How it works <Icon name="arrow" size={14} />
            </button>
          </div>
          <button className="profile" onClick={exit}>
            <span className="avatar">{data.user.label[0].toUpperCase()}</span>
            <span>
              <strong>{data.user.label}</strong>
              <small>
                {demo ? "Sample preview · exit" : "Private space · lock"}
              </small>
            </span>
            <Icon name="lock" size={16} />
          </button>
        </div>
      </aside>
      <div className="main-wrapper">
        <header className="topbar">
          <span className="breadcrumb">
            Your space <span>/</span> <strong>{page}</strong>
          </span>
          <div className="topbar-right">
            <span className="tag">{demo ? "Sample data" : "Limited MVP"}</span>
            <span className="sg-label">
              <span className="status-dot" /> Singapore · SGD
            </span>
            <button
              className="icon-button mobile-lock"
              onClick={exit}
              aria-label="Lock app"
            >
              <Icon name="lock" />
            </button>
          </div>
        </header>
        <main className="main-content">
          {demo && (
            <div className="demo-banner">
              <span>
                This is a preview with fictional transactions. Nothing here is
                connected to a bank.
              </span>
              <button onClick={exit}>
                Leave preview <Icon name="arrow" size={14} />
              </button>
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
              <button className="text-button" onClick={() => setError("")}>
                Dismiss
              </button>
            </div>
          )}
          {notice && (
            <div className="notice" role="status">
              {notice}
              <button
                className="icon-button"
                onClick={() => setNotice("")}
                aria-label="Dismiss"
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
          <div className="page-heading">
            <div>
              <span className="eyebrow">
                {page === "Overview"
                  ? "Your everyday spending"
                  : "Your money, in focus"}
              </span>
              <h1>
                {page === "Overview"
                  ? "Your overview"
                  : page === "Transactions"
                    ? "Transactions"
                    : page === "Connections"
                      ? "Connections"
                      : "Coverage"}
              </h1>
              <p>
                {page === "Overview"
                  ? `Here’s how your month is looking, ${data.user.label}.`
                  : page === "Transactions"
                    ? "Captured payments, with room to make them your own."
                    : page === "Connections"
                      ? "Let your Wallet and bank alerts do the everyday work."
                      : "A working intake is a start. Real tests build confidence."}
              </p>
            </div>
            {["Overview", "Transactions"].includes(page) && (
              <label className="month-picker">
                <input
                  type="month"
                  value={month}
                  onChange={(e) =>
                    setMonth(
                      e.target.value ||
                        singaporeMonth(new Date().toISOString()),
                    )
                  }
                  aria-label="Selected month"
                />
              </label>
            )}
          </div>

          {page === "Overview" && (
            <>
              <section className="stats-grid">
                <div className="stat-card featured">
                  <div className="stat-heading">
                    <span>Total spending</span>
                    <span className="round-icon">
                      <Icon name="wallet" />
                    </span>
                  </div>
                  <div className="big-number">{money(spent)}</div>
                  <p>
                    {spendable.filter((t) => t.flow === "expense").length}{" "}
                    purchases <span>·</span> SGD spending, after refunds
                  </p>
                  <div className="featured-footer">
                    <span className="status-dot" />{" "}
                    {demo ? "Sample activity" : "Supported sources only"}
                    <span>{verificationCount} route tests recorded</span>
                  </div>
                </div>
                <div className="stat-card">
                  <div className="stat-heading">
                    <span>Monthly budget</span>
                    <button
                      className="icon-button"
                      onClick={() => open("budget")}
                      aria-label="Edit budgets"
                    >
                      <Icon name="plus" size={18} />
                    </button>
                  </div>
                  <div className="stat-number">
                    {totalBudget ? money(totalBudget) : "Not set yet"}
                  </div>
                  <p>
                    {totalBudget
                      ? `${money(Math.max(0, totalBudget - spent))} left to spend`
                      : "A little intention goes a long way."}
                  </p>
                  <meter
                    value={Math.max(0, spent)}
                    min={0}
                    max={totalBudget || 1}
                  />
                  <button
                    className="text-button"
                    onClick={() => open("budget")}
                  >
                    {totalBudget ? "Manage budgets" : "Set a budget"}{" "}
                    <Icon name="arrow" size={14} />
                  </button>
                </div>
              </section>
              <div className="transfer-summary">
                <Icon name="Transactions" size={16} />
                <span>
                  {transfers} {transfers === 1 ? "transfer" : "transfers"} kept
                  separate from spending. Incoming transfers aren’t assumed
                  income.
                </span>
              </div>
              <div className="coverage-strip">
                <span className="coverage-emblem">
                  <Icon name="Coverage" size={19} />
                </span>
                <div>
                  <strong>Your tracker is a work in progress.</strong>
                  <span>
                    Recurring charges and non-Apple-Pay card refunds are
                    excluded.{" "}
                    {unconverted
                      ? `${unconverted} foreign-currency payment(s) aren’t included in SGD totals.`
                      : "Untested routes stay visible."}
                  </span>
                </div>
                <button
                  className="text-button"
                  onClick={() => setPage("Coverage")}
                >
                  View coverage <Icon name="arrow" size={15} />
                </button>
              </div>
              <div className="overview-grid">
                <section className="panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Recent activity</h2>
                      <p>Your latest little ins and outs.</p>
                    </div>
                    <button
                      className="text-button"
                      onClick={() => setPage("Transactions")}
                    >
                      View all <Icon name="arrow" size={15} />
                    </button>
                  </div>
                  {list(monthly.slice(0, 5))}
                </section>
                <section className="panel category-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Where it went</h2>
                      <p>SGD spending by category.</p>
                    </div>
                  </div>
                  {spent > 0 ? (
                    <>
                      <div className="category-total">
                        <span>This month</span>
                        <strong>{money(spent)}</strong>
                      </div>
                      <div className="category-list">
                        {CATEGORIES.map((category) => ({
                          category,
                          value: spendable
                            .filter((t) => t.category === category)
                            .reduce(
                              (s, t) =>
                                s +
                                (t.flow === "refund"
                                  ? -t.amountMinor
                                  : t.amountMinor),
                              0,
                            ),
                        }))
                          .filter((c) => c.value > 0)
                          .sort((a, b) => b.value - a.value)
                          .slice(0, 5)
                          .map(({ category, value }, i) => (
                            <div className="category-line" key={category}>
                              <div>
                                <span className={`category-dot dot-${i}`} />
                                <span>{category}</span>
                                <strong>{money(value)}</strong>
                              </div>
                              <meter
                                min="0"
                                max={Math.max(1, spent)}
                                value={value}
                              />
                            </div>
                          ))}
                      </div>
                    </>
                  ) : (
                    <div className="category-empty">
                      <span className="leaf">↗</span>
                      <h3>
                        Small moments.
                        <br />A bigger picture.
                      </h3>
                      <p>Your categories will fill up as payments come in.</p>
                    </div>
                  )}
                  <div className="panel-footnote">
                    Transfers and unconverted currencies are excluded.
                  </div>
                </section>
              </div>
            </>
          )}

          {page === "Transactions" && (
            <section className="panel">
              <div className="transaction-toolbar">
                <label className="search">
                  <Icon name="search" size={18} />
                  <input
                    placeholder="Search activity…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search transactions"
                  />
                </label>
                <select
                  aria-label="Filter transactions"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  {[
                    "All activity",
                    "Spending",
                    "Transfers",
                    "Needs attention",
                  ].map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
                <span>{visible.length} transactions</span>
              </div>
              {unconverted > 0 && (
                <p className="inline-note">
                  Foreign amounts keep their original currencies. No FX rate is
                  guessed.
                </p>
              )}
              {data.truncated && (
                <p className="inline-note">
                  Showing the latest 5,000 transactions; older activity is not
                  included in this view.
                </p>
              )}
              {list(visible)}
            </section>
          )}

          {page === "Connections" && (
            <>
              <div className="setup-grid">
                <section className="panel setup-card">
                  <span className="step">01</span>
                  <h2>Your cards & accounts</h2>
                  <p>
                    Use an alias. No bank login or full account number needed.
                  </p>
                  {data.instruments.map((a) => (
                    <div className="account-row" key={a.id}>
                      <span className="account-logo">
                        {a.provider.toUpperCase()}
                      </span>
                      <span>
                        <strong>{a.label}</strong>
                        <small>
                          {a.last4
                            ? `Ending ${a.last4}`
                            : "No last four digits added"}
                        </small>
                      </span>
                    </div>
                  ))}
                  <button className="secondary" onClick={() => open("account")}>
                    <Icon name="plus" size={16} /> Add account alias
                  </button>
                </section>
                <section className="panel setup-card">
                  <span className="step">02</span>
                  <h2>Automatic intake</h2>
                  <p>
                    A separate, revocable connection for each Shortcut or Gmail
                    script.
                  </p>
                  <div className="intake-options">
                    <div>
                      <Icon name="wallet" />
                      <span>
                        <strong>Apple Pay Shortcuts</strong>
                        <small>After a supported Wallet tap</small>
                      </span>
                    </div>
                    <div>
                      <Icon name="Transactions" />
                      <span>
                        <strong>Gmail bank alerts</strong>
                        <small>Checks automatically every minute</small>
                      </span>
                    </div>
                  </div>
                  <button className="primary" onClick={() => open("token")}>
                    <Icon name="plus" size={16} /> Create connection
                  </button>
                  <button className="text-button" onClick={() => open("guide")}>
                    Setup guide <Icon name="arrow" size={14} />
                  </button>
                </section>
              </div>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Your connections</h2>
                    <p>
                      Secrets are shown once. Revoke a connection to stop its
                      intake.
                    </p>
                  </div>
                </div>
                {data.tokens.length ? (
                  data.tokens.map((t) => (
                    <div className="connection-row" key={t.id}>
                      <span className="merchant-icon">
                        <Icon
                          name={
                            t.source === "apple_pay" ? "wallet" : "Transactions"
                          }
                        />
                      </span>
                      <div>
                        <strong>{t.label}</strong>
                        <small>
                          {t.revoked_at
                            ? "Revoked"
                            : t.last_seen_at
                              ? `Last event ${dateLabel(t.last_seen_at)} at ${timeLabel(t.last_seen_at)}`
                              : "Waiting for first event"}
                        </small>
                        <small>{t.last_message}</small>
                      </div>
                      <span
                        className={`pill ${t.revoked_at ? "" : "confirmed"}`}
                      >
                        {t.revoked_at ? "Revoked" : "Active"}
                      </span>
                      {!t.revoked_at && (
                        <button
                          className="text-button danger"
                          onClick={() => mutate(`/tokens/${t.id}`, "DELETE")}
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="small-empty">
                    No connections yet. Start with your everyday card.
                  </div>
                )}
              </section>
              <section className="panel health-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Intake activity</h2>
                    <p>
                      {reviewCount
                        ? `${reviewCount} events need parser attention. No amounts were guessed.`
                        : "Delivery and parser results appear here."}
                    </p>
                  </div>
                </div>
                {data.events.length ? (
                  data.events.slice(0, 20).map((e) => (
                    <div className="event-row" key={e.id}>
                      <span
                        className={`pill ${e.outcome === "parsed" ? "confirmed" : e.outcome === "review" ? "amber" : ""}`}
                      >
                        {e.outcome === "review" ? "Needs review" : e.outcome}
                      </span>
                      <div>
                        <strong>
                          {e.source === "apple_pay"
                            ? "Apple Pay"
                            : "Bank email"}
                        </strong>
                        <small>{e.message}</small>
                        <code>{e.id}</code>
                      </div>
                      <small>{timeLabel(e.received_at)}</small>
                    </div>
                  ))
                ) : (
                  <div className="small-empty">
                    Nothing received yet. This will update after your first
                    supported payment.
                  </div>
                )}
              </section>
            </>
          )}

          {page === "Coverage" && (
            <>
              <div className="coverage-intro">
                <Icon name="Coverage" size={25} />
                <div>
                  <h2>Available to use. Honest about its limits.</h2>
                  <p>
                    You can use the tracker while testing individual routes.
                    Receiving an event doesn’t automatically verify a route.
                  </p>
                </div>
                <button className="secondary" onClick={() => open("verify")}>
                  Record a real test
                </button>
              </div>
              <section className="panel coverage-table">
                <div className="coverage-table-head">
                  <span>Payment route</span>
                  <span>Status</span>
                  <span>What to know</span>
                </div>
                {COVERAGE_ROUTES.map((route) => {
                  const evidence = data.evidence.filter(
                    (e) => e.route === route.id,
                  );
                  return (
                    <div className="coverage-row" key={route.id}>
                      <div>
                        <strong>{route.name}</strong>
                        <small>
                          {route.id === "apple_pay_refund"
                            ? "Wallet or explicit bank alert"
                            : route.source === "apple_pay"
                              ? "Wallet automation"
                              : "Bank email alerts"}
                        </small>
                      </div>
                      <span
                        className={`pill ${"excluded" in route ? "" : evidence.length ? "confirmed" : "amber"}`}
                      >
                        {"excluded" in route
                          ? "Excluded"
                          : evidence.length
                            ? "Test recorded"
                            : "Unverified"}
                      </span>
                      <div>
                        <p>{route.note}</p>
                        {evidence.map((e) => (
                          <div className="evidence" key={e.id}>
                            <span>
                              <b>
                                Verified for{" "}
                                {
                                  data.instruments.find(
                                    (a) => a.id === e.instrument_id,
                                  )?.label
                                }
                              </b>
                              <small>
                                {dateLabel(e.tested_at)} ·{" "}
                                {e.kind === "ios26_device"
                                  ? "iOS 26 phone test"
                                  : "Real redacted email"}{" "}
                                · {e.reference}
                              </small>
                            </span>
                            <button
                              className="text-button"
                              onClick={() =>
                                mutate(`/coverage/${e.id}`, "DELETE")
                              }
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </section>
              <p className="coverage-footnote">
                <Icon name="info" size={16} /> Verification applies to the
                tested source, account and example. It is not a guarantee of
                complete future capture or two-minute delivery.
              </p>
            </>
          )}
          <footer className="app-footer">
            <span>
              <Icon name="lock" size={13} /> Your space. Your spending.
            </span>
            <span>
              Singapore time ·{" "}
              {demo
                ? "Fictional preview data"
                : "No claim of complete coverage"}
            </span>
          </footer>
        </main>
      </div>

      {edit && (
        <Modal title="A closer look" close={() => setEdit(null)}>
          <p className="modal-intro">
            Make corrections without changing the original source evidence.
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                const currency = String(form.get("currency")).toUpperCase();
                const edits = {
                  merchant: form.get("merchant"),
                  amountMinor: toMinor(String(form.get("amount")), currency),
                  currency,
                  category: form.get("category"),
                  flow: form.get("flow"),
                  note: form.get("note"),
                  excluded: form.get("excluded") === "on",
                  rememberCategory: form.get("remember") === "on",
                };
                if (await mutate(`/transactions/${edit.id}`, "PATCH", edits))
                  setEdit(null);
              } catch (err) {
                setError((err as Error).message);
              }
            }}
          >
            <label>
              Merchant or counterparty
              <input
                name="merchant"
                defaultValue={edit.merchant}
                required
                maxLength={120}
              />
            </label>
            <div className="form-pair">
              <label>
                Amount
                <input
                  name="amount"
                  defaultValue={(
                    edit.amountMinor /
                    10 ** currencyDigits(edit.currency)
                  ).toFixed(currencyDigits(edit.currency))}
                  inputMode="decimal"
                  required
                />
              </label>
              <label>
                Currency
                <input
                  name="currency"
                  defaultValue={edit.currency}
                  maxLength={3}
                  required
                />
              </label>
            </div>
            <div className="form-pair">
              <label>
                Category
                <select name="category" defaultValue={edit.category}>
                  {CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                Transaction type
                <select name="flow" defaultValue={edit.flow}>
                  {["expense", "income", "transfer", "refund"].map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Note
              <textarea name="note" defaultValue={edit.note} maxLength={500} />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                name="excluded"
                defaultChecked={edit.excluded}
              />{" "}
              Exclude from totals
            </label>
            <label className="checkbox">
              <input type="checkbox" name="remember" /> Remember this merchant’s
              category
            </label>
            <div className="source-note">
              {edit.source === "apple_pay"
                ? "Apple Pay automation"
                : "Bank email"}{" "}
              · {dateLabel(edit.occurredAt)}, {timeLabel(edit.occurredAt)}
              <br />
              {edit.timeBasis === "email"
                ? "Timestamp is email time; payment time was unavailable."
                : "Timestamp supplied by the source."}
              {edit.timeBasis === "payment" && (
                <p>
                  {Date.parse(edit.receivedAt) >= Date.parse(edit.occurredAt)
                    ? `Ingested ${Math.round((Date.parse(edit.receivedAt) - Date.parse(edit.occurredAt)) / 1000)} seconds after the supplied payment time.`
                    : "Source time is later than receipt; check the device clock."}
                </p>
              )}
              {edit.possibleDuplicate && (
                <p>Possible duplicate. It has not been silently merged.</p>
              )}
            </div>
            <button className="primary wide">Save changes</button>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </form>
        </Modal>
      )}

      {dialog && (
        <Modal
          title={
            dialog === "account"
              ? "Give your account a name"
              : dialog === "token"
                ? "Connect an automatic source"
                : dialog === "budget"
                  ? "A budget with breathing room"
                  : dialog === "verify"
                    ? "Record a real route test"
                    : "A little setup. Less everyday work."
          }
          close={() => setDialog(null)}
        >
          {dialog === "account" && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                if (
                  await mutate("/instruments", "POST", {
                    label: f.get("label"),
                    provider: f.get("provider"),
                    last4: f.get("last4"),
                  })
                )
                  setDialog(null);
              }}
            >
              <p className="modal-intro">
                Add each card or bank account you’ll connect. Use aliases, never
                full account numbers.
              </p>
              <label>
                Account alias
                <input
                  name="label"
                  placeholder="e.g. DBS daily card"
                  required
                  maxLength={80}
                />
              </label>
              <div className="form-pair">
                <label>
                  Bank
                  <select name="provider">
                    <option value="dbs">DBS</option>
                    <option value="posb">POSB</option>
                  </select>
                </label>
                <label>
                  Last four digits (optional)
                  <input
                    name="last4"
                    inputMode="numeric"
                    pattern="[0-9]{4}"
                    maxLength={4}
                    placeholder="1234"
                  />
                </label>
              </div>
              <button className="primary wide">Save account alias</button>
            </form>
          )}
          {dialog === "token" && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                try {
                  const result = await api<{
                    secret: string;
                    endpoint: string;
                  }>("/tokens", "POST", {
                    label: f.get("label"),
                    source: f.get("source"),
                    instrumentId: f.get("instrumentId") || null,
                  });
                  setSecret({ ...result, source: String(f.get("source")) });
                  setDialog(null);
                  await load();
                } catch (err) {
                  setError((err as Error).message);
                }
              }}
            >
              <p className="modal-intro">
                Wallet connections need a card alias. An unbound Gmail
                connection can match alerts by the last four digits you
                configured.
              </p>
              <label>
                Connection name
                <input
                  name="label"
                  placeholder="e.g. My iPhone Wallet"
                  required
                  maxLength={80}
                />
              </label>
              <label>
                Source
                <select name="source">
                  <option value="apple_pay">Apple Pay Shortcuts</option>
                  <option value="bank_email">Gmail bank alerts</option>
                </select>
              </label>
              <label>
                Card or account
                <select name="instrumentId">
                  <option value="">Match from bank alert (Gmail only)</option>
                  {data.instruments.map((a) => (
                    <option value={a.id} key={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
              <button className="primary wide">
                Create private intake token
              </button>
              <small>
                You can revoke it at any time. It cannot read or edit your
                transactions.
              </small>
            </form>
          )}
          {dialog === "budget" && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                try {
                  const amount = String(f.get("amount"));
                  if (
                    await mutate("/budgets", "PUT", {
                      month,
                      category: f.get("category"),
                      amountMinor: /^0(?:\.0{1,2})?$/.test(amount)
                        ? 0
                        : toMinor(amount, "SGD"),
                    })
                  )
                    setDialog(null);
                } catch (err) {
                  setError((err as Error).message);
                }
              }}
            >
              <p className="modal-intro">
                Set a monthly SGD budget by category. Transfers stay outside
                spending totals.
              </p>
              <label>
                Month
                <input
                  type="month"
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                  required
                />
              </label>
              <label>
                Category
                <select name="category">
                  {CATEGORIES.filter((c) => c !== "Income").map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                Budget in SGD
                <input
                  name="amount"
                  inputMode="decimal"
                  placeholder="400.00"
                  required
                />
              </label>
              <small>Save 0 to clear a category’s budget for this month.</small>
              {budgets.length > 0 && (
                <div className="budget-list">
                  {budgets.map((b) => (
                    <div key={b.category}>
                      <span>{b.category}</span>
                      <strong>{money(b.amount_minor)}</strong>
                    </div>
                  ))}
                </div>
              )}
              <button className="primary wide">Save category budget</button>
            </form>
          )}
          {dialog === "verify" && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const eventId = String(f.get("eventId"));
                const event = data.events.find((e) => e.id === eventId);
                if (
                  await mutate("/coverage", "POST", {
                    eventId,
                    kind:
                      event?.source === "apple_pay"
                        ? "ios26_device"
                        : "redacted_real_email",
                    iosMajor: 26,
                    reference: f.get("reference"),
                    notes: f.get("notes"),
                    testedAt: new Date(String(f.get("testedAt"))).toISOString(),
                    confirmRealTest: f.get("confirm") === "on",
                  })
                )
                  setDialog(null);
              }}
            >
              <p className="modal-intro">
                Use an event actually tested on your iOS 26 phone, or against a
                real redacted email. Synthetic examples don’t verify a route.
              </p>
              <label>
                Successfully parsed event
                <select name="eventId" required>
                  <option value="">Choose your actual test event</option>
                  {data.events
                    .filter((e) => e.outcome === "parsed")
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.route} · {dateLabel(e.received_at)}{" "}
                        {timeLabel(e.received_at)} · {e.id.slice(0, 8)}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Test date and time (your device timezone)
                <input name="testedAt" type="datetime-local" required />
              </label>
              <label>
                Private evidence reference
                <input
                  name="reference"
                  placeholder="e.g. private/tests/my-iphone-wallet-01"
                  minLength={8}
                  maxLength={200}
                  required
                />
              </label>
              <label>
                What did you test?
                <textarea
                  name="notes"
                  maxLength={1000}
                  placeholder="Phone version, locked/unlocked, fields and observed latency"
                />
              </label>
              <label className="checkbox">
                <input name="confirm" type="checkbox" required /> I tested a
                real payment on iOS 26 or a real redacted bank email. This is
                not synthetic data.
              </label>
              <button className="primary wide">
                Record verified route evidence
              </button>
            </form>
          )}
          {dialog === "guide" && (
            <div className="guide">
              <span className="pill amber">One-time setup · iOS 26</span>
              <h3>1. Add a private connection</h3>
              <p>
                Add your account alias, then create a Wallet token for each
                card, or a Gmail token for your bank alerts. Keep tokens
                private.
              </p>
              <h3>2. Apple Pay Wallet automation</h3>
              <p>
                In Shortcuts → Automation, choose Wallet (Transaction on some
                releases), select your card, and choose Run Immediately. Map
                merchant, amount and currency from the actual trigger. Generate
                a UUID once and format the payment time as ISO 8601.
              </p>
              <p>
                Send a JSON POST to your intake endpoint with the token in the
                Authorization header. Save the event before sending if you want
                an automatic retry queue.
              </p>
              <a
                className="download-link"
                href="/integrations/apple-pay.md"
                download
              >
                Download the full Wallet setup guide{" "}
                <Icon name="arrow" size={15} />
              </a>
              <h3>3. Gmail bank alert adapter</h3>
              <p>
                Install the supplied Apps Script in each person’s Gmail account.
                Configure a dedicated bank-alert label, exact bank senders and
                your private intake token. Enable a one-minute trigger once.
              </p>
              <a
                className="download-link"
                href="/integrations/Gmail.gs"
                download
              >
                Download Gmail Apps Script <Icon name="arrow" size={15} />
              </a>
              <p>
                Unknown alert layouts are flagged for parser review. No
                automatic route is marked verified until you record a real test
                in Coverage. Email delivery can take longer than two minutes.
              </p>
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </Modal>
      )}
      {secret && (
        <Modal title="Your connection is ready" close={() => setSecret(null)}>
          <p className="modal-intro">
            Copy this token into your Shortcut or Apps Script now. It will not
            be shown again.
          </p>
          <label>
            Intake endpoint
            <input readOnly value={secret.endpoint} />
          </label>
          <label>
            Private intake token
            <textarea readOnly value={secret.secret} rows={3} />
          </label>
          <button
            className="primary wide"
            onClick={() =>
              navigator.clipboard
                .writeText(secret.secret)
                .then(() =>
                  setNotice(
                    "Token copied. Store it only in your own automation.",
                  ),
                )
                .catch(() => setNotice("Select and copy the token above."))
            }
          >
            Copy token
          </button>
          <p className="source-note">
            Use <code>Authorization: Bearer YOUR_TOKEN</code>.<br />
            This token can submit{" "}
            {secret.source === "apple_pay" ? "Wallet" : "bank-email"} events to
            your account. It cannot read your spending.
          </p>
          <button
            className="secondary wide"
            onClick={() => {
              setSecret(null);
              setDialog("guide");
            }}
          >
            I’ve saved it · open setup guide
          </button>
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
