import type { Transaction } from "./model";
import { toMinor } from "./money";

export type Parsed = Omit<
  Transaction,
  "id" | "ownerId" | "instrumentId" | "receivedAt" | "possibleDuplicate"
> & { last4: string | null };
export type ParseResult =
  | { outcome: "parsed"; transaction: Parsed; message: string }
  | { outcome: "review" | "excluded"; route?: string; message: string };
export interface EmailInput {
  subject: string;
  body: string;
  provider: "dbs" | "posb" | "ocbc";
  receivedAt: string;
}
const timestampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export function validTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !timestampPattern.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return false;
  // Date.parse normalises some impossible dates (e.g. 30 February).
  return (
    new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) ===
    value.slice(0, 10)
  );
}
function text(input: string): string {
  return input
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (match, hex, decimal) => {
      const point = Number.parseInt(hex ?? decimal, hex ? 16 : 10);
      return point > 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : match;
    })
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<(?:br|\/p|\/div|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\r/g, "")
    .replace(/^[ \t]*(?:>[ \t]*)+/gm, "")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\\[ \t]*(?=\n|$)/g, "")
    .replace(/^[ \t]*\|[ \t]*(.*?)[ \t]*\|[ \t]*$/gm, "$1")
    .replace(/^([ \t]*)\*{1,2}[ \t]*([^*\n]+:)[ \t]*\*{1,2}/gm, "$1$2")
    .trim();
}

const netsScanPayPattern =
  /\byour NETS Scan\s*&\s*Pay transaction on (\d{1,2}) ([A-Za-z]{3})(?: (\d{4}))? (\d{2}):(\d{2}) SGT was successful\./i;

function emailPaymentTime(main: string): string | undefined {
  const iso = main.match(
    /(?:transaction (?:date|time)|payment time|date\/time)\s*:\s*(\S+)/i,
  )?.[1];
  if (iso) {
    if (!validTimestamp(iso)) throw new Error("Unknown payment timestamp.");
    return iso;
  }
  const labelled = main.match(/(?:^|\n)\s*Date & Time\s*:\s*([^\n]+)/i);
  const inline = main.match(
    /\bon (\d{1,2} [A-Za-z]{3} \d{4} \d{2}:\d{2} [A-Za-z]+)\b/i,
  );
  const netsDate = main.replace(/\s+/g, " ").match(netsScanPayPattern);
  const netsTime = netsDate
    ? `${netsDate[1]} ${netsDate[2]} ${netsDate[3] ? netsDate[3] + " " : ""}${netsDate[4]}:${netsDate[5]} SGT`
    : undefined;
  if (!labelled && !inline && !netsTime) return undefined;
  const parts = (labelled?.[1] ?? inline?.[1] ?? netsTime!)
    .trim()
    .match(
      /^(\d{1,2}) ([A-Za-z]{3})(?: (\d{4}))? (\d{2}):(\d{2}) (?:\(SGT\)|SGT)\.?$/i,
    );
  if (!parts) throw new Error("Unknown Singapore timestamp.");
  const [, day, month, explicitYear, hour, minute] = parts;
  const requestDate = main.match(
    /card transaction request dated (\d{2})\/(\d{2})\/(\d{2})\b/i,
  );
  const paynowDate = main.match(
    /\bwe refer to your PAYNOW dated (\d{1,2}) ([A-Za-z]{3})(?: (\d{4}))?\./i,
  );
  // This layout omits the year from Date & Time, but states it in the request date.
  // Never infer it from email receipt (which may be delayed across New Year).
  const year =
    explicitYear ??
    (requestDate ? `20${requestDate[3]}` : (paynowDate?.[3] ?? netsDate?.[3]));
  const monthIndex =
    [
      "jan",
      "feb",
      "mar",
      "apr",
      "may",
      "jun",
      "jul",
      "aug",
      "sep",
      "oct",
      "nov",
      "dec",
    ].indexOf(month.toLowerCase()) + 1;
  if (
    (!year && !paynowDate && !netsDate) ||
    !monthIndex ||
    Number(hour) > 23 ||
    Number(minute) > 59
  )
    throw new Error("Invalid Singapore timestamp.");
  if (
    requestDate &&
    (Number(requestDate[1]) !== Number(day) ||
      Number(requestDate[2]) !== monthIndex ||
      `20${requestDate[3]}` !== year)
  )
    throw new Error("Conflicting transaction dates.");
  if (
    paynowDate &&
    (Number(paynowDate[1]) !== Number(day) ||
      paynowDate[2].toLowerCase() !== month.toLowerCase() ||
      (paynowDate[3] && paynowDate[3] !== year))
  )
    throw new Error("Conflicting transaction dates.");
  if (
    netsDate &&
    (Number(netsDate[1]) !== Number(day) ||
      netsDate[2].toLowerCase() !== month.toLowerCase() ||
      (netsDate[3] && netsDate[3] !== year) ||
      netsDate[4] !== hour ||
      netsDate[5] !== minute)
  )
    throw new Error("Conflicting NETS transaction times.");
  // Yearless PayNow/NETS confirmations retain email time. A leap year only checks
  // the partial calendar date here; it is never emitted as the payment year.
  const stamp = `${year ?? "2000"}-${String(monthIndex).padStart(2, "0")}-${day.padStart(2, "0")}T${hour}:${minute}:00+08:00`;
  if (!validTimestamp(stamp)) throw new Error("Invalid Singapore timestamp.");
  return year ? stamp : undefined;
}
export function redactEvidence(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\b(?:\d[ -]?){11,18}\d\b/g, "[redacted-number]")
    .replace(/\b\d{6,19}\b/g, "[redacted-number]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/https?:\/\/[^\s"<>]+/g, "[redacted-link]");
}
export function isSecurityEmail(subject: string, body: string): boolean {
  const words =
    /\b(?:one[- ]time password|OTP|verification code|security code|login code)\b/i;
  return (
    words.test(subject) ||
    /(?:^|\n)\s*(?:your\s+)?(?:one[- ]time password|OTP|verification code|security code|login code)\s*(?:is\b|:|=)/i.test(
      body,
    ) ||
    /\b(?:OTP|one[- ]time password|verification code|login code)\b.{0,20}\b\d{4,8}\b/i.test(
      body,
    )
  );
}

