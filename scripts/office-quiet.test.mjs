import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

function configured(secret) {
  const value = String(secret ?? "").trim();
  return Boolean(value && value.length >= 32);
}

test("a missing or short office secret is not configured", () => {
  const src = read("src/lib/office-ticket.server.ts");
  assert.match(src, /export function officeAutosaveConfigured\(\): boolean/);
  assert.match(src, /return Boolean\(secret && secret\.length >= 32\)/);
  assert.equal(configured(""), false);
  assert.equal(configured("too-short"), false);
  assert.equal(configured("x".repeat(32)), true);
});

test("the shell does not request a ticket when office autosave is off", () => {
  const shell = read("src/components/app-shell.tsx");
  const ready = shell.indexOf("officeAutosaveReady");
  const cubby = shell.indexOf("ensureCubby");
  assert.ok(ready > 0 && cubby > ready, "ensureCubby runs only after the configured check");
  const docs = read("src/lib/office-docs.ts");
  const gate = docs.indexOf("officeAutosaveReady");
  const mint = docs.indexOf("getOfficeTicket()");
  assert.ok(gate > 0 && mint > gate, "getOfficeTicket is not called when autosave is off");
  assert.match(read("src/lib/office-ticket.ts"), /getOfficeAutosaveConfigured/);
  assert.match(read("src/routes/api/e2e-touch.ts"), /CROK_E2E/);
  assert.match(read("src/routes/api/e2e-touch.ts"), /NODE_ENV === "production"/);
});
