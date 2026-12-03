export const CATEGORIES = [
  "Food & drinks",
  "Groceries",
  "Transport",
  "Shopping",
  "Entertainment",
  "Health",
  "Travel",
  "Bills",
  "Income",
  "Uncategorised",
] as const;
export type Category = (typeof CATEGORIES)[number];
export type Source = "apple_pay" | "bank_email";
export type Flow = "expense" | "income" | "transfer" | "refund";
export interface Transaction {
  id: string;
  ownerId: string;
  source: Source;
  provider: string;
  instrumentId: string | null;
  merchant: string;
  amountMinor: number;
  currency: string;
  direction: "in" | "out";
  flow: Flow;
  route: string;
  channel: string;
  category: Category;
  note: string;
  occurredAt: string;
  timeBasis: "payment" | "email";
  receivedAt: string;
  reference: string | null;
  excluded: boolean;
  possibleDuplicate: boolean;
  timePrecision?: "minute" | "second";
  sources?: Source[];
  duplicateCandidates?: string[];
  combinedWith?: string;
  separatedWith?: string[];
  duplicateDecision?: "combined" | "separate";
}
export interface Instrument {
  id: string;
  label: string;
  provider: string;
  last4: string | null;
}
export interface IntakeToken {
  id: string;
  label: string;
  source: Source;
  instrument_id: string | null;
  created_at: string;
  revoked_at: string | null;
  last_seen_at: string | null;
  last_message: string | null;
}
export interface CoverageEvidence {
  id: string;
  instrument_id: string;
  route: string;
  source: Source;
  kind: "ios26_device" | "redacted_real_email";
  reference: string;
  tested_at: string;
  notes: string;
}
export interface HealthEvent {
  id: string;
  source: Source;
  outcome: string;
  message: string;
  received_at: string;
  route: string | null;
  transaction_id: string | null;
}
export const COVERAGE_ROUTES = [
  {
    id: "apple_pay_tap",
    name: "Apple Pay taps",
    source: "apple_pay",
    note: "Intake ready. Test your iOS 26 Wallet automation, including when locked.",
  },
  {
    id: "apple_pay_refund",
    name: "Apple Pay refunds",
    source: "apple_pay",
    note: "Accepts an explicit Wallet refund event or a clearly labelled Apple Pay refund alert. Real availability is unproven.",
  },
  {
    id: "physical_card",
    name: "Card payments / NETS",
    source: "bank_email",
    note: "NETS is identified when explicit. A generic card alert does not establish physical-card versus Apple Pay use.",
  },
  {
    id: "online_card",
    name: "Online card purchases",
    source: "bank_email",
    note: "Candidate parser; depends on alert wording and threshold.",
  },
  {
    id: "paynow_out",
    name: "PayNow sent",
    source: "bank_email",
    note: "Capture only when an outgoing alert is available.",
  },
  {
    id: "paynow_in",
    name: "PayNow received",
    source: "bank_email",
    note: "Capture only when an incoming alert is available.",
  },
  {
    id: "paylah_out",
    name: "PayLah sent",
    source: "bank_email",
    note: "Enable outgoing emails with a S$0 threshold.",
  },
  {
    id: "paylah_in",
    name: "PayLah received",
    source: "bank_email",
    note: "Incoming email availability remains unproven.",
  },
  {
    id: "transfer_out",
    name: "Transfers sent",
    source: "bank_email",
    note: "Own-account movement is excluded from spending.",
  },
  {
    id: "transfer_in",
    name: "Transfers received",
    source: "bank_email",
    note: "Incoming funds default to transfers, not salary.",
  },
  {
    id: "reversal",
    name: "Bank reversals",
    source: "bank_email",
    note: "Needs a real alert example to link safely; flagged for review.",
  },
  {
    id: "giro",
    name: "GIRO / recurring charges",
    source: "bank_email",
    note: "Excluded from this version.",
    excluded: true,
  },
  {
    id: "refund",
    name: "Non-Apple-Pay card refunds",
    source: "bank_email",
    note: "Excluded from this version.",
    excluded: true,
  },
] as const;
