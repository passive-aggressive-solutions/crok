import { createCipheriv, createHmac } from "node:crypto";
import { WINDOWS_SIGNIN_PUBLIC, windowsRdpNames, windowsSigninMessage } from "../../scripts/windows-signin.mjs";

export { WINDOWS_SIGNIN_PUBLIC, windowsSigninMessage };

/**
 * S-770 Windows (win-bench) via Apache Guacamole, server-only helpers.
 *
 * Windows is an optional per-company module. Three modes:
 *  - "off":    company setting off, or GUAC_URL not set. Tab hidden, no Guacamole calls.
 *  - "manual": on + GUAC_URL set, no valid GUAC_JSON_SECRET. The tab stays in CROK and does not open a separate login.
 *  - "sso":    on + GUAC_URL + GUAC_JSON_SECRET. CROK signs a short-lived guacamole-auth-json
 *              blob for this user. The RDP username and password in that blob come from
 *              GUAC_RDP_USERNAME and GUAC_RDP_PASSWORD (GUAC_RDP_DOMAIN when set). Guacamole
 *              database connection 1 is not read. If either required name is missing, the
 *              launch is refused and Guacamole is not opened.
 */

export type WindowsMode = "off" | "manual" | "sso";

export type WindowsConfig = {
  /** Public Guacamole base, e.g. https://windows.crok.us.com/guacamole */
  url: string;
  /** 16-byte key (from 32 hex chars) or null when SSO is not configured. */
  key: Buffer | null;
  connectionId: string;
  rdp: { hostname: string; port: string; username?: string; password?: string; domain?: string };
  /** Manual-login client id (postgresql auth, connection 1). */
  manualClientId: string;
  ttlMs: number;
  /**
   * Directory on the guacd host that may be redirected into the session.
   * Empty until an admin sets it. Only a path under a `windows-drive` folder is used.
   */
  driveRoot: string;
};

const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");

/** Parse env. null = Guacamole not configured at all (tab hidden). Never returns or logs the secret text. */
export function windowsConfig(env: Record<string, string | undefined>): WindowsConfig | null {
  const url = trimSlash(env.GUAC_URL || "");
  if (!/^https:\/\//.test(url)) return null;
  const hex = (env.GUAC_JSON_SECRET || "").trim();
  const key = /^[0-9a-fA-F]{32}$/.test(hex) ? Buffer.from(hex, "hex") : null;
  const ttl = Number(env.GUAC_TOKEN_TTL_SECONDS || 60);
  const rdp = windowsRdpNames(env);
  const username = rdp.username ? String(env.GUAC_RDP_USERNAME ?? "").trim() : "";
  const password = rdp.password ? String(env.GUAC_RDP_PASSWORD ?? "") : "";
  const domain = rdp.domain ? String(env.GUAC_RDP_DOMAIN ?? "").trim() : "";
  return {
    url,
    key,
    connectionId: (env.GUAC_CONNECTION_ID || "win-bench").trim(),
    rdp: {
      hostname: (env.GUAC_RDP_HOST || "192.0.2.211").trim(),
      port: (env.GUAC_RDP_PORT || "3389").trim(),
      username: username || undefined,
      password: password || undefined,
      domain: domain || undefined,
    },
    manualClientId: (env.GUAC_MANUAL_CLIENT_ID || "MQBjAHBvc3RncmVzcWw=").trim(),
    ttlMs: Math.min(Math.max(Number.isFinite(ttl) ? ttl : 60, 10), 300) * 1000,
    driveRoot: (env.GUAC_DRIVE_ROOT || "").trim(),
  };
}

export function windowsMode(enabled: boolean, cfg: WindowsConfig | null): WindowsMode {
  if (!enabled || !cfg) return "off";
  return cfg.key ? "sso" : "manual";
}

export type WindowsAccess = { isOwner: boolean; isDeveloper: boolean; role: string };
const WINDOWS_ROLES = new Set(["owner", "developer", "admin", "it_admin", "it"]);

/** Who may open win-bench: owner, developer, admin, IT admin, IT. Everyone else gets no launch. */
export function canUseWindows(me: WindowsAccess): boolean {
  return me.isOwner || me.isDeveloper || WINDOWS_ROLES.has(me.role);
}

/** Owner and Admin may see the RDP variable names. The value is never included. */
export function canSeeWindowsCredNames(me: WindowsAccess): boolean {
  const role = me.role.trim().toLowerCase();
  return me.isOwner || role === "owner" || role === "admin";
}

/** Owner and Admin may import a directory into CROK people. */
export function canImportDirectory(me: WindowsAccess): boolean {
  const role = me.role.trim().toLowerCase();
  return me.isOwner || role === "owner" || role === "admin";
}

export function windowsRdpReady(cfg: WindowsConfig): boolean {
  return Boolean(cfg.rdp.username && cfg.rdp.password);
}

/** Guacamole client URL id: base64("<id>\0c\0<dataSource>"). */
export function guacClientId(connectionId: string, dataSource: string): string {
  return Buffer.from(`${connectionId}\0c\0${dataSource}`, "utf8").toString("base64");
}

/** Shop and person for one Windows open. The login is a local account name, not a domain account. */
export type WindowsLaunchScope = {
  shopId: string;
  userId: string;
  /** Set only when this person has a CROK seat. Otherwise the shared RDP username stays. */
  login?: string;
};

/**
 * Opaque handoff id. The browser may carry this on a same-origin address.
 * It is not the Windows password and it is not the encrypted sign-in blob.
 */
export const WINDOWS_TICKET_TTL_MS = 120_000;
export const WINDOWS_TICKET_USES = 12;
export const WINDOWS_AUTO_RECONNECT_MAX = 3;

export function validTicketId(id: string): boolean {
  return /^[0-9a-f]{64}$/.test(id);
}

/** Same-origin path the window opens. The server redirects from here. */
export function windowsTicketPath(ticket: string): string {
  if (!validTicketId(ticket)) throw new Error("Windows could not be opened.");
  return `/api/windows/launch?ticket=${ticket}`;
}

export function ticketUsable(
  row: { uses: number; expiresAt: number; sessionId: string; userId: string },
  now: number,
  sessionId: string,
  userId: string,
): boolean {
  return row.userId === userId && row.sessionId === sessionId && row.uses < WINDOWS_TICKET_USES && row.expiresAt > now;
}

export type WindowsHost = "up" | "down" | "unknown";

/** A refused RDP port means the desktop is down. A timeout is not proof, so it stays unknown. */
export function classifyRdpProbe(result: { ok: boolean; code?: string }): WindowsHost {
  if (result.ok) return "up";
  if (result.code === "ECONNREFUSED") return "down";
  return "unknown";
}

export function windowsSessionDead(input: { opened: boolean; closed: boolean; host: WindowsHost }): boolean {
  if (!input.opened) return false;
  if (input.closed) return true;
  return input.host === "down";
}

/** Local Windows account name. Device names and path characters are refused. */
export function windowsLoginName(email: string, requested?: string): string {
  const fromEmail = (email.split("@")[0] || "user").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32);
  const raw = (requested || fromEmail || "user").trim();
  const clean = raw.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32);
  if (!clean || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)) return fromEmail || "user";
  return clean;
}

