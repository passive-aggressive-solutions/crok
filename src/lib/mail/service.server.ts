import { randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { getSql } from "@/lib/db";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import type { MailAdapter } from "./adapter";
import { createMailbox, ensureDomain, type AdminConfig } from "./admin";
import { deleteRoutingRule, ensureRoutingRule, readRoutingConfig } from "./cf-routing";
import { JmapAdapter } from "./adapters/jmap";
import { GraphAdapter } from "./adapters/graph";
import {
  MsAuthError,
  MsTokenProvider,
  STATE_TTL_MS,
  authorizeUrl,
  exchangeCode,
  newNonce,
  newPkce,
  signState,
  tenantAllowed,
  verifyState,
  type MsAppConfig,
  type MsTokens,
} from "./ms-oauth.server";
import { mailboxLocalPart, uniqueLocalPart } from "./compose";
import { accessHeaders, hostedProblem, mailConfigProblem, readMailConfig, type MailConfig } from "./config";
import {
  MODE_READY,
  MailSettingsError,
  checkAddressAllowed,
  countHostedAccounts,
  deleteUserAccount,
  ensureMailTables,
  isMailAdmin,
  loadSettings,
  loadUserAccount,
  markDomainVerified,
  readClientSecret,
  savePending,
  takePending,
  saveUserAccount,
  type MailSettings,
  type Query,
  type Sealer,
  type UserAccount,
} from "./settings-core";
import { allowSelfSignedFor, allowsLanHost } from "./providers";
import { assertBridgeHost, assertPublicHost, labInsecure } from "./host-check";
import { openSecret, randomMailboxSecret, sealSecret } from "./vault.server";
import { pinProblem, type BridgePin } from "./tls-pin";
import { fetchServerCertificate } from "./tls-pin.server";
import { mailScopedQuery } from "./mail-scope.server";
import type { MailScope } from "./mail-scope";

// Host checks live in host-check.ts so the save path and tests share them.
export { assertBridgeHost, assertPublicHost, assertSavedMailHosts, labInsecure } from "./host-check";

/**
 * Server-only glue: resolves the caller's company (shop) and admin flag from
 * the verified user id, loads that company's mail settings, and builds the
 * matching adapter. Nothing here accepts a user or shop id from the browser.
 */

export function mailConfig(): MailConfig {
  return readMailConfig(process.env);
}

export class MailOff extends Error {
  constructor(reason: string) {
    super(reason === "disabled" ? "CROK Mail is not switched on yet." : `CROK Mail is not configured: ${reason}`);
  }
}

export function requireMail(): MailConfig {
  const c = mailConfig();
  const problem = mailConfigProblem(c);
  if (problem) throw new MailOff(problem);
  return c;
}

let ready: Promise<void> | null = null;
/**
 * The mail tables for one person (and company). Row security (0279) shows a
 * person only their own mailbox link; `wide` is for the company-wide admin
 * steps listed in mail-scope.ts.
 */
export async function db(scope: MailScope): Promise<Query> {
  const sql = await getSql();
  const q: Query = (text, params) => sql.query(text, params);
  // The tables come from migration 0140; this only checks they are there.
  ready ??= ensureMailTables(q).catch((e) => {
    ready = null;
    throw e;
  });
  await ready;
  return mailScopedQuery(scope);
}

export function sealer(c: MailConfig): Sealer {
  return { seal: (p, ctx) => sealSecret(p, c.key, ctx), open: (s, ctx) => openSecret(s, c.key, ctx) };
}

export type Caller = { userId: string; shopId: string; isAdmin: boolean };

export async function caller(userId: string): Promise<Caller> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  return { userId, shopId, isAdmin: isMailAdmin(me) };
}

export async function companySettings(c: MailConfig, shopId: string): Promise<MailSettings> {
  return loadSettings(await db({ shopId, userId: "" }), shopId, c.hostedBase);
}

function adminCfg(c: MailConfig): AdminConfig | null {
  if (hostedProblem(c) || !c.adminUser || !c.adminSecret) return null;
  return { baseUrl: c.jmapUrl, user: c.adminUser, secret: c.adminSecret, headers: accessHeaders(c) };
}

export function canProvision(c: MailConfig, s: MailSettings): boolean {
  return s.mode === "crok" && s.domainStatus.verified && !!adminCfg(c);
}

