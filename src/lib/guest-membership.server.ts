/**
 * Server side of CROK guest membership. Reads guest notes from Proxmox with the read-only
 * metrics token, checks the signed line, and (owner action only) writes or removes it with
 * a separate notes token. Values stay on the server. Nothing here logs a key or a token.
 *
 * Environment (empty and CHANGE_ME are unset):
 *   CROK_GUEST_MEMBER_PUBLIC_KEY        Ed25519 public key (PEM, base64 SPKI, or base64 raw).
 *   CROK_GUEST_MEMBER_SIGNING_KEY_FILE  Path to the Ed25519 private key (PEM). Mode 0600 or 0640.
 *   CROK_PVE_MEMBER_TOKEN_ID            Proxmox token that may edit guest notes.
 *   CROK_PVE_MEMBER_TOKEN_SECRET        Its secret.
 */
import { readFile } from "node:fs/promises";
import type { KeyObject } from "node:crypto";
import { isConfigured } from "../../scripts/config-registry.mjs";
import { readMetricsEnv } from "./pipeline-env.ts";
import { liveGet, type PveGet } from "./pipeline-pve.ts";
import { pinnedRequest } from "./pipeline-tls.ts";
import { pveAuthHeader, redactSecrets, type PinnedHost } from "./pipeline-core.ts";
import {
  cleanCluster,
  keysMatch,
  parsePrivateKey,
  parsePublicKey,
  verifyMemberNotes,
  type GuestKind,
  type MemberCheck,
  type MembershipState,
} from "./guest-membership-core.ts";

export type GuestRef = { node: string; vmid: number; kind: GuestKind };

export type MemberEnv = {
  publicKey: KeyObject | null;
  /** The variable is set, even if the value is not a valid key. */
  publicKeySet: boolean;
  signingKeyFile: string;
  writeTokenId: string;
  writeTokenSecret: string;
};

function val(env: NodeJS.ProcessEnv, name: string): string {
  return isConfigured(env[name]) ? String(env[name]).trim() : "";
}

export function readMemberEnv(env: NodeJS.ProcessEnv = process.env): MemberEnv {
  const pub = val(env, "CROK_GUEST_MEMBER_PUBLIC_KEY");
  return {
    publicKey: parsePublicKey(pub),
    publicKeySet: Boolean(pub),
    signingKeyFile: val(env, "CROK_GUEST_MEMBER_SIGNING_KEY_FILE"),
    writeTokenId: val(env, "CROK_PVE_MEMBER_TOKEN_ID"),
    writeTokenSecret: val(env, "CROK_PVE_MEMBER_TOKEN_SECRET"),
  };
}

/** Reads the signing key for one sign action. The key is not cached or returned to a client. */
export async function loadSigningKey(m: MemberEnv): Promise<KeyObject> {
  if (!m.signingKeyFile) throw new Error("The membership signing key file is not set on this server.");
  if (!m.publicKey) throw new Error("The membership public key is not set on this server.");
  let text = "";
  try {
    text = await readFile(m.signingKeyFile, "utf8");
  } catch {
    throw new Error("The membership signing key file could not be read.");
  }
  const key = parsePrivateKey(text);
  text = "";
  if (!key) throw new Error("The membership signing key file is not an Ed25519 private key.");
  if (!keysMatch(key, m.publicKey)) throw new Error("The signing key does not match the public key on this server.");
  return key;
}

export type PveReader = { hosts: PinnedHost[]; get: PveGet };

export function metricsReader(getOverride?: PveGet): PveReader | null {
  const env = readMetricsEnv();
  if (!env.pve.ok) return null;
  return { hosts: env.pve.hosts, get: getOverride ?? liveGet(env.pve.tokenId, env.pve.tokenSecret) };
}

function guestPath(g: GuestRef): string {
  return `/api2/json/nodes/${encodeURIComponent(g.node)}/${g.kind}/${g.vmid}/config`;
}

export async function readGuestConfig(
  r: PveReader,
  g: GuestRef,
): Promise<{ ok: true; description: string; digest: string } | { ok: false }> {
  for (const host of r.hosts) {
    const res = await r.get(host, guestPath(g));
    if (!res.ok) continue;
    const data = (res.body as { data?: Record<string, unknown> } | null)?.data;
    if (!data || typeof data !== "object") continue;
    return {
      ok: true,
      description: typeof data.description === "string" ? data.description : "",
      digest: typeof data.digest === "string" ? data.digest : "",
    };
  }
  return { ok: false };
}

let clusterCache: { at: number; name: string } | null = null;

