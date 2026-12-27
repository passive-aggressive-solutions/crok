/**
 * Company map favorites: personal visibility and the share list.
 * Rules without a database, the migration text, and the store under forced
 * row security with more than one person in one shop.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  canManageFavorite,
  canSeeFavorite,
  cleanFavorite,
  cleanVisibility,
  commentFavoriteAccess,
  deleteFavorite,
  favoriteAccess,
  insertComment,
  insertFavorite,
  keepShopShares,
  mapCaps,
  moveFavorite,
  normalizeSharedWith,
  readFavorites,
  readShareUsers,
  updateFavorite,
  upsertRating,
  type MapCaps,
  type MapQuery,
} from "./company-map-core.ts";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const capsFor = (role: string, extra: { isManager?: boolean } = {}): MapCaps =>
  mapCaps(
    { userId: "x", role, isOwner: false, isDeveloper: false, isManager: extra.isManager, access: {} },
    { open: true, jobsOpen: true, crmOpen: true },
  );

describe("personal favorite rules", () => {
  it("a company favorite is visible to every person in the shop", () => {
    const fav = { createdBy: "u-creator", visibility: "company" as const, sharedWith: [] };
    for (const who of ["u-creator", "u-two", "u-three", "u-admin"]) assert.equal(canSeeFavorite(who, fav), true, who);
  });

  it("a personal favorite is visible to its creator and shared people only", () => {
    const fav = { createdBy: "u-creator", visibility: "personal" as const, sharedWith: ["u-partner"] };
    assert.equal(canSeeFavorite("u-creator", fav), true);
    assert.equal(canSeeFavorite("u-partner", fav), true);
    assert.equal(canSeeFavorite("u-other", fav), false);
    assert.equal(canSeeFavorite("", fav), false);
    const unshared = { ...fav, sharedWith: [] };
    assert.equal(canSeeFavorite("u-partner", unshared), false);
  });

  it("only the creator edits, moves, or deletes a personal favorite, moderators included", () => {
    const fav = { createdBy: "u-creator", visibility: "personal" as const, sharedWith: ["u-partner"] };
    const member = capsFor("estimator");
    const admin = capsFor("admin");
    const manager = capsFor("estimator", { isManager: true });
    assert.equal(admin.moderate, true);
    assert.equal(manager.moderate, true);
    assert.equal(canManageFavorite(member, "u-creator", fav), true);
    assert.equal(canManageFavorite(member, "u-partner", fav), false, "shared people view, rate, and comment only");
    assert.equal(canManageFavorite(member, "u-other", fav), false);
    assert.equal(canManageFavorite(admin, "u-admin", fav), false, "a moderator cannot reach a personal favorite");
    assert.equal(canManageFavorite(manager, "u-manager", fav), false);
    assert.equal(canManageFavorite(capsFor("viewer"), "u-creator", fav), false, "viewer role looks only");
  });

  it("a company favorite keeps the older rule: creator or moderator", () => {
    const fav = { createdBy: "u-creator", visibility: "company" as const, sharedWith: [] };
    assert.equal(canManageFavorite(capsFor("estimator"), "u-creator", fav), true);
    assert.equal(canManageFavorite(capsFor("estimator"), "u-other", fav), false);
    assert.equal(canManageFavorite(capsFor("admin"), "u-admin", fav), true);
  });

  it("normalizes the share list: trims, drops blanks, duplicates, and the creator", () => {
    assert.deepEqual(normalizeSharedWith([" u-a ", "u-a", "", "   ", "u-creator", 7, null, "u-b"], "u-creator"), ["u-a", "u-b"]);
    assert.deepEqual(normalizeSharedWith(undefined, "u-creator"), []);
    assert.deepEqual(normalizeSharedWith("not a list", "u-creator"), []);
    assert.deepEqual(normalizeSharedWith('{u-a,"u b",u-a}', ""), ["u-a", "u b"]);
    assert.equal(normalizeSharedWith(Array.from({ length: 80 }, (_, i) => `u-${i}`), "").length, 50);
    assert.deepEqual(keepShopShares(["u-a", "u-outsider"], [{ id: "u-a", name: "A", email: "" }]), ["u-a"]);
  });

  it("cleans visibility and sharing on input", () => {
    assert.equal(cleanVisibility("personal"), "personal");
    assert.equal(cleanVisibility("PERSONAL"), "company");
    assert.equal(cleanVisibility(undefined), "company");
    const base = { name: "Corner cafe", category: "coffee", lat: 1, lng: 2 };
    const plain = cleanFavorite(base);
    assert.ok(plain.ok && plain.value.visibility === "company");
    const personal = cleanFavorite({ ...base, visibility: "personal", sharedWith: ["u-a", "u-a"] });
    assert.ok(personal.ok && personal.value.visibility === "personal");
    assert.deepEqual(personal.ok ? personal.value.sharedWith : null, ["u-a"]);
    const company = cleanFavorite({ ...base, visibility: "company", sharedWith: ["u-a"] });
    assert.deepEqual(company.ok ? company.value.sharedWith : null, []);
    assert.equal(cleanFavorite({ ...base, visibility: "secret" }).ok, false);
  });
});

describe("personal favorites wiring", () => {
  it("the migration adds the two columns with safe defaults and keeps shop row security", () => {
    const up = read("migrations/0286_company_map_personal_favorites.sql");
    const down = read("migrations/down/0286_company_map_personal_favorites.sql");
    assert.match(up, /add column if not exists visibility text not null default 'company'/);
    assert.match(up, /add column if not exists shared_with text\[\] not null default '\{}'/);
    assert.match(up, /check \(visibility in \('company', 'personal'\)\)/);
    assert.equal(/drop policy|disable row level security|no force row level/i.test(up), false);
    assert.match(down, /drop column if exists shared_with/);
    assert.match(down, /drop column if exists visibility/);
  });

  it("every favorite server function checks who may see the favorite", () => {
    const fns = read("src/lib/company-map.ts");
    const body = (name: string) => {
      const start = fns.indexOf(`export const ${name} =`);
      assert.ok(start >= 0, name);
      const next = fns.indexOf("\nexport const ", start + 10);
      return fns.slice(start, next < 0 ? undefined : next);
    };
    for (const name of ["saveCompanyMapFavorite", "rateCompanyMapFavorite", "addCompanyMapComment"]) {
      assert.match(body(name), /favoriteAccess\(/, name);
      assert.match(body(name), /canSeeFavorite\(who\.userId/, name);
    }
    // canManageFavorite refuses anyone who cannot see the favorite, so move and delete are guarded too.
    for (const name of ["moveCompanyMapFavorite", "removeCompanyMapFavorite"]) {
      assert.match(body(name), /favoriteAccess\(/, name);
    }
    for (const name of ["editCompanyMapComment", "removeCompanyMapComment", "thumbCompanyMapComment"]) {
      assert.match(body(name), /commentFavoriteAccess\(/, name);
      assert.match(body(name), /canSeeFavorite\(who\.userId/, name);
    }
    for (const name of ["saveCompanyMapFavorite", "moveCompanyMapFavorite", "removeCompanyMapFavorite"]) {
      assert.match(body(name), /canManageFavorite\(/, name);
    }
    assert.match(body("getCompanyMap"), /readFavorites\(q, who\.shopId, who\.userId, who\.caps\)/);
    assert.match(body("getCompanyMapShareUsers"), /companyMapDataMiddleware/);
  });

  it("keeps the new code and migration free of personal or place names", () => {
    const banned = new RegExp(["lou", "isville"].join("") + "|" + ["nash", "ville"].join(""), "i");
    for (const f of ["migrations/0286_company_map_personal_favorites.sql", "migrations/down/0286_company_map_personal_favorites.sql"]) {
      assert.equal(banned.test(read(f)), false, f);
    }
  });
});

describe("personal favorites under forced row security", () => {
  it("filters reads and guards every write by visibility and share list", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (id serial primary key, shop_id text not null, user_id text, name text not null,
        email text not null default '', role text not null default 'estimator', active boolean not null default true,
        is_test boolean not null default false);
      create table "user" (id text primary key, name text not null, email text not null unique);
    `);
    await db.exec(read("migrations/0262_company_map.sql"));
    await db.exec(read("migrations/0271_company_map_comments.sql"));
    // A favorite saved before 0286 must stay a company favorite.
    await db.exec(`insert into company_map_favorites (shop_id, name, lat, lng, created_by) values ('shop-a', 'Old place', 1, 1, 'u-creator')`);
    const up = read("migrations/0286_company_map_personal_favorites.sql");
    await db.exec(up);
    await db.exec(up);
    await db.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'company_map_fav_rls') then
          create role company_map_fav_rls nologin nosuperuser nobypassrls;
        end if;
      end $$;
      grant usage on schema public to company_map_fav_rls;
      grant select, insert, update, delete on company_map_favorites, company_map_ratings,
        company_map_favorite_comments, company_map_comment_votes, employees to company_map_fav_rls;
      grant select on "user" to company_map_fav_rls;
      grant usage on all sequences in schema public to company_map_fav_rls;
    `);
    const old = await db.query<{ visibility: string; shared_with: string[] }>(
      `select visibility, shared_with from company_map_favorites where name = 'Old place'`,
    );
    assert.equal(old.rows[0]!.visibility, "company");
    assert.deepEqual(old.rows[0]!.shared_with, []);
    await assert.rejects(
      db.query(`update company_map_favorites set visibility = 'secret'`),
      /company_map_fav_visibility_chk/,
    );

    await db.exec(`
      insert into "user" (id, name, email) values ('u-creator', 'Creator', 'creator@example.test'),
        ('u-partner', 'Partner', 'partner@example.test'), ('u-email', 'Email linked', 'email@example.test'),
        ('u-other', 'Other', 'other@example.test'), ('u-b', 'Shop B person', 'b@example.test');
      insert into employees (shop_id, user_id, name, email, active) values
        ('shop-a', 'u-creator', 'Creator', 'creator@example.test', true),
        ('shop-a', 'u-partner', 'Partner', 'partner@example.test', true),
        ('shop-a', null, 'Email linked', 'email@example.test', true),
        ('shop-a', 'u-other', 'Other', 'other@example.test', true),
        ('shop-a', 'u-gone', 'Inactive', 'gone@example.test', false),
        ('shop-b', 'u-b', 'Shop B person', 'b@example.test', true);
    `);

    const q: MapQuery["query"] = async (text, params) => (await db.query(text, params)).rows as never;
    const as = async <T>(shopId: string, userId: string, fn: (query: MapQuery) => Promise<T>): Promise<T> => {
      await db.exec("begin");
      try {
        await db.exec("set local role company_map_fav_rls");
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

    const member = capsFor("estimator");
    const point = { category: "restaurant" as const, address: "", notes: "", lat: 2, lng: 2 };
    await as("shop-a", "u-creator", (m) =>
      insertFavorite(m, "shop-a", { userId: "u-creator", userName: "Creator" }, { ...point, name: "Company diner" }),
    );
    const personalId = await as("shop-a", "u-creator", (m) =>
      insertFavorite(
        m,
        "shop-a",
        { userId: "u-creator", userName: "Creator" },
        { ...point, name: "Shared cafe", visibility: "personal", sharedWith: ["u-partner", "u-partner", "u-creator"] },
      ),
    );
    const soloId = await as("shop-a", "u-creator", (m) =>
      insertFavorite(m, "shop-a", { userId: "u-creator", userName: "Creator" }, { ...point, name: "Solo fuel", category: "fuel", visibility: "personal" }),
    );
    await as("shop-b", "u-b", (m) =>
      insertFavorite(m, "shop-b", { userId: "u-b", userName: "B" }, { ...point, name: "Other shop" }),
    );

    const names = async (shop: string, who: string) =>
      (await as(shop, who, (m) => readFavorites(m, shop, who, member))).map((p) => p.name).sort();

    // Company favorites: everyone in the shop. Personal: creator and shared people.
    assert.deepEqual(await names("shop-a", "u-creator"), ["Company diner", "Old place", "Shared cafe", "Solo fuel"]);
    assert.deepEqual(await names("shop-a", "u-partner"), ["Company diner", "Old place", "Shared cafe"]);
    assert.deepEqual(await names("shop-a", "u-other"), ["Company diner", "Old place"]);
    assert.deepEqual(await names("shop-a", "u-admin"), ["Company diner", "Old place"], "a moderator does not see others' personal favorites");
    assert.deepEqual(await names("shop-b", "u-b"), ["Other shop"], "shop row security still isolates shops");

    // The share list goes back only to the creator, and canManage is right for each person.
    const creatorView = await as("shop-a", "u-creator", (m) => readFavorites(m, "shop-a", "u-creator", member));
    const shared = creatorView.find((p) => p.ref === personalId)!;
    assert.deepEqual(shared.sharedWith, ["u-partner"]);
    assert.equal(shared.visibility, "personal");
    assert.equal(shared.mine, true);
    assert.equal(shared.canManage, true);
    const partnerView = (await as("shop-a", "u-partner", (m) => readFavorites(m, "shop-a", "u-partner", member))).find(
      (p) => p.ref === personalId,
    )!;
    assert.equal(partnerView.sharedWith, undefined);
    assert.equal(partnerView.mine, false);
    assert.equal(partnerView.canManage, false);

    // Access lookups used by the write guards.
    const access = await as("shop-a", "u-other", (m) => favoriteAccess(m, "shop-a", personalId));
    assert.ok(access);
    assert.equal(canSeeFavorite("u-other", access!), false);
    assert.equal(canSeeFavorite("u-partner", access!), true);
    assert.equal(canManageFavorite(capsFor("admin"), "u-admin", access!), false);
    assert.equal(await as("shop-b", "u-b", (m) => favoriteAccess(m, "shop-b", personalId)), null, "another shop cannot reach it by id");

    // Comments: a comment on a personal favorite carries that favorite's access.
    const commentId = await as("shop-a", "u-partner", (m) =>
      insertComment(m, "shop-a", { userId: "u-partner", userName: "Partner" }, personalId, "Good coffee"),
    );
    assert.ok(commentId);
    const cAccess = await as("shop-a", "u-other", (m) => commentFavoriteAccess(m, "shop-a", commentId!));
    assert.equal(cAccess?.author, "u-partner");
    assert.equal(canSeeFavorite("u-other", cAccess!), false);
    assert.equal(canSeeFavorite("u-creator", cAccess!), true);

    // Ratings and comments of a hidden favorite never reach another person through the read.
    await as("shop-a", "u-partner", (m) => upsertRating(m, "shop-a", { userId: "u-partner", userName: "Partner" }, personalId, 5, ""));
    const otherRows = await as("shop-a", "u-other", (m) => readFavorites(m, "shop-a", "u-other", member));
    assert.equal(otherRows.some((p) => p.ref === personalId || p.ref === soloId), false);
    assert.equal(JSON.stringify(otherRows).includes("Good coffee"), false);

    // Creator changes sharing: add the email-linked person, remove the partner.
    const users = await as("shop-a", "u-creator", (m) => readShareUsers(m, "shop-a", "u-creator"));
    assert.deepEqual(users.map((u) => u.id).sort(), ["u-email", "u-other", "u-partner"]);
    const kept = keepShopShares(normalizeSharedWith(["u-email", "u-b", "u-nobody"], "u-creator"), users);
    assert.deepEqual(kept, ["u-email"], "people outside the shop or without a login are dropped");
    await as("shop-a", "u-creator", (m) =>
      updateFavorite(
        m,
        "shop-a",
        "u-creator",
        personalId,
        { ...point, name: "Shared cafe" },
        { visibility: "personal", sharedWith: kept },
      ),
    );
    assert.deepEqual(await names("shop-a", "u-partner"), ["Company diner", "Old place"]);
    assert.deepEqual(await names("shop-a", "u-email"), ["Company diner", "Old place", "Shared cafe"]);

    // An edit that does not pass sharing leaves visibility and shares alone.
    await as("shop-a", "u-creator", (m) => updateFavorite(m, "shop-a", "u-creator", personalId, { ...point, name: "Shared cafe 2" }));
    assert.deepEqual(await names("shop-a", "u-email"), ["Company diner", "Old place", "Shared cafe 2"]);

    // Switching to company shows it to everyone and clears the share list.
    await as("shop-a", "u-creator", (m) =>
      updateFavorite(m, "shop-a", "u-creator", personalId, { ...point, name: "Shared cafe 2" }, { visibility: "company", sharedWith: ["u-email"] }),
    );
    assert.deepEqual(await names("shop-a", "u-other"), ["Company diner", "Old place", "Shared cafe 2"]);
    const stored = await db.query<{ shared_with: string[] }>(`select shared_with from company_map_favorites where id = $1`, [personalId]);
    assert.deepEqual(stored.rows[0]!.shared_with, []);

    // Move and delete still work for the creator's own solo favorite.
    assert.equal(await as("shop-a", "u-creator", (m) => moveFavorite(m, "shop-a", "u-creator", soloId, { lat: 3, lng: 3 })), true);
    assert.equal(await as("shop-a", "u-creator", (m) => deleteFavorite(m, "shop-a", soloId)), true);

    // The down path removes both columns.
    await db.exec(read("migrations/down/0286_company_map_personal_favorites.sql"));
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'company_map_favorites' and column_name in ('visibility', 'shared_with')`,
    );
    assert.equal(cols.rows.length, 0);
    await db.close();
  });
});
