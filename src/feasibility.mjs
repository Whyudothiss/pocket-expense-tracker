/** Limited MVP: coverage informs the user; it does not block building or intake. */
export const REQUIREMENTS = Object.freeze({
  mode: "limited-mvp",
  owners: 2,
  iosMajor: 26,
  emailProvider: "gmail",
  currency: "SGD",
  timezone: "Asia/Singapore",
  targetLatencySeconds: 120,
});
export const ROUTES = Object.freeze([
  { id: "apple_pay_tap", name: "Apple Pay contactless", kind: "card" },
  {
    id: "apple_pay_refund",
    name: "Apple Pay refunds (trigger unproven)",
    kind: "card",
  },
  { id: "physical_card", name: "Physical card / NETS purchases", kind: "card" },
  { id: "nets", name: "NETS purchases (existing inventory)", kind: "card" },
  { id: "online_card", name: "One-time online card purchases", kind: "card" },
  { id: "paynow_out", name: "Outgoing PayNow", kind: "bank_account" },
  { id: "paynow_in", name: "Incoming PayNow", kind: "bank_account" },
  { id: "transfer_out", name: "Outgoing bank transfers", kind: "bank_account" },
  { id: "transfer_in", name: "Incoming bank transfers", kind: "bank_account" },
  { id: "paylah_out", name: "Outgoing PayLah", kind: "wallet" },
  { id: "paylah_in", name: "Incoming PayLah", kind: "wallet" },
  {
    id: "recurring_card",
    name: "Recurring card charges",
    kind: "card",
    excluded: true,
  },
  {
    id: "giro",
    name: "GIRO / recurring deductions",
    kind: "bank_account",
    excluded: true,
  },
  {
    id: "refund",
    name: "Non-Apple-Pay card refunds",
    kind: "card",
    excluded: true,
  },
  { id: "reversal", name: "Bank reversals (linking unproven)", kind: "card" },
]);
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => typeof v === "string" && v.trim().length > 0;
export function createInventory() {
  const owners = [
    { id: "me", label: "User one", provider: "dbs" },
    { id: "partner", label: "User two", provider: "posb" },
  ];
  return {
    version: 1,
    example: false,
    owners: owners.map(({ id, label }) => ({
      id,
      label,
      iosMajor: 26,
      emailProvider: "gmail",
      inventoryConfirmed: false,
    })),
    instruments: owners.flatMap(({ id, provider }) =>
      ["card", "bank_account", "wallet"].map((kind) => ({
        id: `${id}-${kind}`,
        ownerId: id,
        provider,
        kind,
        label: `${provider.toUpperCase()} ${kind.replaceAll("_", " ")} — confirm during setup`,
        confirmed: false,
      })),
    ),
    routes: owners.flatMap(({ id }) =>
      ROUTES.map((route) => ({
        ownerId: id,
        type: route.id,
        instrumentId: `${id}-${route.kind}`,
        sourceIds: [
          route.id.startsWith("apple_pay")
            ? "apple-wallet-tap"
            : route.kind === "wallet"
              ? "paylah-email"
              : "dbs-posb-email",
        ],
        verification: null,
      })),
    ),
    pilot: null,
  };
}
export function validateInventory(inventory, registry) {
  if (
    !object(inventory) ||
    inventory.version !== 1 ||
    !Array.isArray(inventory.owners) ||
    inventory.owners.length !== 2 ||
    !Array.isArray(inventory.instruments) ||
    !Array.isArray(inventory.routes)
  )
    return [
      "Use a version 1 inventory with two owners, instruments and routes.",
    ];
  const errors = [];
  const owners = new Set();
  const instruments = new Map();
  const routes = new Set();
  for (const owner of inventory.owners) {
    if (
      !object(owner) ||
      !text(owner.id) ||
      !text(owner.label) ||
      owners.has(owner.id)
    ) {
      errors.push("Owners must have distinct ids and nonempty labels.");
      continue;
    }
    owners.add(owner.id);
  }
  for (const item of inventory.instruments) {
    if (
      !object(item) ||
      !text(item.id) ||
      !text(item.label) ||
      instruments.has(item.id) ||
      !owners.has(item.ownerId) ||
      !["dbs", "posb"].includes(item.provider) ||
      !["card", "bank_account", "wallet"].includes(item.kind)
    ) {
      errors.push("Invalid or duplicate DBS/POSB instrument.");
      continue;
    }
    instruments.set(item.id, item);
  }
  for (const route of inventory.routes) {
    if (!object(route)) {
      errors.push("Invalid route.");
      continue;
    }
    const key = `${route.ownerId}/${route.instrumentId}/${route.type}`;
    const type = ROUTES.find((r) => r.id === route.type);
    const instrument = instruments.get(route.instrumentId);
    if (
      !owners.has(route.ownerId) ||
      !type ||
      !instrument ||
      instrument.ownerId !== route.ownerId ||
      instrument.kind !== type.kind ||
      routes.has(key) ||
      !Array.isArray(route.sourceIds) ||
      route.sourceIds.some((id) => !registry.sources.some((s) => s.id === id))
    )
      errors.push(`Invalid route: ${key}.`);
    routes.add(key);
  }
  return errors;
}
export function assess(inventory, registry, { now = Date.now() } = {}) {
  const errors = validateInventory(inventory, registry);
  if (errors.length)
    return {
      status: "invalid",
      errors,
      prototypeAllowed: false,
      buildAllowed: false,
      sourceReady: false,
      rows: [],
      blockers: errors,
    };
  const rows = [];
  for (const owner of inventory.owners)
    for (const type of ROUTES) {
      const matches = inventory.routes.filter(
        (r) => r.ownerId === owner.id && r.type === type.id,
      );
      if (!matches.length)
        rows.push({
          owner: owner.label,
          type: type.id,
          name: type.name,
          status: type.excluded ? "excluded" : "unconfigured",
          reasons: ["No configured route. This does not block the MVP."],
        });
      for (const route of matches) {
        const instrument = inventory.instruments.find(
          (i) => i.id === route.instrumentId,
        );
        const v = route.verification;
        const sources = registry.sources.filter(
          (s) =>
            route.sourceIds.includes(s.id) &&
            s.providers.includes(instrument.provider),
        );
        const expectedKind = type.id.startsWith("apple_pay")
          ? "ios26_device"
          : "redacted_real_email";
        const verified =
          !inventory.example &&
          instrument.confirmed === true &&
          object(v) &&
          v.kind === expectedKind &&
          v.realTest === true &&
          v.iosMajor === (expectedKind === "ios26_device" ? 26 : undefined) &&
          text(v.evidenceRef) &&
          !/^(todo|pending|example|tbd)$/i.test(v.evidenceRef.trim()) &&
          text(v.verifiedAt) &&
          Number.isFinite(Date.parse(v.verifiedAt)) &&
          Date.parse(v.verifiedAt) <= now &&
          sources.some((s) => s.id === v.sourceId);
        rows.push({
          owner: owner.label,
          ownerId: owner.id,
          instrumentId: instrument.id,
          type: type.id,
          name: type.name,
          status: type.excluded
            ? "excluded"
            : verified
              ? "verified"
              : "unverified",
          reasons: [
            type.excluded
              ? "Excluded from the limited MVP."
              : verified
                ? `Real test recorded for this instrument (${v.kind}).`
                : "No real iOS 26 phone test or redacted email evidence recorded.",
          ],
        });
      }
    }
  const sourceReady = rows
    .filter((r) => r.status !== "excluded")
    .every((r) => r.status === "verified");
  return {
    status: "limited-mvp",
    errors: [],
    prototypeAllowed: true,
    buildAllowed: true,
    sourceReady,
    completeCoverage: false,
    rows,
    blockers: [],
    disclaimer:
      "Partial automatic coverage. Real test attestations apply only to their tested account/source. No complete-capture or delivery-time guarantee.",
  };
}
export function formatReport(result, registry) {
  return [
    "POCKET — LIMITED MVP ROUTE COVERAGE",
    `Research checked: ${registry.checkedAt} | iOS 26 | Gmail | SGD | Asia/Singapore`,
    `Prototype / basic tracker: ${result.buildAllowed ? "ENABLED" : "INVALID INVENTORY"}`,
    "Untested routes do not block the limited MVP. Recurring charges and non-Apple-Pay card refunds are excluded.",
    "",
    ...result.rows.map(
      (r) =>
        `[${r.status.toUpperCase()}] ${r.owner} / ${r.name}${r.instrumentId ? ` (${r.instrumentId})` : ""}`,
    ),
    ...result.errors,
    "",
    result.disclaimer ?? "Fix the invalid inventory.",
  ].join("\n");
}