/** Build the adapter for a stored per-user account under the company's current mode. */
export async function adapterFor(
  c: MailConfig,
  s: MailSettings,
  a: { login: string; secret: string },
  owner?: { shopId: string; userId: string },
): Promise<MailAdapter> {
  switch (s.mode) {
    case "crok": {
      const hp = hostedProblem(c);
      if (hp) throw new Error(hp);
      return new JmapAdapter({ baseUrl: c.jmapUrl, username: a.login, secret: a.secret, headers: accessHeaders(c) });
    }
    case "imap": {
      const bridge = allowsLanHost(s.config.provider);
      const checkHost = bridge ? assertBridgeHost : assertPublicHost;
      await Promise.all([checkHost(s.config.imapHost), checkHost(s.config.smtpHost)]);
      // A bridge (Proton Mail Bridge) connects only to its pinned certificate. No pin, no connection.
      const problem = bridge ? pinProblem(s.config) : null;
      if (problem) throw new Error(problem);
      const { ImapAdapter } = await import("./adapters/imap.server");
      return new ImapAdapter({
        imap: { host: s.config.imapHost, port: s.config.imapPort, security: s.config.imapSecurity },
        smtp: { host: s.config.smtpHost, port: s.config.smtpPort, security: s.config.smtpSecurity },
        auth: { user: a.login, pass: a.secret },
        // Self-signed is accepted only for a bridge provider (Proton Mail Bridge) or the lab switch.
        allowSelfSigned: allowSelfSignedFor(s.config.provider, labInsecure()),
        ...(bridge && s.config.tlsPin ? { pin: { imap: s.config.tlsPin.imap, smtp: s.config.tlsPin.smtp } } : {}),
      });
    }
    case "microsoft365": {
      if (!owner) throw new Error("Use Sign in with Microsoft to connect.");
      const q = await db(owner);
      const app = await msApp(c, owner.shopId, s, "");
      const tokens = JSON.parse(a.secret) as MsTokens;
      const provider = new MsTokenProvider({
        tokens,
        app,
        fetch: (i, init) => fetch(i, init),
        // Entra rotates refresh tokens: persist the newest pair, sealed to this user + company.
        save: (t) =>
          saveUserAccount(q, sealer(c), owner.shopId, owner.userId, {
            mode: "microsoft365",
            address: a.login,
            login: a.login,
            secret: JSON.stringify(t),
            provisioned: false,
          }),
        onRevoked: async () => void (await deleteUserAccount(q, owner.shopId, owner.userId)),
      });
      return new GraphAdapter({ token: (force) => provider.token(force), baseUrl: labOverride("MAIL_LAB_GRAPH_BASE") });
    }
    case "google":
      throw new Error("Sign-in with Google mail is coming soon. Ask your admin about the IMAP option meanwhile.");
    default:
      throw new MailOff("disabled");
  }
}

export async function userMail(userId: string): Promise<{ adapter: MailAdapter; account: UserAccount; settings: MailSettings }> {
  const c = requireMail();
  const who = await caller(userId);
  const q = await db(who);
  const settings = await loadSettings(q, who.shopId, c.hostedBase);
  if (settings.mode === "off") throw new Error("Mail is off for your company.");
  const account = await loadUserAccount(q, sealer(c), who.shopId, userId);
  if (!account || account.mode !== settings.mode) throw new Error("No mailbox is connected to your CROK account yet.");
  return { adapter: await adapterFor(c, settings, account, { shopId: who.shopId, userId }), account, settings };
}

export async function connectFor(userId: string, input: { address: string; login?: string; secret: string }): Promise<string> {
  const c = requireMail();
  const who = await caller(userId);
  const q = await db(who);
  const s = await loadSettings(q, who.shopId, c.hostedBase);
  if (s.mode === "off") throw new Error("Mail is off for your company.");
  if (!MODE_READY[s.mode]) throw new Error("That mail provider is coming soon.");
  if (s.mode === "microsoft365") throw new Error("Use Sign in with Microsoft to connect.");
  const address = input.address.trim().toLowerCase();
  checkAddressAllowed(address, s.mode === "imap" ? s.config.domain : s.mode === "crok" ? s.config.domain : "");
  const login = s.mode === "imap" && s.config.loginWith === "custom" ? (input.login ?? "").trim() : address;
  if (!login) throw new Error("Enter your mail username.");
  const adapter = await adapterFor(c, s, { login, secret: input.secret });
  await adapter.verify();
  await saveUserAccount(q, sealer(c), who.shopId, userId, { mode: s.mode, address, login, secret: input.secret, provisioned: false });
  return address;
}

