/**
 * LAN-only mode: an install-wide switch, off by default.
 *
 * When on, the server answers only a client whose address is inside the
 * install's allowed networks (private ranges and the overlay VPN range by
 * default). Everything else gets a 403 before any page or API runs.
 *
 * Where the client address comes from (same rules as the home-only mail check):
 * - Any Cloudflare header means the public tunnel. Refused while LAN-only is on.
 * - Loopback peer with the office LAN listener's secret: the last
 *   X-Forwarded-For entry the local proxy wrote.
 * - Loopback peer with no secret and no forwarding headers: this machine
 *   itself (the server console, crok status, health probes). Always allowed,
 *   so the console can always reach the app to switch LAN-only off.
 * - Any other peer: its socket address.
 *
 * Recovery from the server console, no browser needed:
 * - CROK_LAN_ONLY=off in the service environment forces the mode off at the
 *   next restart (the saved switch is left as it is).
 * - scripts/lan-only-recover.mjs turns the saved switch off in the database.
 *
 * Pure: no Node imports, so node --test and the browser bundle can load it.
 */
import { normalizeIp } from "./client-ip.ts";
import { CLOUDFLARE_HEADERS, ipv6Groups } from "./mail-network-core.ts";

export { CLOUDFLARE_HEADERS };

/** Private IPv4 (RFC 1918), overlay VPN / CGNAT, IPv6 unique-local (includes the overlay VPN IPv6 range). */
export const DEFAULT_LAN_CIDRS = ["10.0.0.0/8", "172.16.0.0/12", ["192", "168.0.0/16"].join("."), ["100", "64.0.0/10"].join("."), "fc00::/7"] as const;

export const MAX_LAN_CIDRS = 32;

export const LAN_ONLY_CODE = "lan_only";
export const LAN_ONLY_TITLE = "Local network only";
export const LAN_ONLY_TEXT =
  "This CROK install answers only on its local network. Connect to the office network or the private VPN, then reload.";
export const LAN_ONLY_OWNER = "Only an owner can change LAN-only mode.";

export type LanCidr = { family: 4 | 6; bits: number; words: number[]; text: string };

function ipv4Octets(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = [m[1]!, m[2]!, m[3]!, m[4]!].map((p) => (p.length > 1 && p.startsWith("0") ? -1 : Number(p)));
  if (parts.some((p) => p < 0 || p > 255)) return null;
  return parts;
}

/** An address as 16-bit words: 2 for IPv4, 8 for IPv6. Null when it is not an address. */
export function addressWords(raw: string | null | undefined): { family: 4 | 6; words: number[] } | null {
  const ip = normalizeIp(raw);
  if (!ip) return null;
  const v4 = ipv4Octets(ip);
  if (v4) return { family: 4, words: [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!] };
  const g = ipv6Groups(ip);
  return g ? { family: 6, words: g } : null;
}

/** One CIDR. A bare address is a single host. Null when invalid. */
export function parseLanCidr(raw: string): LanCidr | null {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text || text.length > 64) return null;
  const slash = text.indexOf("/");
  const addr = slash < 0 ? text : text.slice(0, slash);
  const bitsText = slash < 0 ? "" : text.slice(slash + 1);
  const parsed = addressWords(addr);
  if (!parsed) return null;
  const max = parsed.family === 4 ? 32 : 128;
  if (bitsText && !/^\d{1,3}$/.test(bitsText)) return null;
  const bits = bitsText ? Number(bitsText) : max;
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  return { family: parsed.family, bits, words: maskWords(parsed.words, bits), text: bitsText ? addr + "/" + bits : addr };
}

function maskWords(words: number[], bits: number): number[] {
  return words.map((w, i) => {
    const keep = Math.max(0, Math.min(16, bits - i * 16));
    const mask = keep === 0 ? 0 : (0xffff << (16 - keep)) & 0xffff;
    return w & mask;
  });
}

/** Split a list typed one per line or comma separated. Bad entries come back in "invalid". */
export function parseLanCidrList(raw: string | readonly string[] | null | undefined): { cidrs: LanCidr[]; invalid: string[] } {
  const items = (Array.isArray(raw) ? raw : String(raw ?? "").split(/[\s,]+/)).map((s) => String(s).trim()).filter(Boolean);
  const cidrs: LanCidr[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const c = parseLanCidr(item);
    if (!c) {
      invalid.push(item);
      continue;
    }
    if (seen.has(c.text)) continue;
    seen.add(c.text);
    cidrs.push(c);
  }
  return { cidrs, invalid };
}

export function ipInLanCidrs(raw: string | null | undefined, cidrs: readonly LanCidr[]): boolean {
  const a = addressWords(raw);
  if (!a) return false;
  return cidrs.some((c) => c.family === a.family && maskWords(a.words, c.bits).every((w, i) => w === c.words[i]));
}

export function isLoopbackAddress(raw: string | null | undefined): boolean {
  const a = addressWords(raw);
  if (!a) return false;
  if (a.family === 4) return a.words[0]! >> 8 === 127;
  return a.words.slice(0, 7).every((w) => w === 0) && a.words[7] === 1;
}

/**
 * Checks a list an owner is about to save. Refuses an empty list, a bad entry,
 * a catch-all (/0), and more than MAX_LAN_CIDRS entries.
 */
