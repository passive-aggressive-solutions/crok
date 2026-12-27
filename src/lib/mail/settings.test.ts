import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  MailSettingsError,
  checkAddressAllowed,
  claimDomain,
  countHostedAccounts,
  ensureMailTables,
  isCrokSubdomain,
  isMailAdmin,
  isPrivateAddress,
  loadSettings,
  loadUserAccount,
  markDomainVerified,
  normalizeSettings,
  saveSettings,
  saveUserAccount,
  type Query,
  type Sealer,
} from "./settings-core.ts";
import { openSecret, sealSecret } from "./vault.server.ts";
import { messageId, parseMessageId } from "./adapters/imap.server.ts";
import { googleAuthorizeUrl, microsoftAuthorizeUrl } from "./oauth.ts";
import { applyMailTables } from "./apply-mail-tables.ts";

const KEY = randomBytes(32).toString("base64");
const sealer: Sealer = { seal: (p, c) => sealSecret(p, KEY, c), open: (s, c) => openSecret(s, KEY, c) };
const BASE = "crok.us.com";
let n = 0;
const deps = { sealer, hostedBase: BASE, newToken: () => `crok-verify=t${++n}` };
const admin = (shopId: string) => ({ shopId, userId: `admin-${shopId}`, isAdmin: true });
const imapInput = {
  mode: "imap" as const,
  config: { imapHost: "imap.acme.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.acme.com", smtpPort: 587, smtpSecurity: "starttls", domain: "acme.com" },
};

let q: Query;
let db: PGlite | undefined;
beforeEach(async () => {
  if (!db) {
    const pg = new PGlite();
    db = pg;
    q = async <T,>(text: string, params: unknown[]) => (await pg.query(text, params)).rows as T[];
    await applyMailTables((sql) => pg.exec(sql));
    await ensureMailTables(q);
  }
  await db.exec("truncate mail_settings, mail_user_accounts, mail_domain_claims");
});

describe("mail settings: admin only", () => {
  it("refuses non-admins and saves for admins", async () => {
    await assert.rejects(saveSettings(q, { shopId: "A", userId: "u", isAdmin: false }, imapInput, deps), (e: unknown) => e instanceof MailSettingsError && e.status === 403);
    assert.deepEqual(await loadSettings(q, "A", BASE), { mode: "off" });
    await saveSettings(q, admin("A"), imapInput, deps);
    const s = await loadSettings(q, "A", BASE);
    assert.equal(s.mode, "imap");
    assert.equal(s.mode === "imap" && s.config.smtpSecurity, "starttls");
  });

  it("isMailAdmin: owner/admin/it_admin/developer only", () => {
    const base = { isOwner: false, isDeveloper: false };
    assert.equal(isMailAdmin({ ...base, role: "estimator" }), false);
    assert.equal(isMailAdmin({ ...base, role: "viewer" }), false);
    assert.equal(isMailAdmin({ ...base, role: "IT_admin" }), true);
    assert.equal(isMailAdmin({ ...base, role: "admin" }), true);
    assert.equal(isMailAdmin({ isOwner: true, isDeveloper: false, role: "" }), true);
  });
});

describe("mail settings: tenant isolation", () => {
  it("each company sees only its own settings and accounts", async () => {
    await saveSettings(q, admin("A"), imapInput, deps);
    await saveSettings(q, admin("B"), { mode: "crok", config: { domain: "beta.crok.us.com" } }, deps);
    assert.equal((await loadSettings(q, "A", BASE)).mode, "imap");
    assert.equal((await loadSettings(q, "B", BASE)).mode, "crok");
    assert.equal((await loadSettings(q, "C", BASE)).mode, "off");
    await saveUserAccount(q, sealer, "A", "u1", { mode: "imap", address: "u1@acme.com", login: "u1@acme.com", secret: "pw-A", provisioned: false });
    assert.equal((await loadUserAccount(q, sealer, "A", "u1"))?.secret, "pw-A");
    assert.equal(await loadUserAccount(q, sealer, "B", "u1"), null);
  });

  it("a sealed credential copied to another company/user will not open", async () => {
    await saveUserAccount(q, sealer, "A", "u1", { mode: "imap", address: "a@acme.com", login: "a", secret: "pw", provisioned: false });
    await db!.query(
      `insert into mail_user_accounts (shop_id, user_id, mode, address, login, secret_enc) select 'B', 'u1', mode, address, login, secret_enc from mail_user_accounts where shop_id = 'A'`,
    );
    await assert.rejects(loadUserAccount(q, sealer, "B", "u1"));
  });

  it("a mail domain can be claimed by only one company", async () => {
    await saveSettings(q, admin("A"), { mode: "crok", config: { domain: "acme.crok.us.com" } }, deps);
    await assert.rejects(saveSettings(q, admin("B"), { mode: "crok", config: { domain: "acme.crok.us.com" } }, deps), /another company/);
    await assert.rejects(saveSettings(q, admin("B"), { mode: "crok", config: { domain: "crok.us.com" } }, deps), /subdomain/);
  });

  it("CROK subdomains verify on claim; custom domains wait for the TXT record", async () => {
    const sub = await claimDomain(q, "A", "acme.crok.us.com", BASE, () => "crok-verify=x");
    assert.deepEqual(sub, { verified: true, token: "crok-verify=x", crokSubdomain: true });
    const own = await claimDomain(q, "B", "beta.com", BASE, () => "crok-verify=y");
    assert.equal(own.verified, false);
    await markDomainVerified(q, "A", "beta.com"); // wrong shop: no effect
    assert.equal((await claimDomain(q, "B", "beta.com", BASE, () => "z")).verified, false);
    await markDomainVerified(q, "B", "beta.com");
    assert.equal((await claimDomain(q, "B", "beta.com", BASE, () => "z")).verified, true);
    assert.equal(isCrokSubdomain("a.b.crok.us.com", BASE), false);
  });

  it("switching provider disconnects that company's mailboxes only", async () => {
    await saveSettings(q, admin("A"), imapInput, deps);
    await saveSettings(q, admin("B"), imapInput, deps);
    for (const shop of ["A", "B"])
      await saveUserAccount(q, sealer, shop, "u1", { mode: "imap", address: "u1@acme.com", login: "u1", secret: "x", provisioned: false });
    await saveSettings(q, admin("A"), { mode: "off" }, deps);
    assert.equal(await loadUserAccount(q, sealer, "A", "u1"), null);
    assert.ok(await loadUserAccount(q, sealer, "B", "u1"));
  });

  it("counts hosted seats per company", async () => {
    await saveUserAccount(q, sealer, "A", "u1", { mode: "crok", address: "a@x.crok.us.com", login: "a", secret: "s", provisioned: true });
    await saveUserAccount(q, sealer, "B", "u1", { mode: "crok", address: "b@y.crok.us.com", login: "b", secret: "s", provisioned: true });
    assert.equal(await countHostedAccounts(q, "A"), 1);
  });
});

