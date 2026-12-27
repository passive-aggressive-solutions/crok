/**
 * Link Cubby: address checks, size caps, and a cabinet that one person
 * cannot read or write for someone else.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { shouldKeepBrowserMenu } from "./ui/context-menu.ts";
import {
  LINK_CUBBY_JSON_MAX,
  LINK_CUBBY_MAX_DRAWERS,
  LINK_CUBBY_MAX_ITEMS,
  LINK_CUBBY_SHORTCUT,
  acceptLinkUrl,
  cleanPagePath,
  linkCubbyGlass,
  parseDrawers,
  readLinkCubby,
  saveLinkCubbyDrawers,
  saveLinkCubbyPrefs,
  type LinkCubbyQuery,
  type StoredDrawer,
} from "./link-cubby-core.ts";

const root = new URL("../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

function drawer(id: string, items: StoredDrawer["items"] = []): StoredDrawer {
  return { id, name: "Links", hue: 36, items };
}

function item(id: string, url = "https://example.com/a") {
  return { id, title: "Weekly report", url, type: "report" as const, addedAt: 1 };
}

describe("acceptLinkUrl", () => {
  it("keeps http(s), mailto, and a single-slash path", () => {
    assert.equal(acceptLinkUrl("https://example.com/reports/weekly"), "https://example.com/reports/weekly");
    assert.equal(acceptLinkUrl("http://localhost:8080/me"), "http://localhost:8080/me");
    assert.equal(acceptLinkUrl("  mailto:ada@example.com "), "mailto:ada@example.com");
    assert.equal(acceptLinkUrl("/jobs/000001-2026?tab=files#top"), "/jobs/000001-2026?tab=files#top");
  });

  it("rejects script, data, protocol-relative, and blank addresses", () => {
    assert.equal(acceptLinkUrl("javascript:alert(1)"), null);
    assert.equal(acceptLinkUrl("JAVASCRIPT:alert(1)"), null);
    assert.equal(acceptLinkUrl("data:text/html,hi"), null);
    assert.equal(acceptLinkUrl("vbscript:msg"), null);
    assert.equal(acceptLinkUrl("file:///etc/passwd"), null);
    assert.equal(acceptLinkUrl("//evil.example/phish"), null);
    assert.equal(acceptLinkUrl("/\\evil"), null);
    assert.equal(acceptLinkUrl(""), null);
    assert.equal(acceptLinkUrl("   "), null);
    assert.equal(acceptLinkUrl("https://"), null);
    assert.equal(acceptLinkUrl(`https://example.com/${"a".repeat(3000)}`), null);
  });
});

describe("parseDrawers", () => {
  it("caps drawers, links, and the document", () => {
    assert.equal(parseDrawers([drawer("a")]).ok, true);
    const tooMany = Array.from({ length: LINK_CUBBY_MAX_DRAWERS + 1 }, (_, i) => drawer(`d${i}`));
    const drawers = parseDrawers(tooMany);
    assert.equal(drawers.ok, false);
    const fat = drawer(
      "a",
      Array.from({ length: LINK_CUBBY_MAX_ITEMS + 1 }, (_, i) => item(`i${i}`)),
    );
    const items = parseDrawers([fat]);
    assert.equal(items.ok, false);
    assert.equal(parseDrawers([{ id: "a", name: "Links", hue: 36, items: [{ ...item("i1"), url: "javascript:alert(1)" }] }]).ok, false);
    const huge = drawer("a", [item("i1", `https://example.com/${"b".repeat(LINK_CUBBY_JSON_MAX)}`)]);
    assert.equal(parseDrawers([huge]).ok, false);
  });
});

describe("glass and the browser menu", () => {
  it("drops glass when 3D, :has, blur, or transparency is missing", () => {
    const full = { preserve3d: true, backdrop: true, hasSelector: true, reducedTransparency: false, software: false };
    assert.equal(linkCubbyGlass(full), "full");
    assert.equal(linkCubbyGlass({ ...full, software: true }), "lite");
    assert.equal(linkCubbyGlass({ ...full, reducedTransparency: true }), "off");
    assert.equal(linkCubbyGlass({ ...full, backdrop: false }), "off");
    assert.equal(linkCubbyGlass({ ...full, hasSelector: false }), "off");
    assert.equal(linkCubbyGlass({ ...full, preserve3d: false }), "off");
  });

  it("keeps the browser menu for shift and text fields", () => {
    assert.equal(shouldKeepBrowserMenu({ shiftKey: true, tagName: "div", contentEditable: false }), true);
    assert.equal(shouldKeepBrowserMenu({ shiftKey: false, tagName: "textarea", contentEditable: false }), true);
    assert.equal(shouldKeepBrowserMenu({ shiftKey: false, tagName: "input", contentEditable: false }), true);
    assert.equal(shouldKeepBrowserMenu({ shiftKey: false, tagName: "div", contentEditable: true }), true);
    assert.equal(shouldKeepBrowserMenu({ shiftKey: false, tagName: "button", contentEditable: false }), false);
  });

  it("does not reuse Alt+C for another shortcut", () => {
    assert.equal(LINK_CUBBY_SHORTCUT, "Alt+C");
    const files = [
      "src/lib/desktop-style.ts",
      "src/lib/save-standard.ts",
      "src/lib/estimate-builder-copy.ts",
      "src/components/shop-sheet.tsx",
    ];
    for (const file of files) assert.equal(read(file).includes("Alt+C"), false, file);
  });
});

describe("link cubby store", () => {
  it("migration forces row security and the down file drops the table", () => {
    const up = read("migrations/0256_link_cubby.sql");
    const down = read("migrations/down/0256_link_cubby.sql");
    assert.match(up, /create table if not exists link_cubbies/);
    assert.match(up, /force row level security/);
    assert.match(up, /user_id = current_setting\('crok\.user_id', true\)/);
    assert.match(up, /shop_id = current_setting\('crok\.shop_id', true\)/);
    assert.match(down, /drop table if exists link_cubbies/);
    assert.match(read("src/lib/link-cubby.ts"), /authMiddleware/);
    assert.match(read("src/lib/company-archive-registry.ts"), /link_cubbies/);
    assert.equal(read("src/features/link-cubby/store.ts").includes("localStorage"), false);
  });

  it("isolates cabinets by person and shop", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const up = read("migrations/0256_link_cubby.sql");
    await db.exec(up);
    await db.exec(up);
    await db.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'link_cubby_rls') then
          create role link_cubby_rls nologin nosuperuser nobypassrls;
        end if;
      end $$;
    `);
    await db.exec(`grant usage on schema public to link_cubby_rls`);
    await db.exec(`grant select, insert, update, delete on link_cubbies to link_cubby_rls`);

    const q: LinkCubbyQuery["query"] = async (text, params) => (await db.query(text, params)).rows as never;
    const as = async <T>(shopId: string, userId: string, fn: (query: LinkCubbyQuery) => Promise<T>): Promise<T> => {
      await db.exec("begin");
      try {
        await db.exec("set local role link_cubby_rls");
        await db.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
        const result = await fn({ query: q });
        await db.exec("commit");
        return result;
      } catch (err) {
        try {
          await db.exec("rollback");
        } catch {
          /* already closed */
        }
        throw err;
      }
    };

    const ada = { shopId: "shop-a", userId: "ada" };
    const doug = { shopId: "shop-a", userId: "doug" };
    const saved = await as(ada.shopId, ada.userId, (query) =>
      saveLinkCubbyDrawers(query, ada, { revision: 0, drawers: [drawer("d1", [item("i1")])] }),
    );
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.equal(saved.revision, 1);

    const adaRead = await as(ada.shopId, ada.userId, (query) => readLinkCubby(query, ada));
    assert.equal(adaRead.found, true);
    assert.equal(adaRead.drawers[0]?.items[0]?.title, "Weekly report");

    const dougRead = await as(doug.shopId, doug.userId, (query) => readLinkCubby(query, doug));
    assert.equal(dougRead.found, false);

    const stolen = await as(doug.shopId, doug.userId, (query) => readLinkCubby(query, ada));
    assert.equal(stolen.found, false);

    const written = await as(doug.shopId, doug.userId, (query) =>
      saveLinkCubbyDrawers(query, ada, { revision: 1, drawers: [drawer("d9", [item("x1", "https://example.com/stolen")])] }),
    );
    assert.equal(written.ok, false);

    const still = await as(ada.shopId, ada.userId, (query) => readLinkCubby(query, ada));
    assert.equal(still.drawers[0]?.items[0]?.url, "https://example.com/a");

    const prefs = await as(ada.shopId, ada.userId, (query) =>
      saveLinkCubbyPrefs(query, ada, { revision: still.revision, theme: "carbon", menuOn: false }),
    );
    assert.equal(prefs.ok, true);
    const themed = await as(ada.shopId, ada.userId, (query) => readLinkCubby(query, ada));
    // Finishes are retired: an old client sending one is accepted, and the stored value is unchanged.
    assert.equal(themed.theme, "walnut");
    assert.equal(themed.menuOn, false);
    assert.equal(themed.drawers.length, 1);

    const otherShop = await as("shop-b", "ada", (query) => readLinkCubby(query, ada));
    assert.equal(otherShop.found, false);

    const hidden = await as("shop-a", "ada", async (query) => {
      await db.query(`select set_config('crok.shop_id', '', true), set_config('crok.user_id', '', true)`);
      return query.query<{ n: number }>(`select count(*)::int as n from link_cubbies`);
    });
    assert.equal(Number(hidden[0]?.n), 0);

    await db.exec(read("migrations/down/0256_link_cubby.sql"));
    const gone = await db.query<{ t: string | null }>(`select to_regclass('public.link_cubbies')::text as t`);
    assert.equal(gone.rows[0]?.t, null);
  });
});

describe("cleanPagePath", () => {
  it("drops the split-pane flags so a saved page opens whole", () => {
    assert.equal(cleanPagePath("/diagnostics?embed=%221%22"), "/diagnostics");
    assert.equal(cleanPagePath("/apps/local-ai?embed=1"), "/apps/local-ai");
    assert.equal(cleanPagePath("/jobs/12?tab=lines&embed=%221%22#top"), "/jobs/12?tab=lines#top");
    assert.equal(cleanPagePath("/reports?split=%2Fjobs&x=2"), "/reports?x=2");
  });
  it("leaves plain paths and web addresses alone", () => {
    assert.equal(cleanPagePath("/jobs/12"), "/jobs/12");
    assert.equal(cleanPagePath("/jobs/12#a"), "/jobs/12#a");
    assert.equal(cleanPagePath("https://example.com/?embed=1"), "https://example.com/?embed=1");
    assert.equal(cleanPagePath("mailto:a@b.co"), "mailto:a@b.co");
  });
});
