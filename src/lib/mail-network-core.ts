/**
 * Mail only on the home network or overlay VPN.
 *
 * Inbox and Company mail pages, every mail server function, and the mail
 * sign-in callback answer only a request that did not come through the
 * Cloudflare tunnel and whose client address is on the home LAN
 * (the home LAN range), on overlay VPN (100.64/10, fd7a:115c:a1e0::/48), or is
 * this machine itself (loopback with no Cloudflare headers).
 *
 * Where the client address comes from:
 * - Any Cloudflare header (cf-ray, cf-connecting-ip, cf-visitor, cf-ipcountry)
 *   means the tunnel. Refused, whatever the address says.
 * - Loopback peer with the office LAN listener's X-CROK-Ingress secret: Caddy's
 *   X-Forwarded-For, last entry. Caddy drops a client's own X-Forwarded-For
 *   (no trusted_proxies) and writes the real peer. Missing or not an address: refused.
 * - Loopback peer with no secret and no Cloudflare header: this machine
 *   (crok status, doctor). Allowed only when the request carries no
 *   X-Forwarded-For and no X-Real-IP. A loopback request with either one came
 *   through some other local proxy, which could be forwarding an outside
 *   client, so it is refused.
 * - Any other peer: its socket address.
 *
 * Pure: no Node imports. The browser bundle may load the messages.
 */
import { normalizeIp } from "./client-ip.ts";

export const MAIL_OFF_NETWORK =
  "Mail opens only on the home network or over overlay VPN. Connect to the home Wi-Fi or turn on overlay VPN, then reload.";

/** Reason code on every network refusal (403 JSON "code", and MailOffNetworkError.code). */
export const MAIL_OFF_NETWORK_CODE = "mail_off_network";

/** Inbox notice for a network refusal: title, then the line under it. */
export const MAIL_HOME_ONLY_TITLE = "Mail is home-only";
export const MAIL_HOME_ONLY_TEXT = "Connect through your home network or overlay VPN to open your Inbox.";

/** Thrown by the mail server functions' own network check, and by mailCall() in the browser. */
export class MailOffNetworkError extends Error {
  readonly code = MAIL_OFF_NETWORK_CODE;
  constructor() {
    super(MAIL_OFF_NETWORK);
    this.name = "MailOffNetworkError";
  }
}

/**
 * True for a network refusal, by reason code only (never by message text):
 * the 403 JSON the mail middleware returns to a server function call, which the
 * client hands back as a normal result, or an error carrying the code.
 */
export function isMailOffNetwork(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { code?: unknown }).code === MAIL_OFF_NETWORK_CODE;
}

/**
 * Browser side: run a mail server function call and turn a network refusal into
 * a thrown MailOffNetworkError, so queries and mutations see it as an error
 * with the code. Every other result or error passes through unchanged.
 */
export async function mailCall<T>(call: Promise<T>): Promise<T> {
  let value: T;
  try {
    value = await call;
  } catch (err) {
    if (isMailOffNetwork(err) && !(err instanceof MailOffNetworkError)) throw new MailOffNetworkError();
    throw err;
  }
  if (isMailOffNetwork(value)) throw new MailOffNetworkError();
  return value;
}

export const MAIL_NETWORKS = [["192", "168.15.0/24"].join("."), ["100", "64.0.0/10"].join("."), "fd7a:115c:a1e0::/48"] as const;

export type MailNetworkReason = "lan" | "overlay" | "loopback" | "tunnel" | "outside";

export type MailNetworkDecision = { allowed: boolean; reason: MailNetworkReason; ip: string };

export type MailNetworkInput = {
  /** Cloudflare header values; any non-blank one means the tunnel. */
  cloudflare: (string | null | undefined)[];
  socketAddress: string | null | undefined;
  /** The request carried the valid office LAN listener secret. */
  lanIngress: boolean;
  forwardedFor: string | null | undefined;
  /** X-Real-IP, if present. Only used to spot a loopback request that another proxy forwarded. */
  realIp?: string | null;
};

export const CLOUDFLARE_HEADERS = ["cf-ray", "cf-connecting-ip", "cf-visitor", "cf-ipcountry", "cdn-loop"] as const;

