import { requireTables } from "../schema-ready.ts";
import type { AddressScheme } from "./compose";
import { normalizeRelay, type RelayConfig } from "./relay.ts";
import { OTHER_PROVIDER_ID, allowsLanHost, getProvider } from "./providers.ts";
import { planPinOnSave, validBridgePin, type BridgePin } from "./tls-pin.ts";

/**
 * Per-company (shop) mail settings: provider mode, non-secret config, and
 * which fields are secret. Pure: storage goes through an injected `Query`, so
 * tests run it on PGLite. Every read/write is scoped by shop_id; callers pass
 * the shop resolved on the server from the signed-in user, never from the
 * browser.
 */

export const MAIL_MODES = ["off", "imap", "microsoft365", "google", "crok", "app"] as const;
export type MailMode = (typeof MAIL_MODES)[number];

export const MODE_LABEL: Record<MailMode, string> = {
  off: "Off",
  imap: "Existing mail (IMAP / SMTP)",
  microsoft365: "Microsoft 365 / Outlook",
  google: "Google Workspace / Gmail",
  crok: "CROK-hosted mail",
  app: "Bring your own provider (their app)",
};

/** Modes whose adapter is complete. OAuth modes are scaffolded (settings save, inbox says "coming"). */
export const MODE_READY: Record<MailMode, boolean> = {
  off: true,
  imap: true,
  microsoft365: true,
  google: false,
  crok: true,
  app: true,
};

export type Security = "tls" | "starttls";

export type ImapConfig = {
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  /** Optional: only addresses at this domain may be connected. */
  domain: string;
  /** "email": users sign in with their address; "custom": they type a username. */
  loginWith: "email" | "custom";
  /** Optional BYOP preset id (providers.ts) or "other"; empty for a plain own server. */
  provider?: string;
  /**
   * Bridge providers only: the pinned certificate (tls-pin.ts). Set by the
   * server on save or Re-pin, never taken from the browser.
   */
  tlsPin?: BridgePin;
  /** The Bridge address changed after a pin: no pin until Re-pin certificate (step-up). */
  tlsRepin?: boolean;
};
/** BYOP "use their app" mode: CROK can't read the mailbox, it only shows where mail lives. */
export type AppConfig = { provider: string; domain: string; addresses: string[] };
export type Microsoft365Config = { tenantId: string; clientId: string; domain: string; api: "graph" | "imap" };
export type GoogleConfig = { clientId: string; domain: string };
export type CrokConfig = {
  domain: string;
  addressScheme: AddressScheme;
  quotaGb: number;
  seats: number;
  /** Outbound smarthost; null = not chosen yet (receive-only until set). */
  relay: RelayConfig | null;
};

export type MailSettings =
  | { mode: "off" }
  | { mode: "imap"; config: ImapConfig }
  | { mode: "microsoft365"; config: Microsoft365Config; hasClientSecret: boolean }
  | { mode: "google"; config: GoogleConfig; hasClientSecret: boolean }
  | { mode: "crok"; config: CrokConfig; domainStatus: DomainStatus; hasRelaySecret: boolean }
  | { mode: "app"; config: AppConfig };

export type DomainStatus = { verified: boolean; token: string; crokSubdomain: boolean };

export class MailSettingsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function isMailAdmin(me: { role: string; isOwner: boolean; isDeveloper: boolean }): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = (me.role || "").trim().toLowerCase();
  return role === "owner" || role === "admin" || role === "it_admin" || role === "developer";
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const DOMAIN_RE = HOST_RE;

function host(v: unknown, label: string): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (!HOST_RE.test(s)) throw new MailSettingsError(`${label} must be a public host name like mail.example.com.`);
  return s;
}
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const LAN_NAME_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/**
 * Host of a bridge server on the local network (Proton Mail Bridge): a LAN IP,
 * a single-label name (bridge-server), a .lan/.local name or a normal host
 * name. Only used when the stored provider is a bridge provider.
 */
