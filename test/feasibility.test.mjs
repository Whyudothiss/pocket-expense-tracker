import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assess, createInventory, formatReport } from "../src/feasibility.mjs";
const registry = JSON.parse(
  await readFile(new URL("../data/sources.json", import.meta.url), "utf8"),
);
const now = Date.parse("2026-11-28T00:00:00+08:00");
const run = (inventory) => assess(inventory, registry, { now });
test("unverified coverage does not block the limited MVP", () => {
  const r = run(createInventory());
  assert.equal(r.buildAllowed, true);
  assert.equal(r.prototypeAllowed, true);
  assert.equal(r.completeCoverage, false);
  assert.equal(r.sourceReady, false);
});
test("recurring charges and non-Apple-Pay refunds are excluded", () => {
  const r = run(createInventory());
  for (const type of ["recurring_card", "giro", "refund"])
    assert.ok(
      r.rows
        .filter((r) => r.type === type)
        .every((r) => r.status === "excluded"),
    );
});
test("old strict-gate verification flags never verify an MVP route", () => {
  const i = createInventory();
  i.routes[0].verification = {
    sourceId: "apple-wallet-tap",
    automatic: true,
    payloadComplete: true,
  };
  assert.equal(run(i).rows[0].status, "unverified");
});
test("only a real device test on iOS 26 verifies a Wallet route", () => {
  const i = createInventory();
  i.instruments[0].confirmed = true;
  i.routes[0].verification = {
    sourceId: "apple-wallet-tap",
    kind: "ios26_device",
    iosMajor: 26,
    realTest: true,
    evidenceRef: "private/tests/iphone-01.md",
    verifiedAt: "2026-11-27T12:00:00+08:00",
  };
  assert.equal(run(i).rows[0].status, "verified");
  i.routes[0].verification.realTest = false;
  assert.equal(run(i).rows[0].status, "unverified");
});
test("synthetic email examples and template inventories cannot verify coverage", () => {
  const i = createInventory();
  i.instruments[0].confirmed = true;
  const route = i.routes.find((r) => r.type === "physical_card");
  route.verification = {
    sourceId: "dbs-posb-email",
    kind: "synthetic_email",
    realTest: true,
    evidenceRef: "private/tests/email.md",
    verifiedAt: "2026-11-27T12:00:00+08:00",
  };
  assert.equal(
    run(i).rows.find((r) => r.type === "physical_card").status,
    "unverified",
  );
  route.verification.kind = "redacted_real_email";
  assert.equal(
    run(i).rows.find((r) => r.type === "physical_card").status,
    "verified",
  );
  i.example = true;
  assert.equal(
    run(i).rows.find((r) => r.type === "physical_card").status,
    "unverified",
  );
});
test("missing routes stay visible without blocking intake", () => {
  const i = createInventory();
  i.routes = [];
  const r = run(i);
  assert.equal(r.buildAllowed, true);
  assert.ok(r.rows.some((r) => r.status === "unconfigured"));
});
test("malformed inventory and cross-owner instruments are rejected", () => {
  for (const i of [
    null,
    [],
    {},
    { version: 1, owners: [null, null], instruments: [], routes: [] },
  ])
    assert.equal(run(i).status, "invalid");
  const i = createInventory();
  i.routes[0].instrumentId = "partner-card";
  assert.equal(run(i).status, "invalid");
});
test("report no longer claims prototype is blocked", () => {
  const report = formatReport(run(createInventory()), registry);
  assert.match(report, /ENABLED/);
  assert.doesNotMatch(report, /Full application build: BLOCKED/);
});