/** Create a hosted Stalwart mailbox for the caller in their company's verified domain. */
export async function provisionFor(userId: string): Promise<string> {
  const c = requireMail();
  const admin = adminCfg(c);
  if (!admin) throw new Error("Mailbox creation is not set up on this install.");
  const who = await caller(userId);
  const q = await db(who);
  const s = await loadSettings(q, who.shopId, c.hostedBase);
  if (s.mode !== "crok") throw new Error("Your company does not use CROK-hosted mail.");
  if (!s.domainStatus.verified) throw new Error(`${s.config.domain} is not verified yet; ask your admin.`);
  const existing = await loadUserAccount(q, sealer(c), who.shopId, userId);
  if (existing && existing.mode === "crok") {
    await ensureRoutingRule(readRoutingConfig(process.env), existing.address);
    return existing.address;
  }
  if ((await countHostedAccounts(await db({ ...who, wide: true }), who.shopId)) >= s.config.seats)
    throw new Error(`Your company has used all ${s.config.seats} mailboxes. Ask your admin to raise the limit.`);
  const users = await q<{ name: string | null; email: string | null }>(`select name, email from "user" where id = $1`, [userId]);
  // Local dev has no auth user row; MAIL_LAB_DEV_NAME stands in (only when MAIL_LAB_INSECURE is set).
  const person: { name?: string | null; email?: string | null } = users[0] ?? (labInsecure() ? { name: process.env.MAIL_LAB_DEV_NAME ?? null, email: null } : {});
  const base = mailboxLocalPart(person, s.config.addressScheme);
  if (!base) throw new Error("CROK could not find your name or sign-in email to name your mailbox; ask your admin.");
  // The provisioner only ever creates accounts in this company's own claimed + verified domain.
  const domainId = await ensureDomain(admin, s.config.domain);
  const taken = new Set<string>();
  for (let tries = 0; tries < 20; tries++) {
    const local = uniqueLocalPart(base, taken);
    const secret = randomMailboxSecret();
    const res = await createMailbox(admin, {
      domainId,
      localPart: local,
      displayName: (person.name ?? local).slice(0, 120),
      secret,
      quotaBytes: s.config.quotaGb * 1024 ** 3,
    });
    if (res.ok) {
      const address = `${local}@${s.config.domain}`;
      await saveUserAccount(q, sealer(c), who.shopId, userId, { mode: "crok", address, login: address, secret, provisioned: true });
      // Best effort: subdomains need a literal Email Routing rule per mailbox (never throws).
      await ensureRoutingRule(readRoutingConfig(process.env), address);
      return address;
    }
    if (!res.taken) throw new Error(`The mail server would not create the mailbox (${res.reason}).`);
    taken.add(local);
  }
  throw new Error("Could not find a free mailbox name.");
}

/**
 * Read the certificates the company's Bridge presents on its IMAP and SMTP
 * ports right now. No sign-in is sent. Used on save (first pin) and by
 * Re-pin certificate.
 */
export async function readBridgePin(
  cfg: { imapHost: string; imapPort: number; imapSecurity: "tls" | "starttls"; smtpHost: string; smtpPort: number; smtpSecurity: "tls" | "starttls"; provider?: string },
  userId: string,
): Promise<BridgePin> {
  if (!allowsLanHost(cfg.provider)) throw new Error("Only a Proton Mail Bridge connection is pinned.");
  await Promise.all([assertBridgeHost(cfg.imapHost), assertBridgeHost(cfg.smtpHost)]);
  const failed = () => new Error("CROK could not read Proton Mail Bridge's certificate. Check that Bridge is running and reachable from CROK, then save again.");
  const [imap, smtp] = await Promise.all([
    fetchServerCertificate({ host: cfg.imapHost, port: cfg.imapPort, security: cfg.imapSecurity }, "imap").catch(() => {
      throw failed();
    }),
    fetchServerCertificate({ host: cfg.smtpHost, port: cfg.smtpPort, security: cfg.smtpSecurity }, "smtp").catch(() => {
      throw failed();
    }),
  ]);
  return { imap, smtp, pinnedAt: new Date().toISOString(), pinnedBy: userId };
}

export function newVerifyToken(): string {
  return `crok-verify=${randomBytes(16).toString("hex")}`;
}

/** Custom domain: look for TXT _crok-verify.<domain> = token. */
export async function verifyDomainFor(userId: string): Promise<boolean> {
  const c = requireMail();
  const who = await caller(userId);
  if (!who.isAdmin) throw new MailSettingsError("Only a company admin can verify the mail domain.", 403);
  const q = await db(who);
  const s = await loadSettings(q, who.shopId, c.hostedBase);
  if (s.mode !== "crok") throw new Error("Pick CROK-hosted mail first.");
  if (s.domainStatus.verified) return true;
  const recs = await resolveTxt(`_crok-verify.${s.config.domain}`).catch(() => [] as string[][]);
  const ok = recs.some((r) => r.join("") === s.domainStatus.token);
  if (ok) await markDomainVerified(q, who.shopId, s.config.domain);
  return ok;
}

