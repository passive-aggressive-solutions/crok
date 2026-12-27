/**
 * Row security on the mail tables (0279). Every check runs as a role that
 * cannot bypass row security, the way crok_app does, with the same session
 * settings the app sets (mail-scope.ts). A person sees only their own mailbox
 * link. The business owner, an admin, and the software owner are people too:
 * they get zero rows of anyone else's.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { applyMailTables } from "./apply-mail-tables.ts";
import { MAIL_SCOPE_SQL, mailScopeParams, type MailScope } from "./mail-scope.ts";
import {
  MailSettingsError,
  claimDomain,
  countHostedAccounts,
  deleteUserAccount,
  loadSettings,
  loadUserAccount,
  saveSettings,
  saveUserAccount,
  takePending,
  savePending,
  type Query,
  type Sealer,
} from "./settings-core.ts";
import { openSecret, sealSecret } from "./vault.server.ts";

const root = new URL("../../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");
const KEY = randomBytes(32).toString("base64");
const sealer: Sealer = { seal: (p, c) => sealSecret(p, KEY, c), open: (s, c) => openSecret(s, KEY, c) };
const BASE = "crok.us.com";
const TABLES = ["mail_settings", "mail_user_accounts", "mail_oauth_pending", "mail_domain_claims"];

let pg: PGlite;
/** Superuser: seeding only. */
let su: Query;

/** One statement per transaction as the non-bypass app role, scoped like mail-scope.ts. */
function as(scope: MailScope | null): Query {
  return async <T,>(text: string, params: unknown[]) =>
    pg.transaction(async (tx) => {
      await tx.query("set local role mail_app");
      if (scope) await tx.query(MAIL_SCOPE_SQL, mailScopeParams(scope, true));
      return (await tx.query(text, params)).rows as T[];
    });
}

const DOUG = { shopId: "shop-a", userId: "doug" }; // the software owner is just a person here
const ANN = { shopId: "shop-a", userId: "ann" }; // business owner role
const BOB = { shopId: "shop-a", userId: "bob" };
const ZED = { shopId: "shop-b", userId: "zed" };

async function seed() {
  await su("truncate " + TABLES.join(", "), []);
  for (const shop of ["shop-a", "shop-b"])
    await su("insert into mail_settings (shop_id, mode, config) values ($1, 'imap', $2)", [
      shop,
      JSON.stringify({ imapHost: "imap.acme.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.acme.com", smtpPort: 465, smtpSecurity: "tls", domain: "", loginWith: "email" }),
    ]);
  for (const who of [DOUG, BOB, ZED])
    await saveUserAccount(su, sealer, who.shopId, who.userId, { mode: "imap", address: who.userId + "@acme.com", login: who.userId, secret: "pw-" + who.userId, provisioned: false });
}

before(async () => {
  pg = new PGlite();
  su = async <T,>(text: string, params: unknown[]) => (await pg.query(text, params)).rows as T[];
  await applyMailTables((sql) => pg.exec(sql));
  await pg.exec(read("migrations/0279_mail_row_security.sql"));
  await pg.exec("create role mail_app nosuperuser nobypassrls; grant select, insert, update, delete on " + TABLES.join(", ") + " to mail_app;");
});
after(async () => {
  await pg.close();
});