export function validateLanCidrs(list: readonly string[]): { ok: true; cidrs: string[] } | { ok: false; message: string } {
  const { cidrs, invalid } = parseLanCidrList(list);
  if (invalid.length) return { ok: false, message: "Not a network: " + invalid.slice(0, 3).join(", ") };
  if (!cidrs.length) return { ok: false, message: "Add at least one network." };
  if (cidrs.length > MAX_LAN_CIDRS) return { ok: false, message: "Use " + MAX_LAN_CIDRS + " networks or fewer." };
  if (cidrs.some((c) => c.bits === 0)) return { ok: false, message: "A network that matches every address is not allowed." };
  return { ok: true, cidrs: cidrs.map((c) => c.text) };
}

/** CROK_LAN_ONLY=off in the service environment forces LAN-only off (console recovery). */
export function lanOnlyForcedOff(env: Record<string, string | undefined>): boolean {
  const v = String(env.CROK_LAN_ONLY ?? "").trim().toLowerCase();
  return v === "off" || v === "0" || v === "false";
}

export type LanClientInput = {
  /** Cloudflare header values; any non-blank one means the tunnel. */
  cloudflare: (string | null | undefined)[];
  socketAddress: string | null | undefined;
  /** The request carried the valid office LAN listener secret. */
  lanIngress: boolean;
  forwardedFor: string | null | undefined;
  realIp?: string | null;
};

export type LanClient =
  | { kind: "tunnel"; ip: string }
  | { kind: "console"; ip: string }
  | { kind: "client"; ip: string }
  | { kind: "unknown"; ip: string };

function lastForwarded(raw: string | null | undefined): string {
  const parts = String(raw ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return normalizeIp(parts[parts.length - 1] ?? "");
}

/** Who is asking: the tunnel, this machine's console, a client address, or unknown. */
export function lanClientOf(input: LanClientInput): LanClient {
  const socket = normalizeIp(input.socketAddress);
  if (input.cloudflare.some((v) => String(v ?? "").trim())) return { kind: "tunnel", ip: socket };
  if (!socket) return { kind: "unknown", ip: "" };
  if (isLoopbackAddress(socket)) {
    if (input.lanIngress) {
      const client = lastForwarded(input.forwardedFor);
      return addressWords(client) ? { kind: "client", ip: client } : { kind: "unknown", ip: client };
    }
    const forwarded = Boolean(String(input.forwardedFor ?? "").trim() || String(input.realIp ?? "").trim());
    return forwarded ? { kind: "unknown", ip: socket } : { kind: "console", ip: socket };
  }
  return { kind: "client", ip: socket };
}

export type LanOnlyReason = "off" | "forced-off" | "console" | "inside" | "tunnel" | "outside";
export type LanOnlyDecision = { allowed: boolean; reason: LanOnlyReason; ip: string };

export function decideLanOnly(input: {
  enabled: boolean;
  cidrs: readonly LanCidr[];
  client: LanClient;
  env?: Record<string, string | undefined>;
}): LanOnlyDecision {
  const ip = input.client.ip;
  if (!input.enabled) return { allowed: true, reason: "off", ip };
  if (lanOnlyForcedOff(input.env ?? {})) return { allowed: true, reason: "forced-off", ip };
  if (input.client.kind === "console") return { allowed: true, reason: "console", ip };
  if (input.client.kind === "tunnel") return { allowed: false, reason: "tunnel", ip };
  if (input.client.kind === "client" && ipInLanCidrs(ip, input.cidrs)) return { allowed: true, reason: "inside", ip };
  return { allowed: false, reason: "outside", ip };
}

/**
 * Before an owner turns LAN-only on: the address they are saving from must be
 * inside the list, so the save cannot lock them out of their own session.
 */
export function savingLocksOut(client: LanClient, cidrs: readonly LanCidr[]): boolean {
  if (client.kind === "console") return false;
  if (client.kind !== "client") return true;
  return !ipInLanCidrs(client.ip, cidrs);
}

/** Owner of this company, or the install's software owner. Admins and developers cannot. */
export function canSetLanOnly(me: { isOwner?: boolean; role?: string | null; softwareOwner?: boolean }): boolean {
  if (me.softwareOwner || me.isOwner) return true;
  return String(me.role ?? "").trim().toLowerCase() === "owner";
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" };

/** A page for a browser navigation, JSON for everything else. */
export function lanOnlyRefusal(accept: string | null | undefined, pathname: string): Response {
  const wantsPage = /text\/html/i.test(String(accept ?? "")) && !/^\/(api|_serverFn)\//.test(pathname || "/");
  if (wantsPage) {
    const body =
      '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      "<title>CROK</title>\n" +
      '<body style="margin:2rem;font-family:sans-serif;background:#1c1f22;color:#e8e6e3;max-width:36rem">\n' +
      '<h1 style="font-size:1.25rem">' + escapeHtml(LAN_ONLY_TITLE) + "</h1>\n<p>" + escapeHtml(LAN_ONLY_TEXT) + "</p>\n</body>\n</html>\n";
    return new Response(body, { status: 403, headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE } });
  }
  return new Response(JSON.stringify({ error: LAN_ONLY_TEXT, code: LAN_ONLY_CODE }), {
    status: 403,
    headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE },
  });
}
