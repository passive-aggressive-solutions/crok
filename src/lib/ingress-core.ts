/**
 * Ingress class for one request, and the remote-gate decision.
 * LAN is the office Caddy listener. Tunnel and unknown are remote.
 * Unknown stays remote even when the client address is inside an office CIDR.
 */
import { timingSafeEqual, createHash } from "node:crypto";
import { trustedClientIp } from "./client-ip.ts";
import { careersRoute, isCareersRequest } from "./careers-core.ts";
import type { GateMode, GatePlace, IngressClass } from "./remote-gate-copy.ts";

export type { GateMode, GatePlace, IngressClass };

type Env = Record<string, string | undefined>;

export const INGRESS_HEADER = "x-crok-ingress";

/**
 * Machine and service routes. The remote gate does not apply.
 * Each one authenticates with its own bearer, cron secret, device token, or webhook signature.
 */
export const MACHINE_API_PATHS = [
  "/api/coder-runner",
  "/api/demo-wipe",
  "/api/deploy-events",
  "/api/forgejo-webhook",
  "/api/gpu",
  "/api/gpu-queue",
  "/api/health",
  "/api/ingest",
  "/api/job-feed",
  "/api/knox-sweep",
  "/api/pid-step",
  "/api/pipeline-peer",
  "/api/pipeline-runner-status",
  "/api/price-cutover",
  "/api/recruit-scan",
  "/api/seeker-sweep",
  "/api/edgekit-queue",
  "/api/storage-usage",
  "/api/telemetry-prune",
  "/api/ups",
  "/api/v1/estimating/$",
  "/api/volume-agent",
] as const;

/**
 * Desk and sign-in API routes. The remote gate applies on the app host.
 * `/api/auth/$` covers every Better Auth path under `/api/auth/`.
 */
export const GATED_API_PATHS = [
  "/api/accred-logo",
  "/api/acct-file",
  "/api/ai-chat-stream",
  "/api/approval-file",
  "/api/auth/$",
  "/api/call-ring",
  "/api/chat-file",
  "/api/chat-live",
  "/api/pipeline-live",
  "/api/company-export",
  "/api/company-map-tiles",
  "/api/drawing-file",
  "/api/e2e-touch",
  "/api/feedback-file",
  "/api/helper-ask",
  "/api/ice",
  "/api/letterhead-logo",
  "/api/mail-oauth/microsoft/callback",
  "/api/note-image",
  "/api/rtc/token",
  "/api/shell-notices",
  "/api/software-file",
  "/api/weather",
  "/api/windows/launch",
  "/api/windows/tunnel/$ticket",
] as const;

/**
 * Paths the careers host serves. They are public only on that host.
 * The same paths on the app host are the desk (`/`, `/jobs`, `/terms`).
 */
export const PUBLIC_CAREERS_PATHS = [
  "/",
  "/confirm",
  "/interview",
  "/sitemap.xml",
  "/robots.txt",
  "/privacy",
  "/jobs",
  "/terms",
  "/jobs/state/ky",
  "/jobs/listing/1",
  "/c/example",
  "/c/example/jobs/1",
] as const;

const MACHINE = new Set<string>(MACHINE_API_PATHS);

export function normalizePath(pathname: string): string {
  const path = pathname.split("?")[0]?.split("#")[0] ?? "/";
  if (path.length > 1 && path.endsWith("/")) return path.slice(0, -1);
  return path || "/";
}

export function isMachinePath(pathname: string): boolean {
  const path = normalizePath(pathname);
  if (MACHINE.has(path)) return true;
  return path === "/api/v1" || path.startsWith("/api/v1/");
}

/**
 * Careers host: every path (that host never serves the desk).
 * App host: machine routes only. A careers-shaped path on the app host is the desk.
 */
export function isRemoteGateExempt(pathname: string, hosts: (string | null | undefined)[], env: Env): boolean {
  if (isCareersRequest(hosts, env)) return true;
  return isMachinePath(pathname);
}

/** True when this path is one the careers host actually answers. */
export function isPublicCareersPath(pathname: string): boolean {
  return careersRoute(normalizePath(pathname)).kind !== "not_found";
}

function configured(raw: string | undefined): string {
  const value = String(raw ?? "").trim();
  if (!value || /^change_me$/i.test(value)) return "";
  return value;
}

/** Empty, blank, and CHANGE_ME are not a secret. Comparison is constant time. */
export function ingressSecretsEqual(presented: string, expected: string): boolean {
  const left = createHash("sha256").update(presented, "utf8").digest();
  const right = createHash("sha256").update(expected, "utf8").digest();
  const same = timingSafeEqual(left, right);
  return presented.length > 0 && expected.length > 0 && same;
}

export function classifyIngress(input: {
  presentedSecret: string;
  expectedSecret: string;
  cfRay: string;
  cfConnectingIp: string;
}): IngressClass {
  const expected = configured(input.expectedSecret);
  const presented = input.presentedSecret.trim();
  const cloudflare = Boolean(input.cfRay.trim() || input.cfConnectingIp.trim());
  const valid = ingressSecretsEqual(presented, expected);
  // A Cloudflare request that also carries the LAN secret is a spoofed header.
  if (valid && !cloudflare) return "lan";
  if (cloudflare) return "tunnel";
  return "unknown";
}