/** Lab-only URL overrides (mock Entra / Graph for local screenshots); ignored unless MAIL_LAB_INSECURE is set. */
function labOverride(name: string): string | undefined {
  return labInsecure() ? process.env[name] || undefined : undefined;
}

export const MS_CALLBACK_PATH = "/api/mail-oauth/microsoft/callback";

/** Public base for the redirect URI: MAIL_PUBLIC_URL when set (must match Entra exactly), else the request origin. */
export function redirectUriFor(origin: string): string {
  const base = (process.env.MAIL_PUBLIC_URL || origin).replace(/\/+$/, "");
  return `${base}${MS_CALLBACK_PATH}`;
}

async function msApp(c: MailConfig, shopId: string, s: MailSettings, redirectUri: string): Promise<MsAppConfig> {
  if (s.mode !== "microsoft365") throw new Error("Your company does not use Microsoft 365 mail.");
  const clientSecret = await readClientSecret(await db({ shopId, userId: "" }), sealer(c), shopId);
  if (!clientSecret) throw new Error("Your admin has not saved the Microsoft app's client secret yet.");
  return { tenantId: s.config.tenantId, clientId: s.config.clientId, clientSecret, redirectUri, loginBase: labOverride("MAIL_LAB_MS_LOGIN_BASE") };
}

/** Step 1: returns the Entra authorize URL for this user + company. */
export async function startMicrosoftFor(userId: string, origin: string, loginHint?: string): Promise<string> {
  const c = requireMail();
  const who = await caller(userId);
  const q = await db(who);
  const s = await loadSettings(q, who.shopId, c.hostedBase);
  const app = await msApp(c, who.shopId, s, redirectUriFor(origin));
  const nonce = newNonce();
  const { verifier, challenge } = newPkce();
  const exp = Date.now() + STATE_TTL_MS;
  await savePending(q, sealer(c), { nonce, shopId: who.shopId, userId, provider: "microsoft", verifier, expiresAt: exp });
  const state = signState({ u: userId, s: who.shopId, n: nonce, exp, p: "microsoft" }, c.key);
  const domain = s.mode === "microsoft365" ? s.config.domain : "";
  return authorizeUrl(app, { state, challenge, loginHint, domainHint: domain || undefined });
}

/** Step 2 (callback): verify state for the signed-in user, exchange the code, check tenant + domain, store sealed tokens. */
export async function finishMicrosoftFor(
  userId: string,
  origin: string,
  p: { code?: string | null; state?: string | null; error?: string | null; errorDescription?: string | null },
  f: typeof fetch = fetch,
): Promise<string> {
  const c = requireMail();
  const who = await caller(userId);
  const st = verifyState(p.state ?? "", c.key, { userId, shopId: who.shopId });
  const q = await db(who);
  const verifier = await takePending(q, sealer(c), { nonce: st.n, shopId: who.shopId, userId, provider: "microsoft" });
  if (!verifier) throw new MsAuthError("state", "This sign-in link was already used or expired. Start again from ME > Inbox.");
  if (p.error) {
    const { mapTokenError } = await import("./ms-oauth.server");
    throw mapTokenError(400, { error: p.error, error_description: p.errorDescription ?? "" });
  }
  if (!p.code) throw new MsAuthError("other", "Microsoft did not return a sign-in code.");
  const s = await loadSettings(q, who.shopId, c.hostedBase);
  const app = await msApp(c, who.shopId, s, redirectUriFor(origin));
  const tokens = await exchangeCode(app, p.code, verifier, (i, init) => f(i, init));
  if (s.mode !== "microsoft365") throw new Error("Your company does not use Microsoft 365 mail.");
  if (!tenantAllowed(s.config.tenantId, tokens.tenantId))
    throw new MsAuthError("config", "That Microsoft account belongs to a different organization than your company's.");
  const graph = new GraphAdapter({ token: async () => tokens.accessToken, fetch: (i, init) => f(i, init), baseUrl: labOverride("MAIL_LAB_GRAPH_BASE") });
  const me = await graph.me();
  const address = me.mail || tokens.username.toLowerCase();
  checkAddressAllowed(address, s.config.domain);
  await saveUserAccount(q, sealer(c), who.shopId, userId, { mode: "microsoft365", address, login: address, secret: JSON.stringify(tokens), provisioned: false });
  return address;
}

/** Drop the Cloudflare Email Routing rules for hosted mailboxes that were removed. Never throws. */
export async function dropRoutingRules(addresses: string[]): Promise<void> {
  const cfg = readRoutingConfig(process.env);
  for (const a of addresses) await deleteRoutingRule(cfg, a);
}
