import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The estimate list page reads the finder text via useEstimateQuery() outside
// AppShell, so the provider must sit above every route, not inside AppShell.
test("estimate finder query provider wraps routes, not AppShell", () => {
  const root = readFileSync(new URL("../src/routes/__root.tsx", import.meta.url), "utf8");
  const shell = readFileSync(new URL("../src/components/app-shell.tsx", import.meta.url), "utf8");
  assert.match(root, /<EstimateQueryProvider>[\s\S]*<HeldOutlet \/>[\s\S]*<\/EstimateQueryProvider>/);
  assert.doesNotMatch(shell, /<EstimateQueryProvider>/);
});