describe("mail row security (0279)", () => {
  it("is on and forced for all four mail tables", async () => {
    const rows = await su<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "select relname, relrowsecurity, relforcerowsecurity from pg_class where relname = any($1) order by relname",
      [TABLES],
    );
    assert.equal(rows.length, 4);
    for (const r of rows) assert.ok(r.relrowsecurity && r.relforcerowsecurity, r.relname);
  });

  it("the owner of the rows gets theirs", async () => {
    await seed();
    const mine = await loadUserAccount(as(DOUG), sealer, DOUG.shopId, DOUG.userId);
    assert.equal(mine?.address, "doug@acme.com");
    assert.equal(mine?.secret, "pw-doug");
    const all = await as(DOUG)("select user_id from mail_user_accounts", []);
    assert.deepEqual(all, [{ user_id: "doug" }]);
  });

  it("another person in the same company gets zero rows", async () => {
    await seed();
    assert.equal(await loadUserAccount(as(BOB), sealer, DOUG.shopId, DOUG.userId), null);
    assert.deepEqual(await as(BOB)("select user_id from mail_user_accounts where user_id = 'doug'", []), []);
  });

  it("the business owner (owner role) gets zero rows of anyone else", async () => {
    await seed();
    assert.equal(await loadUserAccount(as(ANN), sealer, DOUG.shopId, DOUG.userId), null);
    assert.deepEqual(await as(ANN)("select user_id from mail_user_accounts", []), []);
    // and cannot overwrite or delete someone else's link
    await as(ANN)("update mail_user_accounts set login = 'x' where user_id = 'doug'", []);
    assert.equal(await deleteUserAccount(as(ANN), DOUG.shopId, DOUG.userId), null);
    assert.equal((await loadUserAccount(as(DOUG), sealer, DOUG.shopId, DOUG.userId))?.login, "doug");
    await assert.rejects(
      saveUserAccount(as(ANN), sealer, DOUG.shopId, DOUG.userId, { mode: "imap", address: "evil@acme.com", login: "evil", secret: "x", provisioned: false }),
    );
  });

  it("another company gets zero rows, and no settings means zero rows", async () => {
    await seed();
    assert.deepEqual(await as(ZED)("select user_id from mail_user_accounts where shop_id = 'shop-a'", []), []);
    assert.deepEqual(await as(ZED)("select shop_id from mail_settings", []), [{ shop_id: "shop-b" }]);
    assert.deepEqual(await as(null)("select user_id from mail_user_accounts", []), []);
    assert.deepEqual(await as(null)("select shop_id from mail_settings", []), []);
    await assert.rejects(as(null)("insert into mail_settings (shop_id, mode) values ('shop-c', 'off')", []));
    const s = await loadSettings(as({ shopId: "shop-b", userId: "" }), "shop-a", BASE);
    assert.equal(s.mode, "off", "a company cannot load another company's settings");
  });

  it("company-wide scope: seat count and the admin's mode change stay inside the company", async () => {
    await seed();
    await su("update mail_user_accounts set mode = 'crok', provisioned = true", []);
    assert.equal(await countHostedAccounts(as({ ...ANN, wide: true }), "shop-a"), 2);
    assert.equal(await countHostedAccounts(as({ ...ANN, wide: true }), "shop-b"), 0, "wide never crosses companies");
    assert.equal(await countHostedAccounts(as(ANN), "shop-a"), 0, "without wide, only your own");
    await su("update mail_user_accounts set mode = 'imap', provisioned = false", []);
    await saveSettings(as({ ...ANN, wide: true }), { ...ANN, isAdmin: true }, { mode: "off" }, { sealer, hostedBase: BASE, newToken: () => "t" });
    const left = await su<{ user_id: string }>("select user_id from mail_user_accounts order by user_id", []);
    assert.deepEqual(left, [{ user_id: "zed" }], "only shop-a links were forgotten");
  });

  it("sign-in-in-progress rows are personal too", async () => {
    await seed();
    const exp = Date.now() + 60_000;
    await savePending(as(DOUG), sealer, { nonce: "n1", shopId: DOUG.shopId, userId: DOUG.userId, provider: "microsoft", verifier: "v", expiresAt: exp });
    assert.equal(await takePending(as(BOB), sealer, { nonce: "n1", shopId: DOUG.shopId, userId: DOUG.userId, provider: "microsoft" }), null);
    assert.equal(await takePending(as(DOUG), sealer, { nonce: "n1", shopId: DOUG.shopId, userId: DOUG.userId, provider: "microsoft" }), "v");
  });

  it("a domain another company claimed is still refused", async () => {
    await seed();
    await claimDomain(as({ ...ANN, wide: true }), "shop-a", "acme.com", BASE, () => "t1");
    await assert.rejects(
      claimDomain(as({ ...ZED, wide: true }), "shop-b", "acme.com", BASE, () => "t2"),
      (e: unknown) => e instanceof MailSettingsError && e.status === 409,
    );
  });
});

describe("every mail query path sets the scope", () => {
  it("service.server.ts and mail.ts open the mail tables only through db(scope)", () => {
    const service = read("src/lib/mail/service.server.ts");
    const fns = read("src/lib/mail.ts");
    assert.doesNotMatch(service, /\bdb\(\s*\)/);
    assert.doesNotMatch(fns, /\bs\.db\(\s*\)/);
    assert.match(service, /return mailScopedQuery\(scope\);/);
    // The only raw SQL in these two files is not on a mail table.
    for (const src of [service, fns]) assert.doesNotMatch(src, /\b(from|into|update)\s+mail_(settings|user_accounts|oauth_pending|domain_claims)\b/i);
  });

  it("the company archive opens its transaction with the company-wide mail scope", () => {
    assert.match(read("src/lib/company-archive-core.ts"), /set_config\('crok\.mail_scope', 'shop', true\)/);
  });
});
