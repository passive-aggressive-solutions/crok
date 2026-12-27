import assert from "node:assert/strict";
import { test } from "node:test";
import { describeProbe, groupRelations, migrationStatus, moduleOf, parseDbTarget } from "./db-diagnostics-core.ts";

test("Neon pooled URL: endpoint, region, no secrets", () => {
  const t = parseDbTarget(
    "postgresql://crok_owner:s3cret@ep-cool-river-a1b2c3-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require",
  );
  assert.equal(t.provider, "neon");
  assert.equal(t.endpoint, "ep-cool-river-a1b2c3");
  assert.equal(t.region, "us-east-2");
  assert.equal(t.pooled, true);
  assert.equal(t.database, "neondb");
  assert.ok(!JSON.stringify(t).includes("s3cret"));
  assert.ok(!JSON.stringify(t).includes("crok_owner"));
});

test("self-hosted Postgres on the LAN / loopback", () => {
  const lan = parseDbTarget("postgres://crok:pw@" + ["192", "168", "1", "87"].join(".") + ":5433/crok_demo");
  assert.equal(lan.provider, "postgres");
  assert.equal(lan.local, true);
  assert.equal(lan.port, 5433);
  assert.equal(lan.database, "crok_demo");
  assert.equal(parseDbTarget("postgres://x@localhost/demo").label, "Self-hosted Postgres");
  assert.equal(parseDbTarget("postgres://x@db.example.com/demo").local, false);
});

test("no URL means PGLite; garbage does not throw", () => {
  assert.equal(parseDbTarget(undefined).provider, "pglite");
  assert.equal(parseDbTarget("  ").provider, "pglite");
  assert.equal(parseDbTarget("postgres://%%%").provider, "postgres");
});

test("module grouping by prefix, sorted, Other last", () => {
  assert.equal(moduleOf("acct_journal_lines"), "Accounting");
  assert.equal(moduleOf("account_items"), "Accounting");
  assert.equal(moduleOf("account"), "Auth");
  assert.equal(moduleOf("parts"), "Catalog");
  assert.equal(moduleOf("part_lists"), "Catalog");
  assert.equal(moduleOf("crm_contacts"), "CRM");
  assert.equal(moduleOf("whatever"), "Other");
  const g = groupRelations([
    { schema: "public", name: "zzz", rows: 1, exact: true, bytes: 0 },
    { schema: "public", name: "acct_journal", rows: 5, exact: true, bytes: 0 },
    { schema: "public", name: "acct_bills", rows: null, exact: false, bytes: 0 },
    { schema: "public", name: "crm_accounts", rows: 2, exact: false, bytes: 0 },
  ]);
  assert.deepEqual(g.map((x) => x.module), ["Accounting", "CRM", "Other"]);
  assert.deepEqual(g[0].tables.map((t) => t.name), ["acct_bills", "acct_journal"]);
  assert.equal(g[0].rows, 5);
});

test("migration status: pending and unknown", () => {
  const s = migrationStatus(["0001_a.sql", "0002_b.sql", "9999_x.sql"], ["0001_a.sql", "0002_b.sql", "0003_c.sql"]);
  assert.equal(s.latestApplied, "9999_x.sql");
  assert.equal(s.latestInRepo, "0003_c.sql");
  assert.deepEqual(s.pending, ["0003_c.sql"]);
  assert.deepEqual(s.unknown, ["9999_x.sql"]);
});

test("probe labels", () => {
  assert.match(describeProbe({}, "crok-app").where, /Node server · crok-app/);
  assert.equal(describeProbe({}, "crok-app").detail, "self-hosted");
  assert.match(describeProbe({ CROK_DEMO_MODE: "1" }, "crok-demo").where, /Demo server · crok-demo/);
});
