/**
 * The command bar hides screens the role cannot open, and it never returns
 * another shop's estimates, jobs, or parts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Query } from "./accounting-core.ts";
import {
  commandJobOnShop,
  commandScreens,
  likePattern,
  recordGate,
  searchCommandRecords,
  type CommandCaller,
} from "./command-bar-core.ts";
import { emptyGrants, type RoleGrants } from "./screens.ts";

function caller(extra: Partial<CommandCaller> = {}): CommandCaller {
  return {
    isOwner: false,
    isDeveloper: false,
    installOps: false,
    role: "viewer",
    access: {},
    grants: emptyGrants(),
    ...extra,
  };
}

describe("command bar permissions", () => {
  it("lists only screens the role can open", () => {
    const viewer = commandScreens(caller(), "");
    assert.equal(viewer.some((hit) => hit.href === "/estimates"), false);
    assert.equal(viewer.some((hit) => hit.href === "/field"), false);
    assert.equal(viewer.some((hit) => hit.href === "/material"), false);
    assert.equal(viewer.some((hit) => hit.href === "/assemblies"), false);
    assert.equal(viewer.some((hit) => hit.href === "/diagnostics"), false);
    assert.equal(viewer.some((hit) => hit.label === "ME"), true);

    const estimator = commandScreens(
      caller({ role: "estimator", access: { estimate: "edit", job: "view", material: "view" } }),
      "est",
    );
    assert.equal(estimator.some((hit) => hit.href === "/estimates"), true);
    assert.equal(estimator.some((hit) => hit.href === "/material"), false);

    const off = emptyGrants();
    off.screens[120] = false;
    off.screens[100] = false;
    const owner = commandScreens(caller({ isOwner: true, role: "owner", grants: off }), "estimate");
    assert.equal(owner.some((hit) => hit.href === "/estimates" || hit.href === "/jobs"), false);

    const ops = commandScreens(caller({ role: "it_admin" }), "diag");
    assert.equal(ops.some((hit) => hit.href === "/diagnostics"), true);
    assert.equal(commandScreens(caller({ isOwner: true, role: "owner" }), "diag").some((hit) => hit.href === "/diagnostics"), true);
    assert.equal(commandScreens(caller({ role: "admin", installOps: true }), "diag").some((hit) => hit.href === "/diagnostics"), false);
    const material = commandScreens(caller({ isOwner: true, role: "owner" }), "material");
    assert.equal(material.some((hit) => hit.href === "/material"), true);
    assert.equal(material.some((hit) => hit.href === "/assemblies" || hit.href === "/parts"), false);
  });

  it("does not search records the person cannot open", () => {
    const none = recordGate(caller());
    assert.deepEqual(none, { estimates: false, jobs: false, parts: false });
    const grants: RoleGrants = emptyGrants();
    grants.screens[120] = false;
    assert.equal(recordGate(caller({ isOwner: true, role: "owner", grants })).estimates, false);
    const open = recordGate(caller({ role: "estimator", access: { estimate: "view", job: "view", material: "edit" } }));
    assert.deepEqual(open, { estimates: true, jobs: true, parts: true });
  });

  it("refuses another company's shop id on a job row", () => {
    const scope = { shopId: "harbor", users: ["harbor", "ada"] };
    assert.equal(commandJobOnShop({ userId: "zed", shopId: "other" }, scope), false);
    assert.equal(commandJobOnShop({ userId: "ada", shopId: "other" }, scope), false);
    assert.equal(commandJobOnShop({ userId: "zed", shopId: "harbor" }, scope), true);
    assert.equal(commandJobOnShop({ userId: "ada", shopId: "" }, scope), true);
    assert.equal(commandJobOnShop({ userId: "zed", shopId: "" }, scope), false);
  });
});

describe("command bar shop isolation", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        estimate_number text,
        name text not null default '',
        client text not null default '',
        year int,
        seq int,
        status text not null default 'estimate',
        bid_state text not null default 'draft'
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        client text not null default '',
        created_at timestamptz not null default now()
      );
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        mfg_part text not null default '',
        is_assembly boolean not null default false
      );
      insert into projects (user_id, number, estimate_number, name, client, year, seq, status, bid_state) values
        ('harbor', '000001-2026', null, 'Harbor panel', 'Pine', 2026, 1, 'estimate', 'draft'),
        ('harbor', '2026-00140', null, 'Harbor won bid', 'Pine', 2026, 140, 'estimate', 'accepted'),
        ('harbor', '000041-2026', '2026-00140', 'Harbor panel copy', 'Pine', 2026, 41, 'won', 'draft'),
        ('other', '000009-2026', null, 'Other panel', 'Away', 2026, 9, 'estimate', 'draft');
      insert into field_jobs (user_id, shop_id, number, name, client) values
        ('ada', 'harbor', '000001-2026', 'Harbor job', 'Pine'),
        ('ada', 'other', '000002-2026', 'Borrowed job', 'Pine'),
        ('zed', 'other', '000003-2026', 'Other job', 'Away'),
        ('ada', '', '000004-2026', 'Unscoped harbor job', 'Pine');
      insert into parts (user_id, part_number, description, mfg_part, is_assembly) values
        ('harbor', 'PNL-1', 'Harbor panel board', 'HB-1', false),
        ('other', 'PNL-9', 'Other panel board', 'OT-9', false),
        ('harbor', 'ASM-1', 'Harbor assembly', '', true);
    `);
  });

  const gate = { estimates: true, jobs: true, parts: true };

  it("returns this shop's rows and drops the other shop", async () => {
    const hits = await searchCommandRecords(q, {
      text: "panel",
      gate,
      shopId: "harbor",
      shopUsers: ["harbor", "ada"],
      estimateDataUserId: "harbor",
    });
    const labels = hits.map((hit) => `${hit.kind}:${hit.label}:${hit.hint}`);
    assert.deepEqual(labels.filter((line) => line.startsWith("estimate:")), ["estimate:Harbor panel:000001-2026"]);
    assert.equal(labels.some((line) => line.includes("Other")), false);
    assert.equal(hits.some((hit) => hit.kind === "part" && hit.label === "PNL-1"), true);
    assert.equal(hits.some((hit) => hit.label === "PNL-9" || hit.hint.includes("Other panel")), false);
    assert.equal(hits.some((hit) => hit.kind === "part" && hit.label === "ASM-1"), false);
    assert.equal(hits.some((hit) => hit.hint.startsWith("000041-2026") || hit.label === "Harbor panel copy"), false);
  });

  it("keeps a won proposal and leaves the job copy out of estimates", async () => {
    const hits = await searchCommandRecords(q, {
      text: "2026-00140",
      gate: { estimates: true, jobs: false, parts: false },
      shopId: "harbor",
      shopUsers: ["harbor", "ada"],
      estimateDataUserId: "harbor",
    });
    assert.deepEqual(
      hits.map((hit) => `${hit.kind}:${hit.label}:${hit.hint}`),
      ["estimate:Harbor won bid:2026-00140 · Won"],
    );
    assert.equal(hits.every((hit) => hit.href === "/jobs/2026-00140"), true);
  });

  it("keeps a job on this shop and hides one filed under another company", async () => {
    const hits = await searchCommandRecords(q, {
      text: "job",
      gate: { estimates: false, jobs: true, parts: false },
      shopId: "harbor",
      shopUsers: ["harbor", "ada"],
      estimateDataUserId: "harbor",
    });
    const numbers = hits.map((hit) => hit.hint);
    assert.deepEqual(numbers.sort(), ["000001-2026", "000004-2026"]);
    assert.equal(hits.some((hit) => hit.label === "Borrowed job" || hit.label === "Other job"), false);
    assert.equal(hits.every((hit) => hit.href === "/field?tab=jobs"), true);
  });

  it("does not read records when the screens are off", async () => {
    const seen: string[] = [];
    const watching: Query = async (text, params) => {
      seen.push(text);
      return q(text, params);
    };
    const hits = await searchCommandRecords(watching, {
      text: "panel",
      gate: { estimates: false, jobs: false, parts: false },
      shopId: "harbor",
      shopUsers: ["harbor", "ada"],
      estimateDataUserId: "harbor",
    });
    assert.deepEqual(hits, []);
    assert.deepEqual(seen, []);
    assert.equal(likePattern("  "), null);
    assert.equal(likePattern("%_panel"), "%panel%");
  });

  it("the server function takes auth and never a shop id from the caller", () => {
    const src = readFileSync(join(import.meta.dirname, "command-bar.ts"), "utf8");
    assert.match(src, /authMiddleware/);
    assert.match(src, /shopIdFor/);
    assert.match(src, /shopAccessFor/);
    assert.match(src, /recordGate/);
    assert.doesNotMatch(src, /shopId:\s*z\./);
    assert.doesNotMatch(src, /authMiddlewareNoMfa/);
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "command-bar.tsx"), "utf8");
    assert.match(ui, /searchCommand/);
    assert.doesNotMatch(ui, /shopId/);
    assert.match(ui, /metaKey \|\| e\.ctrlKey/);
  });
});
