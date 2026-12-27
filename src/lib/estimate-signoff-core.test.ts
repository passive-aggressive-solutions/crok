import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptGate, bandIndex, bandProblems, cleanBands, DEFAULT_BANDS, isSignoffRowBusy, roleKey, signoffBusyIds, signoffRule, signoffState, statusChangeGate } from "./estimate-signoff-core.ts";

const B = cleanBands(DEFAULT_BANDS);

test("bands: under 25k none, 25k-100k band 0, 100k and up band 1", () => {
  assert.equal(bandIndex(B, 24999.99), -1);
  assert.equal(bandIndex(B, 25000), 0);
  assert.equal(bandIndex(B, 99999.99), 0);
  assert.equal(bandIndex(B, 100000), 1);
  assert.equal(bandIndex(B, 2_000_000), 1);
  assert.equal(bandIndex([], 1e9), -1);
});

test("cleanBands sorts, dedupes, drops bad rows, normalizes roles", () => {
  const c = cleanBands([{ from: 100, roles: ["Project Manager"] }, { from: 50, people: ["u1", "u1"] }, { from: 100, roles: ["x"] }, { from: -1 }, null, "x"]);
  assert.deepEqual(c, [{ from: 50, roles: [], people: ["u1"] }, { from: 100, roles: ["project_manager"], people: [] }]);
  assert.equal(cleanBands("nope").length, 0);
  assert.equal(bandProblems([{ from: 5, roles: [], people: [] }]).length, 1);
});

test("roleKey matches slug and label forms", () => {
  assert.equal(roleKey("project-manager"), "project_manager");
  assert.equal(roleKey("Project Manager"), "project_manager");
});

test("who may sign off", () => {
  const pm = { userId: "pm", role: "project-manager", isOwner: false, isManager: true };
  const ce = { userId: "ce", role: "chief_estimator", isOwner: false, isManager: true };
  const admin = { userId: "ad", role: "admin", isOwner: false };
  const est = { userId: "es", role: "estimator", isOwner: false };
  const owner = { userId: "ow", role: "owner", isOwner: true };
  assert.ok(signoffRule(B, 0, pm, []).ok);
  assert.ok(signoffRule(B, 0, { ...pm, role: "custom", roleLabel: "Project Manager" }, []).ok);
  assert.ok(signoffRule(B, 0, ce, []).ok);
  assert.ok(signoffRule(B, 0, admin, []).ok, "a higher band's approver also qualifies");
  assert.ok(!signoffRule(B, 0, est, []).ok);
  assert.ok(!signoffRule(B, 1, pm, []).ok);
  assert.ok(signoffRule(B, 1, admin, []).ok);
  assert.ok(signoffRule(B, 1, owner, []).ok, "owner fallback");
  assert.ok(signoffRule(B, 1, { userId: "lee", role: "custom", roleLabel: "Owner", isOwner: false }, []).ok, "a role labeled Owner");
  assert.ok(signoffRule(B, 1, est, []).ok === false);
  const named = cleanBands([{ from: 10, people: ["es"] }]);
  assert.ok(!signoffRule(named, 0, est, []).ok, "a named person who is not a manager cannot sign off");
  assert.ok(signoffRule(named, 0, { ...est, isManager: true }, []).ok, "a named manager can sign off");
  assert.ok(!signoffRule(B, 0, { ...pm, isManager: false }, []).ok, "a project manager without the flag cannot sign off");
});

test("no self sign-off, owner included", () => {
  const owner = { userId: "ow", role: "owner", isOwner: true };
  const admin = { userId: "ad", role: "admin", isOwner: false };
  assert.ok(!signoffRule(B, 1, owner, ["ow", null]).ok);
  assert.ok(!signoffRule(B, 1, admin, [null, "ad"]).ok);
  assert.ok(signoffRule(B, 1, admin, ["ow", "ow"]).ok);
  assert.ok(!signoffRule(B, -1, admin, []).ok);
});

test("sign-off pending state is per revision", () => {
  let busy = signoffBusyIds(new Map(), [2], "start");
  assert.equal(isSignoffRowBusy(busy, 2), true);
  assert.equal(isSignoffRowBusy(busy, 1), false);
  assert.equal(isSignoffRowBusy(busy, 3), false);
  busy = signoffBusyIds(busy, [5, 6], "start");
  assert.equal(isSignoffRowBusy(busy, 2), true, "an earlier row stays busy");
  assert.equal(isSignoffRowBusy(busy, 5), true);
  assert.equal(isSignoffRowBusy(busy, 6), true);
  assert.equal(isSignoffRowBusy(busy, 4), false);
  busy = signoffBusyIds(busy, [2], "start");
  busy = signoffBusyIds(busy, [2], "end");
  assert.equal(isSignoffRowBusy(busy, 2), true, "a second request keeps the row busy");
  busy = signoffBusyIds(busy, [2], "end");
  assert.equal(isSignoffRowBusy(busy, 2), false);
  assert.equal(isSignoffRowBusy(busy, 5), true);
  assert.equal(isSignoffRowBusy(busy, 6), true);
});