function ipv4ToInt(ip: string): number | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!match) return null;
  const parts = [1, 2, 3, 4].map((index) => {
    const text = match[index]!;
    if (text.length > 1 && text.startsWith("0")) return -1;
    return Number(text);
  });
  if (parts.some((part) => part < 0 || part > 255)) return null;
  return (((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0);
}

export type OfficeCidr = { base: number; mask: number; text: string };

/** IPv4 CIDRs. A bare address means /32. Invalid entries are dropped. */
export function parseOfficeCidrs(raw: string | undefined): OfficeCidr[] {
  const out: OfficeCidr[] = [];
  for (const part of String(raw ?? "").split(/[\s,]+/)) {
    const item = part.trim();
    if (!item) continue;
    const [addr, bitsRaw] = item.split("/");
    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    if (!addr || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const ip = ipv4ToInt(addr);
    if (ip === null) continue;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    out.push({ base: (ip & mask) >>> 0, mask, text: item });
  }
  return out;
}

export function ipInOfficeCidrs(ip: string, cidrs: readonly OfficeCidr[]): boolean {
  const value = ipv4ToInt(ip.trim());
  if (value === null) return false;
  return cidrs.some((cidr) => (value & cidr.mask) >>> 0 === cidr.base);
}

/**
 * Tunnel becomes office only when CROK_OFFICE_CIDRS is non-empty and the
 * trusted client IP is inside it. Unknown stays remote.
 */
export function gatePlace(ingress: IngressClass, trustedIp: string, cidrs: readonly OfficeCidr[]): GatePlace {
  if (ingress === "lan") return "office";
  if (ingress === "tunnel" && cidrs.length > 0 && ipInOfficeCidrs(trustedIp, cidrs)) return "office";
  return "remote";
}

export function parseGateMode(raw: string | undefined): { mode: GateMode; invalid: boolean } {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "" || value === "report") return { mode: "report", invalid: false };
  if (value === "off" || value === "enforce") return { mode: value, invalid: false };
  return { mode: "report", invalid: true };
}

export type IngressView = {
  ingress: IngressClass;
  place: GatePlace;
  mode: GateMode;
  invalidMode: boolean;
  trustedIp: string;
  configReady: boolean;
  teamDomain: string;
  audience: string;
  secret: string;
};

export function readIngressView(headers: Headers, socketAddress: string, env: Env = process.env): IngressView {
  const mode = parseGateMode(env.CROK_REMOTE_GATE);
  const secret = configured(env.CROK_INGRESS_SECRET);
  const cidrs = parseOfficeCidrs(env.CROK_OFFICE_CIDRS);
  const ingress = classifyIngress({
    presentedSecret: headers.get(INGRESS_HEADER) ?? "",
    expectedSecret: secret,
    cfRay: headers.get("cf-ray") ?? "",
    cfConnectingIp: headers.get("cf-connecting-ip") ?? "",
  });
  const trustedIp = trustedClientIp(headers, socketAddress);
  const teamDomain = configured(env.CROK_ACCESS_TEAM_DOMAIN);
  const audience = configured(env.CROK_ACCESS_AUD);
  return {
    ingress,
    place: gatePlace(ingress, trustedIp, cidrs),
    mode: mode.mode,
    invalidMode: mode.invalid,
    trustedIp,
    configReady: false,
    teamDomain,
    audience,
    secret,
  };
}

export type GateJwt = "ok" | "missing" | "invalid";

export type GateDecision = {
  action: "allow" | "would_refuse" | "refuse";
  reason: string;
  ingress: IngressClass;
  place: GatePlace;
  mode: GateMode;
};

/**
 * Office allows the desk. Remote needs a valid Access JWT.
 * A signed-in person also needs the stored Developer flag.
 * Someone who is not signed in yet can open sign-in when the JWT is valid.
 */
export function decideRemoteGate(input: {
  mode: GateMode;
  place: GatePlace;
  ingress: IngressClass;
  configReady: boolean;
  jwt: GateJwt;
  signedIn: boolean;
  developerFlag: boolean;
  lookupError: boolean;
}): GateDecision {
  const base = { ingress: input.ingress, place: input.place, mode: input.mode };
  if (input.mode === "off" || input.place === "office") {
    return { ...base, action: "allow", reason: "" };
  }
  let reason = "";
  if (input.lookupError) reason = "session_lookup";
  else if (!input.configReady) reason = "access_config";
  else if (input.jwt === "missing") reason = "jwt_missing";
  else if (input.jwt === "invalid") reason = "jwt_invalid";
  else if (input.signedIn && !input.developerFlag) reason = "developer_flag";
  if (!reason) return { ...base, action: "allow", reason: "" };
  return { ...base, action: input.mode === "enforce" ? "refuse" : "would_refuse", reason };
}