/** Cluster name from /cluster/status, cached for five minutes. */
export async function readClusterName(r: PveReader, now = Date.now()): Promise<string | null> {
  if (clusterCache && now - clusterCache.at < 5 * 60_000) return clusterCache.name;
  for (const host of r.hosts) {
    const res = await r.get(host, "/api2/json/cluster/status");
    if (!res.ok) continue;
    const rows = (res.body as { data?: unknown[] } | null)?.data;
    const cluster = Array.isArray(rows)
      ? (rows.find((x) => x && typeof x === "object" && (x as { type?: unknown }).type === "cluster") as
          | { name?: unknown }
          | undefined)
      : undefined;
    const name = cleanCluster(typeof cluster?.name === "string" ? cluster.name : "");
    clusterCache = { at: now, name };
    return name;
  }
  return null;
}

export type GuestCheck = MemberCheck | { status: "unread" };

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; check: GuestCheck }>();

function cacheKey(cluster: string, g: GuestRef): string {
  return `${cluster}|${g.node}|${g.kind}|${g.vmid}`;
}

export function guestKey(g: GuestRef): string {
  return `${g.node}:${g.kind}:${g.vmid}`;
}

/** Drop cached checks after a sign or revoke so the next read sees the new notes. */
export function forgetMembership(): void {
  cache.clear();
  clusterCache = null;
}

/**
 * Membership for each guest. Notes are read once per guest per minute. A guest whose notes
 * cannot be read is "unread", which the filter treats as not a member.
 */
export async function checkGuests(
  r: PveReader,
  guests: readonly GuestRef[],
  opts: { cluster: string; publicKey: KeyObject | null; now?: number },
): Promise<Map<string, GuestCheck>> {
  const now = opts.now ?? Date.now();
  const out = new Map<string, GuestCheck>();
  const todo: GuestRef[] = [];
  for (const g of guests) {
    const hit = cache.get(cacheKey(opts.cluster, g));
    if (hit && now - hit.at < TTL_MS) out.set(guestKey(g), hit.check);
    else todo.push(g);
  }
  let cursor = 0;
  async function worker() {
    while (cursor < todo.length) {
      const g = todo[cursor++]!;
      let check: GuestCheck;
      try {
        const cfg = await readGuestConfig(r, g);
        check = cfg.ok
          ? verifyMemberNotes(cfg.description, { cluster: opts.cluster, vmid: g.vmid, kind: g.kind }, opts.publicKey)
          : { status: "unread" };
      } catch {
        check = { status: "unread" };
      }
      out.set(guestKey(g), check);
      if (check.status !== "unread") cache.set(cacheKey(opts.cluster, g), { at: now, check });
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, todo.length) }, () => worker()));
  return out;
}

export type MembershipRead = {
  state: MembershipState;
  cluster: string;
  checks: Map<string, GuestCheck>;
};

/** One call for every screen: is membership usable, and which guests are members. */
export async function readMembership(
  guests: readonly GuestRef[],
  opts: { reader?: PveReader | null; cluster?: string | null; env?: NodeJS.ProcessEnv } = {},
): Promise<MembershipRead> {
  const m = readMemberEnv(opts.env);
  if (!m.publicKey) return { state: "not-configured", cluster: cleanCluster(opts.cluster), checks: new Map() };
  const reader = opts.reader === undefined ? metricsReader() : opts.reader;
  if (!reader) return { state: "unverifiable", cluster: cleanCluster(opts.cluster), checks: new Map() };
  const cluster = opts.cluster ? cleanCluster(opts.cluster) : await readClusterName(reader);
  if (!cluster) return { state: "unverifiable", cluster: cleanCluster(opts.cluster), checks: new Map() };
  const checks = await checkGuests(reader, guests, { cluster, publicKey: m.publicKey });
  return { state: "verified", cluster, checks };
}

export function isMember(read: MembershipRead, g: GuestRef): boolean {
  return read.checks.get(guestKey(g))?.status === "member";
}

/** Writes the guest's notes with the notes token. Uses the digest so a concurrent edit is not lost. */
export async function writeGuestNotes(
  hosts: readonly PinnedHost[],
  m: MemberEnv,
  g: GuestRef,
  description: string,
  digest: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!m.writeTokenId || !m.writeTokenSecret) return { ok: false, error: "The Proxmox notes token is not set on this server." };
  const form = new URLSearchParams();
  if (description) form.set("description", description);
  else form.set("delete", "description");
  if (digest) form.set("digest", digest);
  let last = "Proxmox did not answer.";
  for (const host of hosts) {
    try {
      const res = await pinnedRequest(`${host.baseUrl}${guestPath(g)}`, host.fingerprint, {
        method: "PUT",
        headers: {
          authorization: pveAuthHeader(m.writeTokenId, m.writeTokenSecret),
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      });
      if (res.status >= 200 && res.status < 300) return { ok: true };
      if (res.status === 401 || res.status === 403) return { ok: false, error: `Proxmox refused the notes token (HTTP ${res.status}).` };
      last = `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500) return { ok: false, error: `Proxmox refused the change (${last}).` };
    } catch (err) {
      last = redactSecrets(err instanceof Error ? err.message : last, [m.writeTokenSecret, m.writeTokenId]);
    }
  }
  return { ok: false, error: last };
}