test("accept gate and states", () => {
  assert.equal(signoffState(-1, null), "none");
  assert.equal(signoffState(0, null), "pending");
  assert.equal(signoffState(0, "approved"), "approved");
  assert.equal(signoffState(0, "rejected"), "rejected");
  assert.ok(acceptGate(true, B, 10, null).ok);
  assert.ok(!acceptGate(true, B, 30000, null).ok);
  assert.match(acceptGate(true, B, 30000, null).reason, /Needs a sign-off/);
  assert.ok(acceptGate(true, B, 30000, "approved").ok);
  assert.match(acceptGate(true, B, 300000, "rejected").reason, /rejected/);
  assert.ok(acceptGate(false, B, 300000, null).ok, "sign-off turned off");
});

test("a status change off an estimate uses the sign-off gate", () => {
  const pending = { enabled: true, bands: B, total: 30000, decision: null as string | null };
  assert.ok(statusChangeGate("estimate", "estimate", pending).ok);
  assert.ok(statusChangeGate("active", "closed", pending).ok, "an open job can still close");
  assert.ok(!statusChangeGate("estimate", "won", pending).ok);
  assert.ok(!statusChangeGate("estimate", "active", pending).ok);
  assert.match(statusChangeGate("estimate", "won", pending).reason, /sign-off/);
  assert.ok(statusChangeGate("estimate", "won", { ...pending, decision: "approved" }).ok);
  assert.ok(statusChangeGate("estimate", "active", { ...pending, enabled: false }).ok, "sign-off turned off");
  assert.ok(statusChangeGate("estimate", "won", { ...pending, total: 10 }).ok, "under the lowest band");
});

import { before, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(import.meta.dirname, f), "utf8");