/**
 * Path segments that must never appear in a Windows drive.
 * Job files and the person's own files are the only shares.
 */
export const WINDOWS_DENIED_SEGMENTS = [
  "account",
  "accounting",
  "expense-files",
  "estimate-files",
  "ai-files",
  "recruit-files",
  "storage-files",
  "software-files",
  "chat-files",
  "vault",
] as const;

export function drivePathAllowed(path: string): boolean {
  if (path.includes("..")) return false;
  const parts = path.split(/[\\/]+/).map((part) => part.trim().toLowerCase()).filter(Boolean);
  return !parts.some((part) =>
    WINDOWS_DENIED_SEGMENTS.some((denied) => part === denied || part.startsWith("account")),
  );
}

/**
 * Guacamole drive redirection folder for one person.
 * The root must already be a `windows-drive` directory. The returned path is
 * that root plus the shop and the user, never the root itself and never another module.
 * When the shop id is the person's id, the folder is the id once. A second copy
 * (`<uid>/<uid>`) is the same directory written twice, and guacd only creates
 * the last segment.
 */
export function windowsDrivePath(root: string, shopId: string, userId: string): string | null {
  const base = root.trim().replace(/\/+$/, "");
  if (!base.startsWith("/") || base.includes("..") || !base.split("/").includes("windows-drive")) return null;
  if (!drivePathAllowed(base)) return null;
  const shop = shopId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  const user = userId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  if (!shop || !user) return null;
  const leaf = shop === user ? user : `${shop}/${user}`;
  const path = `${base}/${leaf}`;
  if (!drivePathAllowed(path) || !path.startsWith(`${base}/`)) return null;
  return path;
}

type DriveDirIo = {
  stat: (path: string) => Promise<{ isDirectory: () => boolean }>;
  mkdir: (path: string, opts: { recursive: boolean; mode: number }) => Promise<unknown>;
};

/**
 * Create the drive folder when this machine already has the windows-drive root.
 * guacd creates the last segment itself when the root is on another host.
 * A failure here does not stop the desktop from opening.
 */
export async function ensureWindowsDriveDir(root: string, path: string | null, io: DriveDirIo): Promise<boolean> {
  const base = root.trim().replace(/\/+$/, "");
  if (!path || !base || !path.startsWith(`${base}/`) || path.includes("..")) return false;
  try {
    const info = await io.stat(base);
    if (!info.isDirectory()) return false;
    await io.mkdir(path, { recursive: true, mode: 0o777 });
    return true;
  } catch {
    return false;
  }
}

