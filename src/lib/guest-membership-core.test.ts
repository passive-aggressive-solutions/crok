/**
 * CROK guest membership: signed notes line, verification, and the one visibility rule.
 * Synthetic keys and guests only.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  MEMBER_PREFIX,
  canonicalMemberString,
  keysMatch,
  memberLines,
  parsePrivateKey,
  parsePublicKey,
  signMemberLine,
  stripMemberLines,
  verifyMemberNotes,
  withMemberLine,
  type MemberClaim,
} from "./guest-membership-core.ts";
import { filterGuests, membershipNotice, membershipScope } from "./guest-membership-rules.ts";
import { checkGuests, forgetMembership, readMembership, type PveReader } from "./guest-membership.server.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const pair = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const pubPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const privPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const claim: MemberClaim = {
  cluster: "lab",
  vmid: 871,
  kind: "lxc",
  module: "app",
  version: "1",
  issuedAt: "2026-12-10T20:00:00.000Z",
};
const guest = { cluster: "lab", vmid: 871, kind: "lxc" as const };

describe("signed membership line", () => {
  const line = signMemberLine(claim, pair.privateKey);

  it("has the documented shape and verifies for the guest it was signed for", () => {
    assert.match(line, /^crok-member: v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const r = verifyMemberNotes(line, guest, pair.publicKey);
    assert.equal(r.status, "member");
    if (r.status === "member") assert.deepEqual(r.claim, claim);
  });

  it("refuses the same line copied onto another VMID", () => {
    assert.deepEqual(verifyMemberNotes(line, { ...guest, vmid: 872 }, pair.publicKey), {
      status: "invalid",
      reason: "wrong-guest",
    });
    assert.deepEqual(verifyMemberNotes(line, { ...guest, kind: "qemu" }, pair.publicKey), {
      status: "invalid",
      reason: "wrong-guest",
    });
  });

  it("refuses a tampered VMID inside the payload", () => {
    const [head, payload, sig] = line.slice(MEMBER_PREFIX.length).trim().split(".");
    const body = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
    body.v = 872;
    const forged = `${MEMBER_PREFIX} ${head}.${Buffer.from(JSON.stringify(body)).toString("base64url")}.${sig}`;
    assert.deepEqual(verifyMemberNotes(forged, { ...guest, vmid: 872 }, pair.publicKey), {
      status: "invalid",
      reason: "bad-signature",
    });
  });

  it("refuses a line signed for another cluster", () => {
    assert.deepEqual(verifyMemberNotes(line, { ...guest, cluster: "elsewhere" }, pair.publicKey), {
      status: "invalid",
      reason: "wrong-cluster",
    });
  });

  it("reports a missing line, and treats an empty cluster as the standalone name", () => {
    assert.deepEqual(verifyMemberNotes("", guest, pair.publicKey), { status: "missing" });
    assert.deepEqual(verifyMemberNotes("Web server\nowner: ops", guest, pair.publicKey), { status: "missing" });
    assert.deepEqual(verifyMemberNotes(null, guest, pair.publicKey), { status: "missing" });
    const solo = signMemberLine({ ...claim, cluster: "standalone" }, pair.privateKey);
    assert.equal(verifyMemberNotes(solo, { ...guest, cluster: "" }, pair.publicKey).status, "member");
  });

  it("refuses a line from another key, and anything with no key or a bad key", () => {
    const foreign = signMemberLine(claim, other.privateKey);
    assert.deepEqual(verifyMemberNotes(foreign, guest, pair.publicKey), { status: "invalid", reason: "bad-signature" });
    assert.deepEqual(verifyMemberNotes(line, guest, null), { status: "invalid", reason: "no-key" });
    assert.equal(parsePublicKey("not a key"), null);
    assert.equal(parsePublicKey(""), null);
    assert.equal(parsePublicKey(privPem), null, "a private key is not accepted as the public key");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 });
    assert.equal(parsePublicKey(rsa.publicKey.export({ type: "spki", format: "pem" }).toString()), null);
    assert.equal(parsePrivateKey(rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString()), null);
    assert.equal(parsePrivateKey(pubPem), null);
    assert.throws(() => signMemberLine(claim, pair.publicKey));
  });

  it("refuses damaged lines", () => {
    for (const bad of [
      "crok-member: v1",
      "crok-member: v2.abc.def",
      "crok-member: v1.!!!.???",
      `crok-member: v1.${Buffer.from("{}").toString("base64url")}.${Buffer.alloc(64).toString("base64url")}`,
      `crok-member: v1.${Buffer.from("not json").toString("base64url")}.${Buffer.alloc(64).toString("base64url")}`,
    ]) {
      assert.deepEqual(verifyMemberNotes(bad, guest, pair.publicKey), { status: "invalid", reason: "malformed" }, bad);
    }
  });

  it("reads multi-line Markdown notes and keeps the other text on sign and revoke", () => {
    const notes = `# CROK app\n\nRuns the desk.\n- \`${line}\`\nmore text`;
    assert.equal(memberLines(notes).length, 1);
    assert.equal(verifyMemberNotes(notes, guest, pair.publicKey).status, "member");
    const both = `${signMemberLine(claim, other.privateKey)}\r\n${line}\n`;
    assert.equal(verifyMemberNotes(both, guest, pair.publicKey).status, "member", "any one good line counts");
    assert.equal(stripMemberLines(notes), "# CROK app\n\nRuns the desk.\nmore text");
    const replaced = withMemberLine(`Old notes\n${signMemberLine(claim, other.privateKey)}`, line);
    assert.equal(replaced, `Old notes\n\n${line}`);
    assert.equal(memberLines(replaced).length, 1);
    assert.equal(withMemberLine("", line), line);
    assert.equal(stripMemberLines(line), "");
  });

  it("accepts the public key as PEM, raw base64, and base64 SPKI, and checks the pair", () => {
    const der = pair.publicKey.export({ type: "spki", format: "der" });
    const raw = der.subarray(der.length - 32);
    for (const text of [pubPem, pubPem.replace(/\n/g, "\\n"), raw.toString("base64"), raw.toString("base64url"), der.toString("base64")]) {
      const key = parsePublicKey(text);
      assert.ok(key, text.slice(0, 20));
      assert.equal(verifyMemberNotes(line, guest, key).status, "member");
    }
    const priv = parsePrivateKey(privPem)!;
    assert.equal(keysMatch(priv, pair.publicKey), true);
    assert.equal(keysMatch(priv, other.publicKey), false);
  });

  it("signs a canonical string that names every bound field", () => {
    const text = canonicalMemberString(claim);
    for (const part of ["crok-member-v1", "lab", "871", "lxc", "app", "1", claim.issuedAt]) assert.ok(text.split("\n").includes(part), part);
    assert.throws(() => signMemberLine({ ...claim, module: "Bad Name" }, pair.privateKey));
    assert.throws(() => signMemberLine({ ...claim, vmid: 0 }, pair.privateKey));
  });
});

describe("visibility rule", () => {
  const rows = [
    { id: "a", member: true },
    { id: "b", member: false },
  ];
  it("non-owners see members only, and nothing when membership cannot be checked", () => {
    assert.deepEqual(filterGuests(rows, { state: "verified", owner: false, showNonMembers: true }).map((r) => r.id), ["a"]);
    assert.deepEqual(filterGuests(rows, { state: "not-configured", owner: false, showNonMembers: false }), []);
    assert.deepEqual(filterGuests(rows, { state: "unverifiable", owner: false, showNonMembers: true }), []);
    assert.match(membershipNotice({ state: "not-configured", owner: false, showNonMembers: false }, 0)!, /not configured/);
  });
  it("the owner sees members, non-members only with the switch, and everything with a warning when unset", () => {
    assert.deepEqual(filterGuests(rows, { state: "verified", owner: true, showNonMembers: false }).map((r) => r.id), ["a"]);
    assert.deepEqual(filterGuests(rows, { state: "verified", owner: true, showNonMembers: true }).map((r) => r.id), ["a", "b"]);
    assert.deepEqual(filterGuests(rows, { state: "not-configured", owner: true, showNonMembers: false }).map((r) => r.id), ["a", "b"]);
    assert.match(membershipNotice({ state: "not-configured", owner: true, showNonMembers: false }, 0)!, /none to anyone else/);
    assert.match(membershipNotice({ state: "verified", owner: true, showNonMembers: false }, 1)!, /^1 non-CROK guest is not in this list/);
    assert.equal(membershipNotice({ state: "verified", owner: false, showNonMembers: false }, 3), null, "a non-owner is not told what is hidden");
  });
  it("builds one step-up scope per selection, in any order", () => {
    assert.equal(
      membershipScope("sign", [{ node: "node2", vmid: 872 }, { node: "node1", vmid: 871 }]),
      membershipScope("sign", [{ node: "node1", vmid: 871 }, { node: "node2", vmid: 872 }]),
    );
    assert.notEqual(membershipScope("sign", [{ node: "node1", vmid: 871 }]), membershipScope("revoke", [{ node: "node1", vmid: 871 }]));
  });
});

describe("server read", () => {
  const signed = signMemberLine(claim, pair.privateKey);
  const host = { baseUrl: "https://pve.test:8006", fingerprint: "0".repeat(64) };
  const reader = (notes: Record<number, string>, calls: string[] = []): PveReader => ({
    hosts: [host],
    get: async (_h, path) => {
      calls.push(path);
      if (path === "/api2/json/cluster/status") return { ok: true, status: 200, body: { data: [{ type: "cluster", name: "lab" }] } };
      const m = /\/(lxc|qemu)\/(\d+)\/config$/.exec(path);
      if (!m) return { ok: false, status: 404, error: "HTTP 404" };
      const vmid = Number(m[2]);
      if (!(vmid in notes)) return { ok: false, status: 500, error: "HTTP 500" };
      return { ok: true, status: 200, body: { data: { description: notes[vmid], digest: "d" } } };
    },
  });
  const guests = [
    { node: "node1", vmid: 871, kind: "lxc" as const },
    { node: "node1", vmid: 872, kind: "lxc" as const },
    { node: "node2", vmid: 900, kind: "qemu" as const },
  ];

  it("fails closed with no key, and checks each guest's notes with a key", async () => {
    forgetMembership();
    const none = await readMembership(guests, { reader: reader({}), env: {} });
    assert.equal(none.state, "not-configured");
    const env = { CROK_GUEST_MEMBER_PUBLIC_KEY: pubPem };
    const calls: string[] = [];
    const r = await readMembership(guests, { reader: reader({ 871: signed, 872: signed }, calls), env });
    assert.equal(r.state, "verified");
    assert.equal(r.cluster, "lab");
    assert.equal(r.checks.get("node1:lxc:871")?.status, "member");
    assert.equal(r.checks.get("node1:lxc:872")?.status, "invalid", "a copied line fails");
    assert.equal(r.checks.get("node2:qemu:900")?.status, "unread", "unreadable notes are not a member");
    const before = calls.length;
    await checkGuests(reader({ 871: signed }, calls), guests.slice(0, 1), { cluster: "lab", publicKey: parsePublicKey(pubPem) });
    assert.equal(calls.length, before, "a fresh check is cached");
    forgetMembership();
  });

  it("with Proxmox unreachable a configured key is unverifiable, not open", async () => {
    forgetMembership();
    const r = await readMembership(guests, { reader: null, env: { CROK_GUEST_MEMBER_PUBLIC_KEY: pubPem } });
    assert.equal(r.state, "unverifiable");
  });
});

describe("every Proxmox guest list goes through the filter", () => {
  it("guest readers are only used by files that apply the membership rule", () => {
    const listers: Record<string, RegExp> = {
      "src/lib/infrastructure.ts": /readPveCluster\(/,
      "src/lib/pipeline.server.ts": /discoverContainers\(/,
    };
    for (const [file, reader] of Object.entries(listers)) {
      const src = read(file);
      assert.match(src, reader, file);
      assert.match(src, /filterGuests\(/, `${file} filters guests`);
      assert.match(src, /readMembership\(/, `${file} checks membership`);
    }
    // Pipeline's snapshot rows come from the database, so they are filtered too.
    const pipeline = read("src/lib/pipeline.server.ts");
    assert.match(pipeline, /allSnaps\.filter\(gate\.keep\)/);
    // The hourly sampler stores metrics; it does not list guests to a person.
    assert.doesNotMatch(read("src/lib/pipeline-snapshots.ts"), /createServerFn/);
  });

  it("the admin server functions check the software owner before reading", () => {
    const src = read("src/lib/guest-membership.ts");
    for (const fn of ["getGuestMembership", "signGuestMembers", "revokeGuestMembers"]) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      assert.ok(start >= 0, fn);
      const next = src.indexOf("export const ", start + 20);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.ok(body.indexOf("assertOps(") >= 0, fn);
      assert.ok(body.indexOf("assertOps(") < body.indexOf("import("), fn);
    }
    assert.match(src, /softwareOwner !== true/);
    const admin = read("src/lib/guest-membership-admin.server.ts");
    assert.ok(admin.indexOf("commitMajorStep(") < admin.indexOf("writeGuestNotes(reader"), "the grant is spent before a write");
    assert.match(admin, /"cluster\.membership"/);
  });

  it("never logs or returns the signing key", () => {
    for (const file of ["src/lib/guest-membership.server.ts", "src/lib/guest-membership-admin.server.ts", "src/lib/guest-membership.ts"]) {
      assert.doesNotMatch(read(file), /console\./, file);
    }
    assert.doesNotMatch(read("src/lib/guest-membership.ts"), /signingKeyFile:/);
  });
});
