/**
 * CROK guest membership. A Proxmox guest (container or VM) is listed on CROK screens only
 * when its Proxmox notes carry one line signed by the install's Ed25519 key:
 *
 *   crok-member: v1.<base64url payload>.<base64url signature>
 *
 * The signature covers a canonical string built from the payload: cluster name, VMID, guest
 * type, module name, module version, and the time it was signed. A VMID range is not trusted.
 * The line copied onto another guest fails, because that guest's VMID (or type, or cluster)
 * is not the one that was signed.
 *
 * Pure: node:crypto only. No network, no environment, no logging. The private key never
 * passes through here except as a KeyObject handed in by the server for signing.
 */
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";

export const MEMBER_PREFIX = "crok-member:";
export const MEMBER_VERSION = "v1";
const CANON_TAG = "crok-member-v1";

export type GuestKind = "lxc" | "qemu";

export type MemberClaim = {
  /** Proxmox cluster name from /cluster/status (or the standalone fallback). */
  cluster: string;
  vmid: number;
  kind: GuestKind;
  /** CROK module or role, for example "app", "db", "office". */
  module: string;
  version: string;
  /** ISO time the line was signed. */
  issuedAt: string;
};

export type MemberCheck =
  | { status: "member"; claim: MemberClaim }
  | { status: "missing" }
  | {
      status: "invalid";
      reason: "no-key" | "malformed" | "bad-signature" | "wrong-guest" | "wrong-cluster";
    };

export type GuestIdentity = { cluster: string; vmid: number; kind: GuestKind };

/** Cluster name used when Proxmox reports no cluster (a single standalone node). */
export const STANDALONE_CLUSTER = "standalone";

const MODULE_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const CLUSTER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function cleanCluster(name: string | null | undefined): string {
  const t = String(name ?? "").trim();
  return t || STANDALONE_CLUSTER;
}

export function validModuleName(name: string): boolean {
  return MODULE_RE.test(name);
}

export function validVersion(v: string): boolean {
  return VERSION_RE.test(v);
}

function validClaim(c: unknown): c is MemberClaim {
  if (!c || typeof c !== "object") return false;
  const r = c as Record<string, unknown>;
  return (
    typeof r.cluster === "string" &&
    CLUSTER_RE.test(r.cluster) &&
    typeof r.vmid === "number" &&
    Number.isInteger(r.vmid) &&
    r.vmid > 0 &&
    r.vmid < 1_000_000_000 &&
    (r.kind === "lxc" || r.kind === "qemu") &&
    typeof r.module === "string" &&
    MODULE_RE.test(r.module) &&
    typeof r.version === "string" &&
    VERSION_RE.test(r.version) &&
    typeof r.issuedAt === "string" &&
    r.issuedAt.length <= 40 &&
    Number.isFinite(Date.parse(r.issuedAt))
  );
}

/** The exact bytes that are signed. Field order is fixed here, not by JSON key order. */
export function canonicalMemberString(c: MemberClaim): string {
  return [CANON_TAG, c.cluster, String(c.vmid), c.kind, c.module, c.version, c.issuedAt].join("\n");
}

function b64u(buf: Buffer): string {
  return buf.toString("base64url");
}

function fromB64u(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    return Buffer.from(text, "base64url");
  } catch {
    return null;
  }
}

function isEd25519(key: KeyObject | null | undefined, type: "public" | "private"): key is KeyObject {
  return Boolean(key) && key!.type === type && key!.asymmetricKeyType === "ed25519";
}

/**
 * Public key from env text: a PEM block, base64 SPKI DER, or base64 / base64url raw 32 bytes.
 * Returns null for anything that is not an Ed25519 public key.
 */
export function parsePublicKey(text: string | null | undefined): KeyObject | null {
  const t = String(text ?? "").trim();
  if (!t) return null;
  // A private key pasted here would work (Node derives the public half), but it does not
  // belong in the public variable. Refuse it so the mistake is visible.
  if (/PRIVATE KEY/i.test(t)) return null;
  try {
    if (t.includes("-----BEGIN")) {
      const key = createPublicKey(t.replace(/\\n/g, "\n"));
      return isEd25519(key, "public") ? key : null;
    }
    const raw = Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (raw.length === 32) {
      const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]);
      const key = createPublicKey({ key: der, format: "der", type: "spki" });
      return isEd25519(key, "public") ? key : null;
    }
    const key = createPublicKey({ key: raw, format: "der", type: "spki" });
    return isEd25519(key, "public") ? key : null;
  } catch {
    return null;
  }
}

/** Private key from a PEM (PKCS#8) file's text. Null when it is not Ed25519. */
export function parsePrivateKey(pem: string | null | undefined): KeyObject | null {
  const t = String(pem ?? "").trim();
  if (!t.includes("-----BEGIN")) return null;
  try {
    const key = createPrivateKey(t);
    return isEd25519(key, "private") ? key : null;
  } catch {
    return null;
  }
}

