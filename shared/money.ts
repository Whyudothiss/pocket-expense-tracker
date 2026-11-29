export function currencyDigits(currency: string): number {
  if (!/^[A-Z]{3}$/.test(currency))
    throw new Error("Use an explicit ISO currency code.");
  if (!Intl.supportedValuesOf("currency").includes(currency))
    throw new Error("Unsupported ISO currency.");
  return new Intl.NumberFormat("en-SG", {
    style: "currency",
    currency,
  }).resolvedOptions().maximumFractionDigits!;
}

export function toMinor(amount: unknown, currency: string): number {
  if (
    typeof amount !== "string" ||
    !/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/.test(amount)
  )
    throw new Error(
      "Amount must be a positive decimal string, without a currency symbol.",
    );
  const digits = currencyDigits(currency);
  const [whole, fraction = ""] = amount.replaceAll(",", "").split(".");
  if (fraction.length > digits)
    throw new Error("Amount has too many decimal places for this currency.");
  const value =
    BigInt(whole) * 10n ** BigInt(digits) +
    BigInt(fraction.padEnd(digits, "0") || "0");
  if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Amount is outside the supported range.");
  return Number(value);
}

export function money(amountMinor: number, currency = "SGD"): string {
  return new Intl.NumberFormat("en-SG", { style: "currency", currency }).format(
    amountMinor / 10 ** currencyDigits(currency),
  );
}

export function singaporeMonth(instant: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(instant));
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}