function bridgeHost(v: unknown, label: string): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) throw new MailSettingsError(`${label} is required: enter the Bridge server's LAN address.`);
  if (!IPV4_RE.test(s) && !LAN_NAME_RE.test(s))
    throw new MailSettingsError(`${label} must be the Bridge server's LAN IP address or host name, like 198.51.100.20 or bridge-server.`);
  return s;
}
function port(v: unknown, label: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new MailSettingsError(`${label} must be a port number.`);
  if (n === 25) throw new MailSettingsError(`${label}: use the submission port (465 or 587), not 25.`);
  return n;
}
function sec(v: unknown): Security {
  return v === "starttls" ? "starttls" : "tls";
}
function optDomain(v: unknown, label = "Domain"): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return "";
  if (!DOMAIN_RE.test(s)) throw new MailSettingsError(`${label} must look like example.com.`);
  return s;
}
function reqDomain(v: unknown, label = "Domain"): string {
  const s = optDomain(v, label);
  if (!s) throw new MailSettingsError(`${label} is required.`);
  return s;
}
function text(v: unknown, label: string, re: RegExp): string {
  const s = String(v ?? "").trim();
  if (!re.test(s)) throw new MailSettingsError(`${label} is not valid.`);
  return s;
}

export type SettingsInput = {
  mode: MailMode;
  config?: Record<string, unknown>;
  /** New secret values; omitted/empty keeps the stored one. */
  secrets?: { clientSecret?: string; relaySecret?: string };
};

export type Normalized =
  | { mode: "off"; config: Record<string, never> }
  | { mode: "imap"; config: ImapConfig }
  | { mode: "microsoft365"; config: Microsoft365Config }
  | { mode: "google"; config: GoogleConfig }
  | { mode: "crok"; config: CrokConfig }
  | { mode: "app"; config: AppConfig };

const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Parse a list of company mailbox addresses (comma, space or newline separated). */
export function parseAddresses(v: unknown, domain: string): string[] {
  const raw = Array.isArray(v) ? v.map(String) : String(v ?? "").split(/[\s,;]+/);
  const out: string[] = [];
  for (const a of raw.map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    if (!EMAIL_RE.test(a)) throw new MailSettingsError(`${a} is not an email address.`);
    if (domain && !a.endsWith(`@${domain}`)) throw new MailSettingsError(`${a} is not at ${domain}.`);
    if (!out.includes(a)) out.push(a);
  }
  if (out.length > 50) throw new MailSettingsError("List at most 50 addresses.");
  return out;
}

function imapProvider(v: unknown): string | undefined {
  const s = String(v ?? "").trim();
  if (!s) return undefined;
  if (s === OTHER_PROVIDER_ID) return s;
  const p = getProvider(s);
  if (!p) throw new MailSettingsError("Unknown mail provider.");
  if (p.access !== "imap") throw new MailSettingsError(`${p.name} has no IMAP access CROK can use. Pick "use their app" instead.`);
  return p.id;
}