/** OCBC body fields only: forwarded envelope From/To lines are not payment fields. */
function parseOcbc(input: EmailInput, body: string): ParseResult {
  const review: ParseResult = {
    outcome: "review",
    message: "OCBC payment fields are incomplete, ambiguous or invalid.",
  };
  const main = body
    .slice(body.search(/The following (?:PayNow transfer|NETS QR payment)/i))
    .split(/If you have any questions/i)[0]
    .replace(/\s*\|\s*(?=:)/g, " ");
  const paynow = main.match(
    /The following PayNow transfer has been made to ([^\n]+?) using (?:his\/her Mobile|their Unique Entity Number \(UEN\))/i,
  );
  const nets = /The following NETS QR payment has been made:/i.test(main);
  if (!paynow && !nets) return review;
  const field = (label: string) => {
    const matches = [
      ...main.matchAll(
        new RegExp(
          "(?:^|\\n)[ \\t]*" + label + "[ \\t]*:[ \\t]*([^\\n]+)",
          "gi",
        ),
      ),
    ];
    return matches.length === 1 ? matches[0][1].trim() : undefined;
  };
  const merchant = paynow?.[1].trim() ?? field("To");
  const date = field("Date")?.match(/^(\d{2}) ([A-Za-z]{3}) (\d{4})$/);
  const time = field("Time")?.match(/^(\d{2}):(\d{2})\s*(AM|PM)? SGT$/i);
  const account = field("From your account")?.match(
    /^OCBC .+ \(-?(\d{4,})\)$/i,
  );
  const amount = field("Amount")?.match(/^([A-Z]{3}) ([\d,]+(?:\.\d+)?)$/);
  const reference = field("Reference number");
  if (
    !merchant ||
    merchant.length > 120 ||
    !date ||
    !time ||
    !account ||
    !amount ||
    !reference ||
    !/^[A-Z0-9-]{4,80}$/i.test(reference)
  )
    return review;
  const month =
    [
      "jan",
      "feb",
      "mar",
      "apr",
      "may",
      "jun",
      "jul",
      "aug",
      "sep",
      "oct",
      "nov",
      "dec",
    ].indexOf(date[2].toLowerCase()) + 1;
  let hour = Number(time[1]);
  const period = time[3]?.toUpperCase();
  // OCBC emits both 01:22pm and 13:44 PM. Respect 24-hour values,
  // but reject a contradictory suffix such as 18:53 AM or 00:22 PM.
  if (
    hour > 23 ||
    Number(time[2]) > 59 ||
    (period === "AM" && hour > 12) ||
    (period === "PM" && hour === 0)
  )
    return review;
  if (period && hour <= 12) hour = (hour % 12) + (period === "PM" ? 12 : 0);
  const stamp = `${date[3]}-${String(month).padStart(2, "0")}-${date[1]}T${String(hour).padStart(2, "0")}:${time[2]}:00+08:00`;
  if (!validTimestamp(stamp)) return review;
  // A second amount anywhere in the payment body must not be silently ignored.
  const amounts = main.match(/\b[A-Z]{3}\s+[\d,]+(?:\.\d+)?\b/g) ?? [];
  if (amounts.length !== 1) return review;
  try {
    return {
      outcome: "parsed",
      message:
        "OCBC payment layout matched; delivery verification is still required.",
      transaction: {
        source: "bank_email",
        provider: input.provider,
        merchant,
        amountMinor: toMinor(amount[2], amount[1]),
        currency: amount[1],
        direction: "out",
        flow: "expense",
        route: paynow ? "paynow_out" : "physical_card",
        channel: paynow ? "paynow" : "nets",
        category: "Uncategorised",
        note: "",
        occurredAt: new Date(stamp).toISOString(),
        timeBasis: "payment",
        timePrecision: "minute",
        reference,
        excluded: false,
        last4: account[1].slice(-4),
      },
    };
  } catch {
    return review;
  }
}