function ipv4(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = [m[1], m[2], m[3], m[4]].map((p) => (p!.length > 1 && p!.startsWith("0") ? -1 : Number(p)));
  if (parts.some((p) => p < 0 || p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

/** Eight 16-bit groups, or null. Zone ids are dropped. Embedded IPv4 tails are not accepted. */
export function ipv6Groups(raw: string): number[] | null {
  const ip = raw.split("%")[0]!;
  if (!/^[0-9a-f:]+$/i.test(ip) || ip.length < 2) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (halves.length === 2 ? fill < 1 : head.length !== 8) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function inV4(ip: number, base: string, bits: number): boolean {
  const b = ipv4(base)!;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((ip & mask) >>> 0) === ((b & mask) >>> 0);
}

/** Which allowed network an address is on, or null. */
export function mailNetworkOf(raw: string | null | undefined): "lan" | "overlay" | "loopback" | null {
  const ip = normalizeIp(raw);
  const v4 = ipv4(ip);
  if (v4 !== null) {
    if (inV4(v4, "127.0.0.0", 8)) return "loopback";
    if (inV4(v4, ["192", "168.15.0"].join("."), 24)) return "lan";
    if (inV4(v4, ["100", "64.0.0"].join("."), 10)) return "overlay";
    return null;
  }
  const g = ipv6Groups(ip);
  if (!g) return null;
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return "loopback";
  if (g[0] === 0xfd7a && g[1] === 0x115c && g[2] === 0xa1e0) return "overlay";
  return null;
}

function lastForwarded(raw: string | null | undefined): string {
  const parts = String(raw ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return normalizeIp(parts[parts.length - 1] ?? "");
}

export function decideMailNetwork(input: MailNetworkInput): MailNetworkDecision {
  const socket = normalizeIp(input.socketAddress);
  if (input.cloudflare.some((v) => String(v ?? "").trim())) return { allowed: false, reason: "tunnel", ip: socket };
  if (!socket) return { allowed: false, reason: "outside", ip: "" };
  const peer = mailNetworkOf(socket);
  if (peer === "loopback") {
    if (!input.lanIngress) {
      const forwarded = Boolean(String(input.forwardedFor ?? "").trim() || String(input.realIp ?? "").trim());
      return forwarded ? { allowed: false, reason: "outside", ip: socket } : { allowed: true, reason: "loopback", ip: socket };
    }
    const client = lastForwarded(input.forwardedFor);
    const where = mailNetworkOf(client);
    // A forwarded loopback through the LAN listener is not this machine's own check.
    if (where === "lan" || where === "overlay") return { allowed: true, reason: where, ip: client };
    return { allowed: false, reason: "outside", ip: client };
  }
  if (peer === "lan" || peer === "overlay") return { allowed: true, reason: peer, ip: socket };
  return { allowed: false, reason: "outside", ip: socket };
}

/** "page" for a mail screen, "api" for a mail HTTP route, else null. Server functions are matched by module elsewhere. */
export function mailNetworkPath(pathname: string): "page" | "api" | null {
  const path = ((pathname || "/").split("?")[0] || "/").replace(/\/+$/, "") || "/";
  const under = (p: string) => path === p || path.startsWith(p + "/");
  if (under("/me/inbox") || under("/me/mail-settings") || under("/inbox")) return "page";
  // The Microsoft sign-in callback is a browser navigation back from Microsoft: show the page, not JSON.
  if (under("/api/mail-oauth")) return "page";
  if (under("/api/mail")) return "api";
  return null;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" };

export function mailOffNetworkPage(): Response {
  const body = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CROK Mail</title>
<body style="margin:2rem;font-family:sans-serif;background:#1c1f22;color:#e8e6e3;max-width:36rem">
<h1 style="font-size:1.25rem">Mail is home-only</h1>
<p>${escapeHtml(MAIL_HOME_ONLY_TEXT)}</p>
<p>Everything else in CROK still works from here. <a href="/me" style="color:#8ab4f8">Back to ME</a></p>
</body>
</html>
`;
  return new Response(body, { status: 403, headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE } });
}

export function mailOffNetworkJson(): Response {
  return new Response(JSON.stringify({ error: MAIL_OFF_NETWORK, code: MAIL_OFF_NETWORK_CODE }), {
    status: 403,
    headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE },
  });
}