export function normalizeSettings(input: SettingsInput, hostedBase: string): Normalized {
  const c = input.config ?? {};
  switch (input.mode) {
    case "off":
      return { mode: "off", config: {} };
    case "imap": {
      const provider = imapProvider(c.provider);
      const h = allowsLanHost(provider) ? bridgeHost : host;
      return {
        mode: "imap",
        config: {
          imapHost: h(c.imapHost, "IMAP server"),
          imapPort: port(c.imapPort ?? 993, "IMAP port"),
          imapSecurity: sec(c.imapSecurity),
          smtpHost: h(c.smtpHost, "SMTP server"),
          smtpPort: port(c.smtpPort ?? 465, "SMTP port"),
          smtpSecurity: sec(c.smtpSecurity),
          domain: optDomain(c.domain),
          loginWith: c.loginWith === "custom" ? "custom" : "email",
          ...(provider ? { provider } : {}),
        },
      };
    }
    case "app": {
      const p = getProvider(String(c.provider ?? ""));
      // Proton can also be kept link-out only (its web app), as a fallback to the Bridge connection.
      if (!p || (p.access !== "app" && !p.bridge)) throw new MailSettingsError("Pick a provider that is used through its own app.");
      const domain = optDomain(c.domain);
      return { mode: "app", config: { provider: p.id, domain, addresses: parseAddresses(c.addresses, domain) } };
    }
    case "microsoft365":
      return {
        mode: "microsoft365",
        config: {
          tenantId: text(c.tenantId, "Directory (tenant) ID", /^[0-9a-f-]{36}$|^[a-z0-9.-]+\.onmicrosoft\.com$|^organizations$/i),
          clientId: text(c.clientId, "Application (client) ID", /^[0-9a-f-]{36}$/i),
          domain: reqDomain(c.domain),
          api: c.api === "imap" ? "imap" : "graph",
        },
      };
    case "google":
      return {
        mode: "google",
        config: {
          clientId: text(c.clientId, "OAuth client ID", /^[0-9a-z-]+\.apps\.googleusercontent\.com$/i),
          domain: reqDomain(c.domain),
        },
      };
    case "crok": {
      const domain = reqDomain(c.domain, "Mail domain");
      const base = hostedBase.toLowerCase();
      if (base && domain === base)
        throw new MailSettingsError(`Pick a company subdomain like yourco.${base}; the main ${base} domain is not available.`);
      const quotaGb = Number(c.quotaGb ?? 10);
      const seats = Number(c.seats ?? 10);
      if (!Number.isInteger(quotaGb) || quotaGb < 1 || quotaGb > 1000) throw new MailSettingsError("Quota per mailbox must be 1-1000 GB.");
      if (!Number.isInteger(seats) || seats < 1 || seats > 5000) throw new MailSettingsError("Mailboxes must be 1-5000.");
      return {
        mode: "crok",
        config: {
          domain,
          addressScheme: c.addressScheme === "username" ? "username" : "first.last",
          quotaGb,
          seats,
          relay: c.relay && c.relay !== "none" ? normalizeRelay(c) : null,
        },
      };
    }
    default:
      throw new MailSettingsError("Unknown mail mode.");
  }
}

/** True for a direct subdomain of the CROK hosting base (acme.crok.us.com). */
export function isCrokSubdomain(domain: string, hostedBase: string): boolean {
  const base = hostedBase.toLowerCase();
  if (!base) return false;
  const d = domain.toLowerCase();
  return d.endsWith(`.${base}`) && !d.slice(0, -(base.length + 1)).includes(".");
}

/** Block private, loopback, link-local, CGNAT, metadata and multicast IPs (SSRF guard for IMAP/SMTP hosts). */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.trim().toLowerCase();
  if (v.includes(":")) {
    if (v === "::1" || v === "::") return true;
    if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v);
  }
  const p = v.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/**
 * Proton Mail Bridge only: the Bridge server normally sits on the local
 * network, so private LAN addresses and loopback are allowed here. Link-local
 * (including cloud metadata 169.254.169.254), unspecified and multicast
 * addresses stay refused. Every other provider still goes through
 * assertPublicHost.
 */
export function isBlockedBridgeAddress(ip: string): boolean {
  const v = ip.trim().toLowerCase();
  if (v.includes(":")) {
    if (v === "::") return true;
    if (v.startsWith("::ffff:")) return isBlockedBridgeAddress(v.slice(7));
    return /^(fe8|fe9|fea|feb|ff)/.test(v);
  }
  const p = v.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  return p[0] === 0 || (p[0] === 169 && p[1] === 254) || p[0] >= 224;
}

// ---------------- storage ----------------

export type Query = <T = Record<string, unknown>>(text: string, params: unknown[]) => Promise<T[]>;
export type Sealer = { seal: (plain: string, context: string) => string; open: (sealed: string, context: string) => string };

export async function ensureMailTables(q: Query): Promise<void> {
  await requireTables(
    q,
    ["mail_settings", "mail_user_accounts", "mail_oauth_pending", "mail_domain_claims"],
    "Mail",
  );
}

type SettingsRow = { mode: string; config: string; secrets_enc: string | null };

export async function readSettingsRow(q: Query, shopId: string): Promise<SettingsRow | null> {
  const r = await q<SettingsRow>(`select mode, config, secrets_enc from mail_settings where shop_id = $1`, [shopId]);
  return r[0] ?? null;
}

export function settingsContext(shopId: string): string {
  return `settings:${shopId}`;
}
export function accountContext(shopId: string, userId: string): string {
  return `account:${shopId}:${userId}`;
}