/** Conservative candidate grammar. Synthetic tests do not verify a bank format. */
export function parseEmail(input: EmailInput): ParseResult {
  const body = text(input.body);
  const all = `${input.subject}\n${body}`;
  if (isSecurityEmail(input.subject, body))
    return {
      outcome: "excluded",
      message: "Security email ignored; content is not retained.",
    };
  const eventText = body.split(
    /if you|if this|please contact|for your security|security tip|important:/i,
  )[0];
  if (
    /\b(?:recurring|subscription|GIRO|standing instruction)\b/i.test(
      input.subject,
    ) ||
    /\b(?:recurring (?:card )?(?:charge|payment|transaction)|GIRO (?:deduction|payment)|standing instruction)\b/i.test(
      eventText,
    )
  )
    return {
      outcome: "excluded",
      route: "giro",
      message: "Recurring charges and GIRO are outside this MVP.",
    };
  const refundAlert =
    /\b(?:refund(?:ed)?|chargeback)\b/i.test(input.subject) ||
    /\b(?:a refund of|has been refunded|you (?:have been|were) refunded)\b/i.test(
      eventText,
    );
  const applePayRefund =
    refundAlert && /\bApple Pay\b/i.test(input.subject + "\n" + eventText);
  if (refundAlert && !applePayRefund)
    return {
      outcome: "excluded",
      route: "refund",
      message: "Non-Apple-Pay card refund emails are outside this MVP.",
    };
  if (
    /\b(?:reversal|reversed)\b/i.test(
      input.subject + "\n" + body.split(/if you|if this|please contact/i)[0],
    )
  )
    return {
      outcome: "review",
      route: "reversal",
      message:
        "Reversal linking needs a real alert example; no second expense was created.",
    };
  if (
    /\b(?:declined|unsuccessful|failed|pending approval|scheduled|will be (?:sent|transferred))\b/i.test(
      all,
    )
  )
    return {
      outcome: "review",
      message: "This is not an unambiguous completed payment alert.",
    };
  if (
    input.provider === "ocbc" &&
    /The following (?:PayNow transfer|NETS QR payment)/i.test(body)
  )
    return parseOcbc(input, body);
  const main = body.split(
    /if you (?:did not|have not)|if this (?:was|is) not|please do not reply|available balance|remaining balance/i,
  )[0];
  const amounts = [
    ...main.matchAll(
      /\b(SGD|USD|EUR|GBP|MYR|JPY|THB|AUD|HKD|TWD|KRW|CHF|CNY|IDR|INR|CAD|NZD|BHD|KWD)\s*([\d,]+(?:\.\d+)?)\b|\b(S\$)\s*([\d,]+(?:\.\d+)?)/g,
    ),
  ].map((m) => ({ currency: m[1] || "SGD", amount: m[2] || m[4] }));
  const unique = [
    ...new Map(
      amounts.map((v) => [`${v.currency}/${v.amount.replaceAll(",", "")}`, v]),
    ).values(),
  ];
  if (unique.length !== 1)
    return {
      outcome: "review",
      message: unique.length
        ? "Multiple amounts or currencies; parser will not guess."
        : "No single explicit amount and currency found.",
    };
  const incoming =
    /(?:you (?:have )?(?:received|were credited)|(?:amount|funds|payment|transfer).{0,35}(?:received|credited)|(?:received|credited)\s+(?:SGD|USD|S\$)|credited to your)/i.test(
      main + "\n" + input.subject,
    );
  const summary = main.replace(/\s+/g, " ");
  const completed =
    /\bwe are pleased to confirm that the transaction was completed\b/i.test(
      summary,
    );
  const completedCard =
    completed &&
    /\bcard transaction request dated \d{2}\/\d{2}\/\d{2}\b/i.test(main) &&
    /(?:^|\n)\s*From:\s*(?:DBS\s*\/\s*POSB|DBS|POSB)\s+card ending(?: in)?\s*\d{4}\s*(?:\n|$)/i.test(
      main,
    );
  const completedPayNow =
    completed &&
    /\bwe refer to your PAYNOW dated \d{1,2} [A-Za-z]{3}(?: \d{4})?\./i.test(
      summary,
    ) &&
    /(?:^|\n)\s*From:[^\n]*\bending\s+\d{4}\s*(?:\n|$)/i.test(main);
  const completedNets =
    netsScanPayPattern.test(summary) &&
    /(?:^|\n)\s*From:\s*(?:DBS\s*\/\s*POSB|DBS|POSB)\s+Account ending(?: in)?\s*\d{4}\s*(?:\n|$)/i.test(
      main,
    ) &&
    /(?:^|\n)\s*To:[ \t]*\S/i.test(main);
  const outgoing =
    completedCard ||
    completedPayNow ||
    completedNets ||
    /(?:you (?:have )?(?:sent|paid|transferred)|(?:amount|funds|payment|transfer).{0,35}(?:sent|debited)|debited from your|(?:purchase|transaction) (?:of|for)|card.{0,30}(?:used|charged)|payment (?:of|to))/i.test(
      main + "\n" + input.subject,
    );
  if (incoming === outgoing)
    return {
      outcome: "review",
      message: "Payment direction is missing or ambiguous.",
    };
  const direction = incoming ? "in" : "out";
  const suffix = incoming ? "in" : "out";
  let route: string;
  let flow: Parsed["flow"];
  if (applePayRefund && incoming) {
    route = "apple_pay_refund";
    flow = "refund";
  } else if (applePayRefund) {
    return {
      outcome: "review",
      route: "apple_pay_refund",
      message:
        "Apple Pay refund direction is not an unambiguous incoming credit.",
    };
  } else if (/paynow/i.test(all)) {
    route = `paynow_${suffix}`;
    flow = incoming ? "transfer" : "expense";
  } else if (/paylah/i.test(all)) {
    route = `paylah_${suffix}`;
    flow = incoming ? "transfer" : "expense";
  } else if (
    /\b(?:transfer|FAST|credited|debited)\b/i.test(main + input.subject)
  ) {
    route = `transfer_${suffix}`;
    flow = "transfer";
  } else if (outgoing && /\b(?:card|purchase|NETS|merchant)\b/i.test(all)) {
    route = /online|e-commerce/i.test(all) ? "online_card" : "physical_card";
    flow = "expense";
  } else
    return {
      outcome: "review",
      message: "Unsupported alert type; a redacted real example is needed.",
    };
  const merchantMatch =
    main.match(
      /(?:^|\n)\s*(?:merchant|recipient|sender|payee|counterparty)\s*:\s*([^\n]+)/i,
    ) ??
    main.match(
      incoming
        ? /(?:^|\n)\s*from\s*:\s*([^\n]+)/i
        : /(?:^|\n)\s*to\s*:\s*([^\n]+)/i,
    ) ??
    main.match(
      /\b(?:to|from|at)\s+([^\n]+?)(?=\s+(?:on\s+\d|using\b|via\b|with\b|for\s+(?:SGD|USD|S\$))|[.\n]|$)/i,
    );
  const merchant = merchantMatch?.[1].trim().replace(/\s+/g, " ").slice(0, 120);
  if (!merchant || /^(?:your |a\/c|account|card)/i.test(merchant))
    return {
      outcome: "review",
      message: "A usable merchant or counterparty was not found.",
    };
  let paymentTime: string | undefined;
  try {
    paymentTime = emailPaymentTime(main);
  } catch {
    return {
      outcome: "review",
      message:
        "Transaction timestamp format is unknown; add a parser for the real sample.",
    };
  }
  const last4 =
    main.match(
      /(?:ending(?: in)?|last 4 digits|[x*]{2,})\s*[: ]?\s*(\d{4})\b/i,
    )?.[1] ?? null;
  try {
    return {
      outcome: "parsed",
      message:
        "Candidate parser matched; real-email verification is still required.",
      transaction: {
        source: "bank_email",
        provider: input.provider,
        merchant,
        amountMinor: toMinor(unique[0].amount, unique[0].currency),
        currency: unique[0].currency,
        direction,
        flow,
        route,
        channel: applePayRefund
          ? "apple_pay"
          : /\bNETS\b/i.test(all)
            ? "nets"
            : route.startsWith("paynow")
              ? "paynow"
              : route.startsWith("paylah")
                ? "paylah"
                : "unknown",
        category: "Uncategorised",
        note: "",
        occurredAt: paymentTime
          ? new Date(paymentTime).toISOString()
          : new Date(input.receivedAt).toISOString(),
        timeBasis: paymentTime ? "payment" : "email",
        timePrecision:
          paymentTime &&
          !/(?:transaction (?:date|time)|payment time|date\/time)\s*:\s*\S+/i.test(
            main,
          )
            ? "minute"
            : "second",
        reference:
          main.match(
            /(?:reference|transaction ref(?:erence)?)\s*[:#]\s*([A-Z0-9-]{4,80})/i,
          )?.[1] ?? null,
        excluded: false,
        last4,
      },
    };
  } catch {
    return {
      outcome: "review",
      message: "Invalid amount, currency or timestamp; no transaction created.",
    };
  }
}

export function parseApplePay(
  input: Record<string, unknown>,
  provider: string,
  receivedAt: string,
): ParseResult {
  if (
    typeof input.merchant !== "string" ||
    !input.merchant.trim() ||
    input.merchant.length > 120
  )
    return {
      outcome: "review",
      message: "Wallet merchant is missing or too long.",
    };
  if (!validTimestamp(input.occurredAt))
    return {
      outcome: "review",
      message:
        "Wallet event needs a payment timestamp with an explicit timezone.",
    };
  if (Date.parse(input.occurredAt) > Date.parse(receivedAt) + 300_000)
    return {
      outcome: "review",
      message: "Wallet timestamp is in the future; check device clock.",
    };
  if (typeof input.currency !== "string" || !/^[A-Z]{3}$/.test(input.currency))
    return {
      outcome: "review",
      message: "Wallet currency must be explicit; SGD is not assumed.",
    };
  if (
    input.kind !== undefined &&
    !["purchase", "refund"].includes(String(input.kind))
  )
    return { outcome: "review", message: "Unknown Wallet transaction kind." };
  try {
    const refund = input.kind === "refund";
    return {
      outcome: "parsed",
      message:
        "Wallet event received; iOS 26 device verification is still required.",
      transaction: {
        source: "apple_pay",
        provider,
        merchant: input.merchant.trim(),
        amountMinor: toMinor(input.amount, input.currency),
        currency: input.currency,
        direction: refund ? "in" : "out",
        flow: refund ? "refund" : "expense",
        route: refund ? "apple_pay_refund" : "apple_pay_tap",
        channel: "apple_pay",
        category: "Uncategorised",
        note: "",
        occurredAt: new Date(input.occurredAt).toISOString(),
        timeBasis: "payment",
        timePrecision: "second",
        reference: null,
        excluded: false,
        last4: null,
      },
    };
  } catch (error) {
    return { outcome: "review", message: (error as Error).message };
  }
}