describe("race fixes in source", () => {
  it("purchaseRevision locks the estimate and runs the gate, lines and job in one transaction", () => {
    const core = read("accept-estimate-core.ts");
    const body = core.slice(core.indexOf("export async function acceptInside"));
    assert.match(core, /for update/);
    assert.ok(body.indexOf("assertAcceptable") < body.indexOf("copyBidOntoJob"), "gate before the job copy");
    assert.match(core, /source_estimate_id/);
    assert.doesNotMatch(core, /delete from line_items where project_id = \$1 and part_list_id is null/);
    const server = read("accept-estimate.ts");
    const once = server.slice(server.indexOf("export async function acceptEstimateOnce"));
    assert.match(once, /withTransaction\(/);
    assert.ok(once.indexOf("ensureFieldJobs") < once.indexOf("withTransaction"));
    assert.match(once, /openFieldJob\(\{[\s\S]*tx,/);
    const rev = read("revisions.ts");
    assert.match(rev, /function runAccept[\s\S]*acceptEstimateOnce\(/);
    assert.match(rev, /purchaseRevision = createServerFn[\s\S]*runAccept\(/);
    assert.match(rev, /acceptEstimate = createServerFn/);
  });
  it("publishRevision numbers inside the insert and retries", () => {
    const s = read("revisions.ts");
    const p = s.slice(s.indexOf("export const publishRevision"), s.indexOf("export const purchaseRevision"));
    assert.match(p, /coalesce\(max\(rev\), 0\) \+ 1/);
    assert.match(p, /on conflict \(project_id, rev\) do nothing/);
    assert.match(p, /published_by/);
  });
  it("patchJob runs the contract review gate before it can leave estimate", () => {
    const s = read("jobs.ts");
    const p = s.slice(s.indexOf("export const patchJob"));
    assert.match(p, /assertContractReviewForProject/);
    const statusWrite = p.indexOf("status = ${status}");
    assert.ok(statusWrite > 0 && p.indexOf("assertContractReviewForProject") < statusWrite, "gate before the status write");
  });
  it("openFieldJob returns the job a revision already opened", () => {
    const s = read("field-jobs.ts");
    assert.match(s, /on conflict do nothing/);
    assert.match(s, /already = other\.number/);
  });
});

describe("migration 0078 (PGLite)", () => {
  let q: <T = Record<string, unknown>>(t: string, p?: unknown[]) => Promise<T[]>;
  let exec: (s: string) => Promise<unknown>;
  const mig = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0078_estimate_signoff.sql"), "utf8");
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    exec = (s) => db.exec(s);
    q = async <T>(t: string, p: unknown[] = []) => (await db.query<T>(t, p)).rows;
    await db.exec(`
      create table approval_settings (shop_id text primary key, enabled boolean not null default true, timesheets boolean not null default true,
        receipts boolean not null default true, updated_by text not null default '', updated_at timestamptz not null default now());
      insert into approval_settings (shop_id) values ('*');
      create table projects (id serial primary key, user_id text not null, number text not null, status text not null default 'estimate');
      insert into projects (user_id, number) values ('doug', '000001-2026');
      create table field_jobs (id serial primary key, user_id text not null, number text not null, name text not null default '',
        source_ref text not null default '', source_rev int not null default 0, year int, shop_id text);
      insert into field_jobs (user_id, number, source_ref, source_rev, year, shop_id) values
        ('doug', '2026-000001', '000219-2026', 1, 2026, 'doug'), ('doug', '2026-000002', '000219-2026', 1, 2026, 'doug'),
        ('doug', '2026-000003', '', 0, 2026, 'doug'), ('doug', '2026-000004', '', 0, 2026, 'doug');
      create table shop_roles (shop_id text, slug text, label text, is_system boolean default false, defaults text not null default '{}', primary key (shop_id, slug));
      insert into shop_roles values ('doug', 'project-manager', 'Project Manager', false, '{"estimate":"view","job":"admin"}'),
        ('doug', 'estimator', 'Estimator', true, '{"estimate":"edit"}'), ('doug', 'viewer', 'Viewer', true, '{"estimate":"view"}'),
        ('doug', 'pm2', 'Project Manager East', false, '{"estimate":"admin"}');
      create table employees (id serial primary key, shop_id text, user_id text, role text, active boolean default true);
      insert into employees (shop_id, user_id, role) values ('doug', 'pam', 'project-manager'), ('doug', 'vic', 'viewer'), ('doug', 'pe', 'pm2');
      create table employee_access (employee_id int, module_id text, access text, primary key (employee_id, module_id));
      insert into employee_access values (1, 'estimate', 'view'), (2, 'estimate', 'view'), (3, 'estimate', 'admin');
    `);
    await db.exec(mig);
  });
  it("adds settings with the default bands", async () => {
    const r = (await q<{ estimates: boolean; estimate_bands: { from: number; roles: string[] }[] }>(`select estimates, estimate_bands from approval_settings where shop_id = '*'`))[0];
    assert.equal(r.estimates, true);
    assert.deepEqual(cleanBands(r.estimate_bands), cleanBands(DEFAULT_BANDS));
  });
  it("raises Project Manager to Estimate edit, never lowers, leaves others", async () => {
    const roles = await q<{ slug: string; defaults: string }>(`select slug, defaults from shop_roles order by slug`);
    const d = Object.fromEntries(roles.map((r) => [r.slug, JSON.parse(r.defaults).estimate]));
    assert.deepEqual(d, { estimator: "edit", pm2: "admin", "project-manager": "edit", viewer: "view" });
    assert.equal(JSON.parse(roles.find((r) => r.slug === "project-manager")!.defaults).job, "admin");
    const acc = await q<{ employee_id: number; access: string }>(`select employee_id, access from employee_access order by employee_id`);
    assert.deepEqual(acc.map((a) => a.access), ["edit", "view", "admin"]);
  });
  it("one field job per estimate revision per shop; an old duplicate leaves the index", async () => {
    const rows = await q<{ number: string; shop_id: string | null }>(`select number, shop_id from field_jobs order by id`);
    assert.deepEqual(rows.map((r) => r.shop_id), ["doug", null, "doug", "doug"]);
    await assert.rejects(exec(`insert into field_jobs (user_id, number, source_ref, source_rev, year, shop_id) values ('doug', '2026-000009', '000219-2026', 1, 2026, 'doug')`));
    await exec(`insert into field_jobs (user_id, number, source_ref, source_rev, year, shop_id) values ('doug', '2026-000010', '000219-2026', 2, 2026, 'doug')`);
  });
  it("one decision per revision", async () => {
    await exec(`insert into estimate_revisions (user_id, project_id, rev) values ('doug', 1, 1)`);
    await exec(`insert into estimate_signoffs (revision_id, project_id, status, decided_by) values (1, 1, 'approved', 'ad')`);
    await assert.rejects(exec(`insert into estimate_signoffs (revision_id, project_id, status, decided_by) values (1, 1, 'rejected', 'x')`));
    await assert.rejects(exec(`insert into estimate_signoffs (revision_id, project_id, status, decided_by) values (1, 1, 'maybe', 'x')`));
  });
  it("is safe to run twice", async () => {
    await exec(mig);
    const n = await q<{ n: number }>(`select count(*)::int as n from estimate_signoffs`);
    assert.equal(n[0].n, 1);
  });
});