export async function claimDomain(
  q: Query,
  shopId: string,
  domain: string,
  hostedBase: string,
  newToken: () => string,
): Promise<DomainStatus> {
  const existing = await q<{ shop_id: string; verify_token: string; verified_at: string | null }>(
    `select shop_id, verify_token, verified_at from mail_domain_claims where domain = $1`,
    [domain],
  );
  const row = existing[0];
  if (row && row.shop_id !== shopId) throw new MailSettingsError("That mail domain belongs to another company on CROK.", 409);
  const crokSub = isCrokSubdomain(domain, hostedBase);
  if (row) return { verified: !!row.verified_at, token: row.verify_token, crokSubdomain: crokSub };
  const token = newToken();
  // A CROK subdomain is ours to hand out: verified on first claim. Custom domains need the TXT record.
  // Row security (0279) hides another company's claim from the lookup above; the key still keeps domains unique.
  try {
    await q(
      `insert into mail_domain_claims (domain, shop_id, verify_token, verified_at) values ($1, $2, $3, ${crokSub ? "now()" : "null"})`,
      [domain, shopId, token],
    );
  } catch (e) {
    if ((e as { code?: string })?.code === "23505") throw new MailSettingsError("That mail domain belongs to another company on CROK.", 409);
    throw e;
  }
  return { verified: crokSub, token, crokSubdomain: crokSub };
}

export async function domainStatus(q: Query, shopId: string, domain: string, hostedBase: string): Promise<DomainStatus> {
  const r = await q<{ verify_token: string; verified_at: string | null }>(
    `select verify_token, verified_at from mail_domain_claims where domain = $1 and shop_id = $2`,
    [domain, shopId],
  );
  return { verified: !!r[0]?.verified_at, token: r[0]?.verify_token ?? "", crokSubdomain: isCrokSubdomain(domain, hostedBase) };
}

export async function markDomainVerified(q: Query, shopId: string, domain: string): Promise<void> {
  await q(`update mail_domain_claims set verified_at = now() where domain = $1 and shop_id = $2`, [domain, shopId]);
}

/** Admin-only write. `viewer.isAdmin` comes from the server's access check. */
export async function saveSettings(
  q: Query,
  viewer: { shopId: string; userId: string; isAdmin: boolean },
  input: SettingsInput,
  deps: {
    sealer: Sealer;
    hostedBase: string;
    newToken: () => string;
    /** Reads the certificates a Bridge presents (trust on first use). Without it a new Bridge is saved unpinned and cannot connect. */
    pinBridge?: (config: ImapConfig, userId: string) => Promise<BridgePin>;
  },
): Promise<string[]> {
  if (!viewer.isAdmin) throw new MailSettingsError("Only a company admin can change mail settings.", 403);
  const n = normalizeSettings(input, deps.hostedBase);
  if (n.mode === "crok") await claimDomain(q, viewer.shopId, n.config.domain, deps.hostedBase, deps.newToken);
  const prev = await readSettingsRow(q, viewer.shopId);
  if (n.mode === "imap" && allowsLanHost(n.config.provider)) {
    const prevCfg = prev?.mode === "imap" ? (JSON.parse(prev.config) as ImapConfig) : null;
    const plan = planPinOnSave(prevCfg, n.config);
    if (plan.kind === "keep") n.config.tlsPin = plan.pin;
    else if (plan.kind === "repin-needed") n.config.tlsRepin = true;
    else if (deps.pinBridge) n.config.tlsPin = await deps.pinBridge(n.config, viewer.userId);
  }
  let secrets: Record<string, string> = {};
  if (prev?.secrets_enc && prev.mode === n.mode) {
    secrets = JSON.parse(deps.sealer.open(prev.secrets_enc, settingsContext(viewer.shopId))) as Record<string, string>;
  }
  const cs = input.secrets?.clientSecret?.trim();
  if (cs) secrets.clientSecret = cs;
  if (n.mode === "crok") {
    // The relay key belongs to one provider: switching relay (or turning it off) forgets the old key.
    const prevRelay = prev?.mode === "crok" ? ((JSON.parse(prev.config) as Partial<CrokConfig>).relay?.relay ?? null) : null;
    secrets = prevRelay && prevRelay === n.config.relay?.relay && secrets.relaySecret ? { relaySecret: secrets.relaySecret } : {};
    const rs = input.secrets?.relaySecret?.trim();
    if (rs && n.config.relay) secrets.relaySecret = rs;
  } else if (n.mode !== "microsoft365" && n.mode !== "google") secrets = {};
  else delete secrets.relaySecret;
  const sealed = Object.keys(secrets).length ? deps.sealer.seal(JSON.stringify(secrets), settingsContext(viewer.shopId)) : null;
  await q(
    `insert into mail_settings (shop_id, mode, config, secrets_enc, updated_by, updated_at)
       values ($1, $2, $3, $4, $5, now())
     on conflict (shop_id) do update set mode = excluded.mode, config = excluded.config,
       secrets_enc = excluded.secrets_enc, updated_by = excluded.updated_by, updated_at = now()`,
    [viewer.shopId, n.mode, JSON.stringify(n.config), sealed, viewer.userId],
  );
  // A mode change invalidates every stored mailbox credential for this company.
  if (prev && prev.mode !== n.mode) {
    const gone = await q<{ address: string; mode: string; provisioned: boolean }>(
      `delete from mail_user_accounts where shop_id = $1 returning address, mode, provisioned`,
      [viewer.shopId],
    );
    return gone.filter((g) => g.mode === "crok" && g.provisioned).map((g) => g.address);
  }
  return [];
}