/** True when the private key signs for this public key. Used at sign time and by doctor. */
export function keysMatch(privateKey: KeyObject, publicKey: KeyObject): boolean {
  try {
    const probe = Buffer.from("crok-member-key-check");
    return verify(null, probe, publicKey, sign(null, probe, privateKey));
  } catch {
    return false;
  }
}

export function signMemberLine(claim: MemberClaim, privateKey: KeyObject): string {
  if (!validClaim(claim)) throw new Error("That membership claim is not valid.");
  if (!isEd25519(privateKey, "private")) throw new Error("The signing key is not an Ed25519 private key.");
  const payload = {
    c: claim.cluster,
    v: claim.vmid,
    k: claim.kind,
    m: claim.module,
    r: claim.version,
    t: claim.issuedAt,
  };
  const sig = sign(null, Buffer.from(canonicalMemberString(claim), "utf8"), privateKey);
  return `${MEMBER_PREFIX} ${MEMBER_VERSION}.${b64u(Buffer.from(JSON.stringify(payload), "utf8"))}.${b64u(sig)}`;
}

/**
 * Lines in the notes that start with the prefix. Proxmox stores notes as Markdown, so a
 * line may arrive wrapped in backticks or with a list marker; both are tolerated.
 */
export function memberLines(notes: string | null | undefined): string[] {
  const out: string[] = [];
  for (const raw of String(notes ?? "").split(/\r?\n/)) {
    const t = raw.trim().replace(/^[-*]\s+/, "").replace(/^`+|`+$/g, "").trim();
    if (t.toLowerCase().startsWith(MEMBER_PREFIX)) out.push(t);
  }
  return out;
}

function decodeLine(line: string): { claim: MemberClaim; sig: Buffer } | null {
  const body = line.slice(MEMBER_PREFIX.length).trim();
  const parts = body.split(".");
  if (parts.length !== 3 || parts[0] !== MEMBER_VERSION) return null;
  const payloadBuf = fromB64u(parts[1]!);
  const sig = fromB64u(parts[2]!);
  if (!payloadBuf || !sig || sig.length !== 64) return null;
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(payloadBuf.toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!p || typeof p !== "object") return null;
  const claim = { cluster: p.c, vmid: p.v, kind: p.k, module: p.m, version: p.r, issuedAt: p.t };
  if (!validClaim(claim)) return null;
  return { claim, sig };
}

/**
 * Checks the guest's notes. A guest is a member when at least one line verifies against the
 * public key and names this cluster, VMID, and guest type. With no key, nothing is a member.
 */
export function verifyMemberNotes(
  notes: string | null | undefined,
  guest: GuestIdentity,
  publicKey: KeyObject | null,
): MemberCheck {
  const lines = memberLines(notes);
  if (!lines.length) return { status: "missing" };
  if (!isEd25519(publicKey, "public")) return { status: "invalid", reason: "no-key" };
  let worst: Extract<MemberCheck, { status: "invalid" }>["reason"] = "malformed";
  const rank = { malformed: 0, "bad-signature": 1, "wrong-cluster": 2, "wrong-guest": 3, "no-key": 4 } as const;
  const note = (r: typeof worst) => {
    if (rank[r] > rank[worst]) worst = r;
  };
  for (const line of lines) {
    const decoded = decodeLine(line);
    if (!decoded) {
      note("malformed");
      continue;
    }
    let ok = false;
    try {
      ok = verify(null, Buffer.from(canonicalMemberString(decoded.claim), "utf8"), publicKey, decoded.sig);
    } catch {
      ok = false;
    }
    if (!ok) {
      note("bad-signature");
      continue;
    }
    if (decoded.claim.cluster !== cleanCluster(guest.cluster)) {
      note("wrong-cluster");
      continue;
    }
    if (decoded.claim.vmid !== guest.vmid || decoded.claim.kind !== guest.kind) {
      note("wrong-guest");
      continue;
    }
    return { status: "member", claim: decoded.claim };
  }
  return { status: "invalid", reason: worst };
}

/** Notes with every membership line removed. Other text is kept as written. */
export function stripMemberLines(notes: string | null | undefined): string {
  const kept = String(notes ?? "")
    .split(/\r?\n/)
    .filter((raw) => memberLines(raw).length === 0);
  while (kept.length && !kept[kept.length - 1]!.trim()) kept.pop();
  return kept.join("\n");
}

/** Notes with any old membership line replaced by this one, at the end. */
export function withMemberLine(notes: string | null | undefined, line: string): string {
  const rest = stripMemberLines(notes);
  return rest ? `${rest}\n\n${line}` : line;
}

export const MEMBER_REASON_TEXT: Record<Extract<MemberCheck, { status: "invalid" }>["reason"], string> = {
  "no-key": "Has a membership line, but no verification key is set on this server.",
  malformed: "The membership line is damaged.",
  "bad-signature": "The membership line was not signed by this install's key.",
  "wrong-guest": "The membership line was signed for a different guest (copied).",
  "wrong-cluster": "The membership line was signed for a different cluster.",
};

export {
  filterGuests,
  membershipNotice,
  membershipScope,
  type GuestVisibility,
  type MembershipState,
} from "./guest-membership-rules.ts";