describe("mail settings: secrets and validation", () => {
  it("client secrets are sealed, never returned, and kept when left blank", async () => {
    const ms = { mode: "microsoft365" as const, config: { tenantId: "acme.onmicrosoft.com", clientId: "0f5b3a4e-1111-2222-3333-444455556666", domain: "acme.com" } };
    await saveSettings(q, admin("A"), { ...ms, secrets: { clientSecret: "TOP-SECRET" } }, deps);
    const raw = await q<{ secrets_enc: string }>(`select secrets_enc from mail_settings where shop_id = 'A'`, []);
    assert.doesNotMatch(raw[0].secrets_enc, /TOP-SECRET/);
    const view = await loadSettings(q, "A", BASE);
    assert.equal(JSON.stringify(view).includes("TOP-SECRET"), false);
    assert.equal(view.mode === "microsoft365" && view.hasClientSecret, true);
    await saveSettings(q, admin("A"), ms, deps);
    const kept = await q<{ secrets_enc: string }>(`select secrets_enc from mail_settings where shop_id = 'A'`, []);
    assert.equal(JSON.parse(openSecret(kept[0].secrets_enc, KEY, "settings:A")).clientSecret, "TOP-SECRET");
  });

  it("validates per mode", () => {
    assert.throws(() => normalizeSettings({ mode: "imap", config: { ...imapInput.config, imapHost: "localhost" } }, BASE), /public host/);
    assert.throws(() => normalizeSettings({ mode: "imap", config: { ...imapInput.config, smtpPort: 25 } }, BASE), /submission port/);
    assert.throws(() => normalizeSettings({ mode: "google", config: { clientId: "nope", domain: "a.com" } }, BASE), /client ID/);
    assert.throws(() => normalizeSettings({ mode: "crok", config: { domain: "x.crok.us.com", seats: 0 } }, BASE), /Mailboxes/);
    assert.equal(normalizeSettings({ mode: "crok", config: { domain: "X.Crok.US.com" } }, BASE).config.domain === "x.crok.us.com", true);
    assert.throws(() => checkAddressAllowed("bob@evil.com", "acme.com"), /@acme.com/);
    checkAddressAllowed("bob@acme.com", "acme.com");
    checkAddressAllowed("bob@anything.com", "");
  });

  it("SSRF guard blocks private and metadata addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", ["192", "168", "15", "211"].join("."), "172.20.0.1", "169.254.169.254", ["100", "64.0.1"].join("."), "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"])
      assert.equal(isPrivateAddress(ip), true, ip);
    for (const ip of ["8.8.8.8", "40.99.10.2", "2606:4700::1111"]) assert.equal(isPrivateAddress(ip), false, ip);
  });
});

describe("imap ids and oauth scaffold", () => {
  it("round-trips IMAP message ids with odd folder names", () => {
    const id = messageId("Projects/2026:Q4 Bids", 42);
    assert.deepEqual(parseMessageId(id), { path: "Projects/2026:Q4 Bids", uid: 42 });
    assert.throws(() => parseMessageId("INBOX:0"));
  });
  it("builds provider authorize URLs with PKCE and the right scopes", () => {
    const ms = new URL(microsoftAuthorizeUrl({ tenantId: "t", clientId: "c", redirectUri: "https://x/cb", state: "s", codeChallenge: "cc", api: "graph" }));
    assert.equal(ms.hostname, "login.microsoftonline.com");
    assert.match(ms.searchParams.get("scope") ?? "", /Mail\.Send/);
    assert.equal(ms.searchParams.get("code_challenge_method"), "S256");
    const g = new URL(googleAuthorizeUrl({ clientId: "c", redirectUri: "https://x/cb", state: "s", codeChallenge: "cc", domain: "acme.com" }));
    assert.equal(g.searchParams.get("hd"), "acme.com");
    assert.equal(g.searchParams.get("access_type"), "offline");
  });
});