/**
 * Store a new Bridge certificate pin (Re-pin certificate). The caller has
 * already spent the mail.repin step-up. Only for a saved Bridge provider.
 */
export async function saveBridgePin(q: Query, viewer: { shopId: string; userId: string; isAdmin: boolean }, pin: BridgePin): Promise<void> {
  if (!viewer.isAdmin) throw new MailSettingsError("Only a company admin can re-pin the Bridge certificate.", 403);
  if (!validBridgePin(pin)) throw new MailSettingsError("That certificate pin is not valid.");
  const row = await readSettingsRow(q, viewer.shopId);
  const cfg = row?.mode === "imap" ? (JSON.parse(row.config) as ImapConfig) : null;
  if (!cfg || !allowsLanHost(cfg.provider)) throw new MailSettingsError("Save the Proton Mail Bridge settings first.");
  const next: ImapConfig = { ...cfg, tlsPin: pin };
  delete next.tlsRepin;
  await q(`update mail_settings set config = $2, updated_by = $3, updated_at = now() where shop_id = $1`, [
    viewer.shopId,
    JSON.stringify(next),
    viewer.userId,
  ]);
}

/** Settings as the browser may see them: never any secret values. */
export async function loadSettings(q: Query, shopId: string, hostedBase: string): Promise<MailSettings> {
  const row = await readSettingsRow(q, shopId);
  if (!row || !MAIL_MODES.includes(row.mode as MailMode) || row.mode === "off") return { mode: "off" };
  const config = JSON.parse(row.config) as Record<string, unknown>;
  switch (row.mode as MailMode) {
    case "imap":
      return { mode: "imap", config: config as ImapConfig };
    case "app":
      return { mode: "app", config: config as AppConfig };
    case "microsoft365":
      return { mode: "microsoft365", config: config as Microsoft365Config, hasClientSecret: !!row.secrets_enc };
    case "google":
      return { mode: "google", config: config as GoogleConfig, hasClientSecret: !!row.secrets_enc };
    case "crok": {
      const cfg = { ...(config as CrokConfig), relay: (config as Partial<CrokConfig>).relay ?? null };
      let hasRelaySecret = false;
      if (row.secrets_enc) hasRelaySecret = true; // only a relay key is ever stored for crok mode
      return { mode: "crok", config: cfg, domainStatus: await domainStatus(q, shopId, cfg.domain, hostedBase), hasRelaySecret };
    }
    default:
      return { mode: "off" };
  }
}

export type UserAccount = { mode: MailMode; address: string; login: string; secret: string; provisioned: boolean };

