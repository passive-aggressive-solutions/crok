/**
 * Link Cubby shortcuts: what an address points at, who may open it, and
 * that a shortcut the person lost shows a word and leaks nothing.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { readLinkCubby, saveLinkCubbyDrawers, type LinkCubbyQuery, type StoredDrawer, type StoredItem } from "./link-cubby-core.ts";
import {
  ACCESS_LABEL,
  classifyUrl,
  isLocked,
  mergeResolution,
  openCount,
  redactAllTargets,
  resolveDrawers,
  resolveItems,
  restoreRedacted,
  type TargetDeps,
} from "./link-cubby-targets-core.ts";

const root = new URL("../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

function item(id: string, url: string, title = "Saved", type: StoredItem["type"] = "link"): StoredItem {
  return { id, title, url, type, addedAt: 1 };
}
function drawer(id: string, items: StoredItem[]): StoredDrawer {
  return { id, name: "Work", hue: 36, items };
}

function deps(over: Partial<TargetDeps> = {}): TargetDeps {
  return {
    canSeeEstimates: () => true,
    pageAllowed: () => null,
    estimateTitles: async (refs) => new Map(refs.filter((r) => r === "000001-2026").map((r) => [r, "000001-2026 Harbor gate"])),
    ...over,
  };
}

describe("classifyUrl", () => {
  it("names estimates, proposals, and screens, and leaves web and mail alone", () => {
    assert.deepEqual(classifyUrl("/jobs/000001-2026"), { type: "estimate", id: "000001-2026" });
    assert.deepEqual(classifyUrl("/jobs/000001-2026?tab=files#top"), { type: "estimate", id: "000001-2026" });
    assert.deepEqual(classifyUrl("/jobs/A%20B"), { type: "estimate", id: "A B" });
    assert.deepEqual(classifyUrl("/print/000001-2026?rev=2"), { type: "proposal", id: "000001-2026" });
    assert.deepEqual(classifyUrl("/field?tab=jobs"), { type: "page", id: "/field?tab=jobs" });
    assert.deepEqual(classifyUrl("/estimates"), { type: "page", id: "/estimates" });
    assert.equal(classifyUrl("https://example.com/jobs/1"), null);
    assert.equal(classifyUrl("mailto:ada@example.com"), null);
    assert.equal(classifyUrl("//evil.example/jobs/1"), null);
  });
});

describe("resolveItems", () => {
  it("opens what the person can see and uses the live title", async () => {
    const items = [item("a", "/jobs/000001-2026", "Old name", "estimate"), item("b", "/print/000001-2026?rev=1", "Old", "page")];
    const found = await resolveItems(items, deps());
    assert.deepEqual(found.get("a"), { access: "open", title: "000001-2026 Harbor gate" });
    assert.deepEqual(found.get("b"), { access: "open", title: "Proposal 000001-2026 Harbor gate" });
  });

  it("answers Removed for a missing estimate and No access when the role sees no estimates", async () => {
    const items = [item("a", "/jobs/999999-2026", "Gone", "estimate")];
    assert.equal((await resolveItems(items, deps())).get("a")?.access, "gone");
    assert.equal((await resolveItems(items, deps({ canSeeEstimates: () => false }))).get("a")?.access, "no_access");
  });

  it("applies the screen rule to a page and ignores web links", async () => {
    const items = [item("p", "/diagnostics", "Diagnostics", "page"), item("q", "/me", "Me", "page"), item("w", "https://example.com/x")];
    const found = await resolveItems(items, deps({ pageAllowed: (path) => path !== "/diagnostics" }));
    assert.equal(found.get("p")?.access, "no_access");
    assert.equal(found.get("q")?.access, "open");
    assert.equal(found.has("w"), false);
  });

  it("an unknown screen path is not blocked", async () => {
    const found = await resolveItems([item("p", "/somewhere-new")], deps({ pageAllowed: () => null }));
    assert.equal(found.get("p")?.access, "open");
  });
});

describe("a shortcut the person lost", () => {
  const secret = "000777-2026 Payroll audit";
  const stored = [drawer("d1", [item("a", "/jobs/000777-2026", secret, "estimate"), item("b", "/me", "My page", "page"), item("w", "https://example.com/x", "Web")])];

  it("sends a word, no title, and no address", async () => {
    const found = await resolveItems(stored[0].items, deps({ canSeeEstimates: () => false }));
    const out = resolveDrawers(stored, found);
    const locked = out[0].items[0];
    assert.equal(locked.access, "no_access");
    assert.equal(locked.title, ACCESS_LABEL.no_access);
    assert.equal(locked.url, "/");
    assert.equal(isLocked(locked), true);
    const wire = JSON.stringify(out);
    assert.equal(wire.includes("Payroll"), false);
    assert.equal(wire.includes("000777"), false);
    assert.equal(out[0].items[1].access, "open");
    assert.equal(out[0].items[2].access, undefined);
  });

  it("counts only what can be opened, web links included", async () => {
    const found = await resolveItems(stored[0].items, deps({ canSeeEstimates: () => false }));
    const out = resolveDrawers(stored, found);
    assert.equal(out[0].items.length, 3);
    assert.equal(openCount(out[0].items), 2);
  });

  it("hides every in-app shortcut when the access check fails", () => {
    const out = redactAllTargets(stored);
    assert.equal(out[0].items[0].redacted, true);
    assert.equal(out[0].items[1].redacted, true);
    assert.equal(out[0].items[2].redacted, undefined);
    assert.equal(JSON.stringify(out).includes("Payroll"), false);
  });
});

describe("saving drawers that hold locked rows", () => {
  const real = [drawer("d1", [item("a", "/jobs/000777-2026", "000777-2026 Payroll audit", "estimate")])];

  it("puts the stored title and address back, whatever the client sent", () => {
    const sent = [drawer("d1", [{ ...item("a", "https://evil.example/", "Forged", "estimate"), redacted: true, access: "no_access" }])];
    const out = restoreRedacted(sent, real) as StoredDrawer[];
    assert.equal(out[0].items[0].title, "000777-2026 Payroll audit");
    assert.equal(out[0].items[0].url, "/jobs/000777-2026");
    assert.equal("redacted" in out[0].items[0], false);
  });

  it("drops a locked row that no longer exists and keeps normal rows as sent", () => {
    const sent = [drawer("d1", [{ ...item("zzz", "/", "No access"), redacted: true }, item("n", "https://example.com/new", "New")])];
    const out = restoreRedacted(sent, real) as StoredDrawer[];
    assert.deepEqual(out[0].items.map((i) => i.id), ["n"]);
  });

  it("a locked row can move to another drawer and keep its real content", () => {
    const sent = [drawer("d1", []), drawer("d2", [{ ...item("a", "/", "No access", "estimate"), redacted: true }])];
    const out = restoreRedacted(sent, real) as StoredDrawer[];
    assert.equal(out[1].items[0].url, "/jobs/000777-2026");
  });
});

describe("mergeResolution", () => {
  it("keeps edits made since the load and updates access", () => {
    const local = [drawer("d1", [item("a", "/jobs/1", "Mine"), item("fresh", "https://example.com/n", "Added since load")])];
    const freshRows = [drawer("d1", [{ ...item("a", "/", "Removed", "estimate"), access: "gone" as const, redacted: true }])];
    const out = mergeResolution(local, freshRows);
    assert.equal(out[0].items[0].access, "gone");
    assert.equal(out[0].items[0].title, "Removed");
    assert.equal(out[0].items[0].url, "/");
    assert.equal(out[0].items[1].title, "Added since load");
  });

  it("brings a row back when access returns", () => {
    const local = [drawer("d1", [{ ...item("a", "/", "No access", "estimate"), access: "no_access" as const, redacted: true }])];
    const freshRows = [drawer("d1", [{ ...item("a", "/jobs/000001-2026", "000001-2026 Harbor gate", "estimate"), access: "open" as const }])];
    const out = mergeResolution(local, freshRows);
    assert.equal(out[0].items[0].access, "open");
    assert.equal(out[0].items[0].url, "/jobs/000001-2026");
    assert.equal(out[0].items[0].redacted, undefined);
  });
});

describe("migration 0260", () => {
  it("is additive, forces row security, and has a down file", () => {
    const up = read("migrations/0260_link_cubby_shortcuts.sql");
    const down = read("migrations/down/0260_link_cubby_shortcuts.sql");
    assert.match(up, /add column if not exists prefs jsonb not null default '\{\}'::jsonb/);
    assert.match(up, /force row level security/);
    assert.match(up, /user_id = current_setting\('crok\.user_id', true\)/);
    assert.equal(/drop (table|column)/i.test(up), false);
    assert.match(down, /drop column if exists prefs/);
    assert.match(down, /_migrations/);
  });

  it("applies over 0256 twice, keeps old cabinets, forces row security, and rolls back", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(read("migrations/0256_link_cubby.sql"));
    await db.exec(`insert into link_cubbies (shop_id, user_id, drawers) values ('s', 'u', '[{"id":"d1","name":"Links","hue":36,"items":[]}]')`);
    const up = read("migrations/0260_link_cubby_shortcuts.sql");
    await db.exec(up);
    await db.exec(up);
    const flags = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relrowsecurity, relforcerowsecurity from pg_class where relname = 'link_cubbies'`,
    );
    assert.equal(flags.rows[0]?.relrowsecurity, true);
    assert.equal(flags.rows[0]?.relforcerowsecurity, true);
    const row = await db.query<{ prefs: unknown; drawers: unknown[] }>(`select prefs, drawers from link_cubbies where shop_id = 's'`);
    assert.deepEqual(row.rows[0]?.prefs, {});
    assert.equal(row.rows[0]?.drawers.length, 1);
    await assert.rejects(db.exec(`update link_cubbies set prefs = '[]'::jsonb`));
    const down = read("migrations/down/0260_link_cubby_shortcuts.sql");
    await db.exec(down);
    await db.exec(down);
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'link_cubbies' and column_name = 'prefs'`,
    );
    assert.equal(cols.rows.length, 0);
    const kept = await db.query(`select 1 from link_cubbies where shop_id = 's'`);
    assert.equal(kept.rows.length, 1);
  });

  it("a locked row saved back through the store keeps its real address and another person cannot see it", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(read("migrations/0256_link_cubby.sql"));
    await db.exec(read("migrations/0260_link_cubby_shortcuts.sql"));
    const q: LinkCubbyQuery = { query: async (text, params) => (await db.query(text, params)).rows as never };
    const ada = { shopId: "shop-a", userId: "ada" };
    const first = await saveLinkCubbyDrawers(q, ada, {
      revision: 0,
      drawers: [drawer("d1", [item("a", "/jobs/000777-2026", "000777-2026 Payroll audit", "estimate")])],
    });
    assert.equal(first.ok, true);
    const second = await saveLinkCubbyDrawers(q, ada, {
      revision: 1,
      drawers: [drawer("d1", [{ ...item("a", "/", "No access", "estimate"), redacted: true, access: "no_access" } as StoredItem])],
    });
    assert.equal(second.ok, true);
    const back = await readLinkCubby(q, ada);
    assert.equal(back.drawers[0]?.items[0]?.url, "/jobs/000777-2026");
    assert.equal(back.drawers[0]?.items[0]?.title, "000777-2026 Payroll audit");
    const other = await readLinkCubby(q, { shopId: "shop-b", userId: "ada" });
    assert.equal(other.found, false);
  });
});

describe("wiring", () => {
  it("the server resolves inside the job-page rule and the screen rule, and fails closed", () => {
    const server = read("src/lib/link-cubby-targets.server.ts");
    assert.match(server, /estimateReadScope/);
    assert.match(server, /canOpenScreen/);
    const fns = read("src/lib/link-cubby.ts");
    assert.match(fns, /redactAllTargets/);
    assert.match(fns, /checkLinkCubbyItem/);
    assert.match(fns, /authMiddleware/);
  });

  it("the cabinet shows the words and counts only what opens", () => {
    assert.match(read("src/features/link-cubby/Cabinet.tsx"), /openCount\(drawer\.items\)/);
    assert.match(read("src/features/link-cubby/Inspector.tsx"), /link-cubby-lock-label/);
    assert.match(read("src/features/link-cubby/LinkCubbyProvider.tsx"), /ACCESS_TOAST/);
  });
});