export type WindowsDriveGrant = {
  letter: "U" | "J";
  mode: "read" | "write";
  kind: "user" | "job";
  /** UNC share Admin maps. One person, or one job. */
  share: string;
};

/** U: is this person's own files. J: is one job. Nothing else is mapped. */
export function windowsDriveGrants(input: {
  shopId: string;
  login: string;
  jobs: readonly { number: string; write: boolean }[];
}): WindowsDriveGrant[] {
  const shop = input.shopId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  const login = windowsLoginName("user@local", input.login);
  if (!shop || !login) return [];
  const grants: WindowsDriveGrant[] = [
    { letter: "U", mode: "write", kind: "user", share: `\\\\files\\users\\${shop}\\${login}` },
  ];
  const seen = new Set<string>();
  for (const job of input.jobs) {
    const number = job.number.trim();
    if (!/^[A-Za-z0-9-]{1,40}$/.test(number) || seen.has(number)) continue;
    seen.add(number);
    grants.push({
      letter: "J",
      mode: job.write ? "write" : "read",
      kind: "job",
      share: `\\\\files\\jobs\\${shop}\\${number}`,
    });
  }
  return grants.filter((grant) => drivePathAllowed(grant.share));
}

/** The guacamole-auth-json payload: one user, only the connection they may open, short expiry. */
export function jsonAuthPayload(cfg: WindowsConfig, username: string, now: number, scope?: WindowsLaunchScope) {
  const parameters: Record<string, string> = {
    hostname: cfg.rdp.hostname,
    port: cfg.rdp.port,
    security: "any",
    "ignore-cert": "true",
    // Windows pointers are 32-bit alpha images. Guacamole's RDP default is
    // 16-bit (RDP_DEFAULT_DEPTH), which leaves its square placeholder cursor.
    // "cursor" is VNC-only (and selects that square). resize-method only
    // changes the desktop size. disable-glyph-caching is ignored: guacd
    // forces glyph caching off (GUACAMOLE-1191).
    "color-depth": "32",
  };
  const login = scope?.login ? windowsLoginName("seat@local", scope.login) : "";
  if (login) parameters.username = login;
  else if (cfg.rdp.username) parameters.username = cfg.rdp.username;
  if (cfg.rdp.password) parameters.password = cfg.rdp.password;
  // A CROK seat is a local Windows account. A domain would send it to Active Directory.
  if (!login && cfg.rdp.domain) parameters.domain = cfg.rdp.domain;
  if (scope?.shopId && scope.userId) {
    const drive = windowsDrivePath(cfg.driveRoot, scope.shopId, scope.userId);
    if (drive) {
      parameters["enable-drive"] = "true";
      parameters["drive-name"] = "CROK";
      parameters["drive-path"] = drive;
      parameters["create-drive-path"] = "true";
    }
  }
  return {
    username,
    expires: now + cfg.ttlMs,
    connections: { [cfg.connectionId]: { protocol: "rdp", parameters } },
  };
}

/** guacamole-auth-json wire format: base64(AES-128-CBC(zero IV, HMAC-SHA256(json) || json)). */
export function signAndEncrypt(json: string, key: Buffer): string {
  const sig = createHmac("sha256", key).update(json, "utf8").digest();
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0));
  return Buffer.concat([cipher.update(Buffer.concat([sig, Buffer.from(json, "utf8")])), cipher.final()]).toString("base64");
}

/** Guacamole username for a CROK user: their email, else "crok-<id>". */
export function guacUsername(user: { id: string; email: string | null }): string {
  const e = (user.email || "").trim().toLowerCase();
  return e || `crok-${user.id}`;
}

/**
 * URL to open. SSO: Guacamole's web app sends page query params to /api/tokens, so
 * ?data=... signs in through guacamole-auth-json, then lands on the client. Manual: plain login.
 */
export function windowsLaunchUrl(
  cfg: WindowsConfig,
  mode: Exclude<WindowsMode, "off">,
  user: { id: string; email: string | null },
  now: number,
  scope?: WindowsLaunchScope,
): string {
  if (mode === "manual" || !cfg.key) return `${cfg.url}/#/client/${cfg.manualClientId}`;
  if (!windowsRdpReady(cfg)) throw new Error(WINDOWS_SIGNIN_PUBLIC);
  const data = signAndEncrypt(JSON.stringify(jsonAuthPayload(cfg, guacUsername(user), now, scope)), cfg.key);
  return `${cfg.url}/?data=${encodeURIComponent(data)}#/client/${encodeURIComponent(guacClientId(cfg.connectionId, "json"))}`;
}