export async function loadUserAccount(q: Query, sealer: Sealer, shopId: string, userId: string): Promise<UserAccount | null> {
  const r = await q<{ mode: string; address: string; login: string; secret_enc: string; provisioned: boolean }>(
    `select mode, address, login, secret_enc, provisioned from mail_user_accounts where shop_id = $1 and user_id = $2`,
    [shopId, userId],
  );
  const a = r[0];
  if (!a) return null;
  return {
    mode: a.mode as MailMode,
    address: a.address,
    login: a.login,
    secret: sealer.open(a.secret_enc, accountContext(shopId, userId)),
    provisioned: a.provisioned,
  };
}

export async function saveUserAccount(
  q: Query,
  sealer: Sealer,
  shopId: string,
  userId: string,
  a: { mode: MailMode; address: string; login: string; secret: string; provisioned: boolean },
): Promise<void> {
  await q(
    `insert into mail_user_accounts (shop_id, user_id, mode, address, login, secret_enc, provisioned)
       values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (shop_id, user_id) do update set mode = excluded.mode, address = excluded.address,
       login = excluded.login, secret_enc = excluded.secret_enc, provisioned = excluded.provisioned, updated_at = now()`,
    [shopId, userId, a.mode, a.address.toLowerCase(), a.login, sealer.seal(a.secret, accountContext(shopId, userId)), a.provisioned],
  );
}

/** Forget a user's mailbox. Returns the address if it was a CROK-hosted (provisioned) mailbox, so its routing rule can go too. */
export async function deleteUserAccount(q: Query, shopId: string, userId: string): Promise<string | null> {
  const r = await q<{ address: string; mode: string; provisioned: boolean }>(
    `delete from mail_user_accounts where shop_id = $1 and user_id = $2 returning address, mode, provisioned`,
    [shopId, userId],
  );
  const row = r[0];
  return row && row.mode === "crok" && row.provisioned ? row.address : null;
}

export async function countHostedAccounts(q: Query, shopId: string): Promise<number> {
  const r = await q<{ n: number | string }>(
    `select count(*) as n from mail_user_accounts where shop_id = $1 and mode = 'crok' and provisioned = true`,
    [shopId],
  );
  return Number(r[0]?.n ?? 0);
}

/** An address a user may connect under the company's settings, or an error. */
export function checkAddressAllowed(address: string, domain: string): void {
  const d = domain.toLowerCase();
  if (d && !address.toLowerCase().endsWith(`@${d}`)) throw new MailSettingsError(`Only @${d} addresses can be connected.`);
}

/** The company's sealed OAuth client secret (server-only; never sent to the browser). */
export async function readClientSecret(q: Query, sealer: Sealer, shopId: string): Promise<string | null> {
  const row = await readSettingsRow(q, shopId);
  if (!row?.secrets_enc) return null;
  const s = JSON.parse(sealer.open(row.secrets_enc, settingsContext(shopId))) as { clientSecret?: string };
  return s.clientSecret ?? null;
}

/** Store a PKCE verifier (sealed) under a one-time nonce. */
export async function savePending(
  q: Query,
  sealer: Sealer,
  p: { nonce: string; shopId: string; userId: string; provider: string; verifier: string; expiresAt: number },
): Promise<void> {
  await q(`delete from mail_oauth_pending where expires_at < now()`, []);
  await q(
    `insert into mail_oauth_pending (nonce, shop_id, user_id, provider, verifier, expires_at) values ($1, $2, $3, $4, $5, $6)`,
    [p.nonce, p.shopId, p.userId, p.provider, sealer.seal(p.verifier, `crok-mail:pkce:${p.shopId}:${p.userId}:${p.nonce}`), new Date(p.expiresAt).toISOString()],
  );
}

/** Take (and delete) a pending verifier; null if unknown, reused, expired, or for another user/company. */
export async function takePending(
  q: Query,
  sealer: Sealer,
  p: { nonce: string; shopId: string; userId: string; provider: string },
): Promise<string | null> {
  const r = await q<{ verifier: string; expired: boolean }>(
    `delete from mail_oauth_pending where nonce = $1 and shop_id = $2 and user_id = $3 and provider = $4
     returning verifier, expires_at < now() as expired`,
    [p.nonce, p.shopId, p.userId, p.provider],
  );
  const row = r[0];
  if (!row || row.expired) return null;
  return sealer.open(row.verifier, `crok-mail:pkce:${p.shopId}:${p.userId}:${p.nonce}`);
}
