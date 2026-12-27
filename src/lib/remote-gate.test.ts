import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { SignJWT, exportJWK, importJWK } from "jose";
import { MACHINE_API_PATHS, PUBLIC_CAREERS_PATHS } from "./ingress-core.ts";
import {
  REFUSAL_MESSAGE,
  gateLogLine,
  handleRemoteGate,
  resetRemoteGateWarnings,
  machineLoopback,
  purgeRemoteGateAudit,
  recentWouldRefuse,
  remoteGateKeepDays,
  wouldRefuseCount,
  writeGateAudit,
  type AuditRow,
  type GateDeps,
  type GateInput,
} from "./remote-gate.ts";
import { remoteGateCountLine, remoteGateCountVisible, remoteGatePlaceLine, remoteGateRecentLine } from "./remote-gate-copy.ts";

const SECRET = "cd".repeat(32);
const TEAM = "test-team.cloudflareaccess.com";
const AUD = "aud-test-0123456789abcdef";
const ISSUER = `https://${TEAM}`;

type Seen = { audits: AuditRow[]; logs: string[]; warns: string[]; flagFor: string[] };

function env(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    CROK_REMOTE_GATE: "enforce",
    CROK_INGRESS_SECRET: SECRET,
    CROK_ACCESS_TEAM_DOMAIN: TEAM,
    CROK_ACCESS_AUD: AUD,
    CAREERS_HOST: "careers.example.test",
    ...extra,
  };
}

function request(path: string, headers: Record<string, string>, socketAddress = "127.0.0.1"): GateInput {
  return { url: new URL(path, "https://app.example.test"), headers: new Headers(headers), socketAddress };
}

function deps(seen: Seen, extra: Partial<GateDeps> = {}): GateDeps {
  return {
    env: env(),
    readSession: async () => ({ userId: "user-1", email: "ada@example.com" }),
    developerFlag: async (userId) => {
      seen.flagFor.push(userId);
      return false;
    },
    audit: async (row) => {
      seen.audits.push(row);
    },
    log: (line) => seen.logs.push(line),
    warn: (line) => seen.warns.push(line),
    warnedAt: new Map(),
    ...extra,
  };
}

function blank(): Seen {
  return { audits: [], logs: [], warns: [], flagFor: [] };
}

const cookie = { cookie: "__Host-grok-auth.session_token=session-token-value" };

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = await exportJWK(pair.publicKey);
const signingKey = { privateKey: pair.privateKey, jwk: { ...publicJwk, alg: "RS256" as const, use: "sig", kid: "gate-test" } };

async function accessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sub: "person-1" })
    .setProtectedHeader({ alg: "RS256", kid: "gate-test" })
    .setIssuer(ISSUER)
    .setAudience(AUD)
    .setIssuedAt(now - 5)
    .setExpirationTime(now + 300)
    .sign(signingKey.privateKey);
}

function keyGetter() {
  return async () => importJWK(signingKey.jwk, "RS256");
}

afterEach(() => {
  resetRemoteGateWarnings();
});

describe("remote gate behavior", () => {
  it("allows the office LAN without the Developer flag", async () => {
    const seen = blank();
    const response = await handleRemoteGate(
      request("/me", { ...cookie, "x-crok-ingress": SECRET }, ["192", "168", "15", "11"].join(".")),
      deps(seen),
    );
    assert.equal(response, null);
    assert.equal(seen.audits.length, 0);
    assert.equal(seen.flagFor.length, 0);
  });

  it("would-refuse a tunnel without the flag in report, and refuses it in enforce", async () => {
    const token = await accessToken();
    const headers = { ...cookie, "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.8", "cf-access-jwt-assertion": token };
    const report = blank();
    const allowed = await handleRemoteGate(request("/me", headers), deps(report, { env: env({ CROK_REMOTE_GATE: "report" }), getKey: keyGetter() }));
    assert.equal(allowed, null);
    assert.equal(report.audits[0]?.action, "would_refuse");
    assert.equal(report.audits[0]?.reason, "developer_flag");
    assert.equal(report.audits[0]?.ingress, "tunnel");
    assert.equal(report.audits[0]?.userId, "user-1");
    assert.equal("email" in (report.audits[0] ?? {}), false);
    assert.equal(report.audits[0]?.trustedIp, "203.0.113.8");
    assert.match(report.logs[0] ?? "", /would_refuse/);
    assert.doesNotMatch(report.logs[0] ?? "", /ada@example.com/);

    const enforce = blank();
    const refused = await handleRemoteGate(request("/me", headers), deps(enforce, { getKey: keyGetter() }));
    assert.equal(refused?.status, 403);
    const page = await refused!.text();
    assert.match(page, new RegExp(REFUSAL_MESSAGE));
    assert.doesNotMatch(page, /developer_flag|stack|at remote-gate/);
    assert.equal(enforce.audits[0]?.action, "refuse");
    assert.equal(enforce.audits[0]?.reason, "developer_flag");
  });

  it("allows tunnel sign-in when the Access JWT is valid and nobody is signed in", async () => {
    const seen = blank();
    const response = await handleRemoteGate(
      request("/login", { "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.8", "cf-access-jwt-assertion": await accessToken() }),
      deps(seen, { getKey: keyGetter() }),
    );
    assert.equal(response, null);
    assert.equal(seen.audits.length, 0);
    assert.equal(seen.flagFor.length, 0);
  });

  it("allows a tunnel with the flag and a valid Access JWT", async () => {
    const token = await accessToken();
    const seen = blank();
    const response = await handleRemoteGate(
      request("/me", { ...cookie, "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.8", "cf-access-jwt-assertion": token }),
      deps(seen, {
        getKey: keyGetter(),
        developerFlag: async (userId) => {
          seen.flagFor.push(userId);
          return true;
        },
      }),
    );
    assert.equal(response, null);
    assert.deepEqual(seen.flagFor, ["user-1"]);
    assert.equal(seen.audits.length, 0);
  });

  it("refuses a tunnel with the flag when the Access JWT is missing", async () => {
    const seen = blank();
    const response = await handleRemoteGate(
      request("/login", { ...cookie, "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.8" }),
      deps(seen, {
        developerFlag: async () => true,
      }),
    );
    assert.equal(response?.status, 403);
    assert.equal(seen.audits[0]?.reason, "jwt_missing");
    assert.equal(seen.audits[0]?.path, "/login");
  });

  it("does not gate loopback machine traffic", async () => {
    for (const socket of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      const seen = blank();
      const response = await handleRemoteGate(
        request("/login", { ...cookie }, socket),
        deps(seen, { env: env({ CROK_REMOTE_GATE: "enforce", CROK_ACCESS_TEAM_DOMAIN: "", CROK_ACCESS_AUD: "" }) }),
      );
      assert.equal(response, null, socket);
      assert.equal(seen.audits.length, 0, socket);
      assert.equal(seen.logs.length, 0, socket);
      assert.equal(seen.warns.length, 0, socket);
    }
    assert.equal(machineLoopback("127.0.0.1", new Headers()), true);
    assert.equal(machineLoopback("::1", new Headers()), true);
    assert.equal(machineLoopback(["192", "168", "15", "11"].join("."), new Headers()), false);
    assert.equal(machineLoopback("127.0.0.1", new Headers({ "cf-ray": "ray-1" })), false);
    const remote = blank();
    const refused = await handleRemoteGate(
      request("/login", { "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.8" }, "127.0.0.1"),
      deps(remote, { env: env({ CROK_REMOTE_GATE: "enforce", CROK_ACCESS_TEAM_DOMAIN: "", CROK_ACCESS_AUD: "" }) }),
    );
    assert.equal(refused?.status, 403);
    assert.equal(remote.audits.length, 1);
  });

  it("writes one journal line when later hits only bump the count", async () => {
    const seen = blank();
    let calls = 0;
    const headers = { ...cookie, "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.8" };
    const audit = async (row: AuditRow) => {
      seen.audits.push(row);
      calls += 1;
      return { inserted: calls === 1 };
    };
    const gate = { env: env({ CROK_REMOTE_GATE: "report" }), audit };
    await handleRemoteGate(request("/me", headers), deps(seen, gate));
    await handleRemoteGate(request("/desk", headers), deps(seen, gate));
    assert.equal(seen.audits.length, 2);
    assert.equal(seen.logs.length, 1);
    assert.doesNotMatch(seen.logs[0] ?? "", /ada@example.com/);
  });

  it("does nothing when the gate is off", async () => {
    const seen = blank();
    const response = await handleRemoteGate(
      request("/me", { ...cookie, "cf-ray": "ray-1" }),
      deps(seen, { env: env({ CROK_REMOTE_GATE: "off" }) }),
    );
    assert.equal(response, null);
    assert.equal(seen.audits.length, 0);
    assert.equal(seen.logs.length, 0);
  });

  it("fails closed for remote requests when Access settings are missing in enforce, and records them in report", async () => {
    const missing = { CROK_ACCESS_TEAM_DOMAIN: "", CROK_ACCESS_AUD: "" };
    const warnedAt = new Map<string, number>();
    const report = blank();
    const allowed = await handleRemoteGate(
      request("/me", { "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.8" }),
      deps(report, { env: env({ CROK_REMOTE_GATE: "report", ...missing }), warnedAt, now: () => 1_700_000_000_000 }),
    );
    assert.equal(allowed, null);
    assert.equal(report.audits[0]?.reason, "access_config");
    assert.match(report.warns.join("\n"), /CROK_ACCESS_TEAM_DOMAIN or CROK_ACCESS_AUD is unset/);
    assert.match(report.warns.join("\n"), /Report mode allows/);

    const again = blank();
    await handleRemoteGate(
      request("/desk", { "cf-ray": "ray-2", "cf-connecting-ip": "203.0.113.9" }),
      deps(again, { env: env({ CROK_REMOTE_GATE: "report", ...missing }), warnedAt, now: () => 1_700_000_000_000 + 30 * 60 * 1000 }),
    );
    assert.equal(again.warns.length, 0);

    const later = blank();
    await handleRemoteGate(
      request("/me", { "cf-ray": "ray-3", "cf-connecting-ip": "203.0.113.10" }),
      deps(later, { env: env({ CROK_REMOTE_GATE: "report", ...missing }), warnedAt, now: () => 1_700_000_000_000 + 61 * 60 * 1000 }),
    );
    assert.equal(later.warns.length, 1);

    const enforce = blank();
    const refused = await handleRemoteGate(
      request("/me", { "cf-ray": "ray-1" }),
      deps(enforce, { env: env(missing) }),
    );
    assert.equal(refused?.status, 403);
    assert.equal(enforce.audits[0]?.reason, "access_config");
    assert.match(enforce.warns.join("\n"), /Enforce mode refuses/);
  });

  it("treats a spoofed LAN secret on the tunnel as remote", async () => {
    const seen = blank();
    const response = await handleRemoteGate(
      request("/me", { "x-crok-ingress": SECRET, "cf-ray": "ray-spoof", "cf-connecting-ip": "203.0.113.8" }),
      deps(seen),
    );
    assert.equal(response?.status, 403);
    assert.equal(seen.audits[0]?.ingress, "tunnel");
  });

  it("uses an office CIDR for a tunnel address and not for unknown", async () => {
    const seen = blank();
    const office = await handleRemoteGate(
      request("/me", { "cf-ray": "ray-1", "cf-connecting-ip": "203.0.113.20" }),
      deps(seen, { env: env({ CROK_OFFICE_CIDRS: "203.0.113.0/24" }) }),
    );
    assert.equal(office, null);
    assert.equal(seen.audits.length, 0);

    const unknown = blank();
    const refused = await handleRemoteGate(
      request("/me", {}, "203.0.113.20"),
      deps(unknown, { env: env({ CROK_OFFICE_CIDRS: "203.0.113.0/24" }) }),
    );
    assert.equal(refused?.status, 403);
    assert.equal(unknown.audits[0]?.ingress, "unknown");
  });

  it("leaves public careers routes and machine endpoints alone", async () => {
    for (const path of PUBLIC_CAREERS_PATHS) {
      const seen = blank();
      const response = await handleRemoteGate(
        request(path, { host: "careers.example.test", "cf-ray": "ray-1" }),
        deps(seen),
      );
      assert.equal(response, null, path);
      assert.equal(seen.audits.length, 0, path);
    }
    const appJobs = await handleRemoteGate(request("/jobs", { host: "app.example.test", "cf-ray": "ray-1" }), deps(blank()));
    assert.equal(appJobs?.status, 403);
    for (const path of MACHINE_API_PATHS) {
      const seen = blank();
      const response = await handleRemoteGate(request(path, { host: "app.example.test", "cf-ray": "ray-1" }), deps(seen));
      assert.equal(response, null, path);
      assert.equal(seen.audits.length, 0, path);
    }
    const signIn = await handleRemoteGate(
      request("/api/auth/sign-in/email", { host: "app.example.test", "cf-ray": "ray-1" }),
      deps(blank()),
    );
    assert.equal(signIn?.status, 403);
  });

  it("does not treat a forwarded careers host as an exemption on the app", async () => {
    const response = await handleRemoteGate(
      request("/me", { host: "app.example.test", "x-forwarded-host": "careers.example.test", "cf-ray": "ray-1" }),
      deps(blank()),
    );
    assert.equal(response?.status, 403);
  });

  it("still refuses when the audit write fails, and the log line has no stack", async () => {
    const seen = blank();
    const response = await handleRemoteGate(
      request("/me?token=one-time", { "cf-ray": "ray-1" }),
      deps(seen, {
        audit: async () => {
          throw new Error("db down");
        },
      }),
    );
    assert.equal(response?.status, 403);
    assert.match(seen.warns.join("\n"), /audit write failed/);
    const line = gateLogLine({
      userId: "user-1",
      ingress: "tunnel",
      reason: "jwt_missing",
      trustedIp: "203.0.113.8",
      path: "/me",
      action: "refuse",
    });
    assert.match(line, /ingress=tunnel/);
    assert.match(line, /user=user-1/);
    assert.doesNotMatch(line, /@|stack|eyJ/);
  });

  it("fails closed when the session cannot be read", async () => {
    const seen = blank();
    const response = await handleRemoteGate(
      request("/me", { ...cookie, "cf-ray": "ray-1", "cf-access-jwt-assertion": await accessToken() }),
      deps(seen, {
        getKey: keyGetter(),
        readSession: async () => {
          throw new Error("db down");
        },
      }),
    );
    assert.equal(response?.status, 403);
    assert.equal(seen.audits[0]?.reason, "session_lookup");
  });

  it("writes the refusal the migration table stores", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    try {
      const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0233_remote_gate_audit.sql"), "utf8").replace(
        /^set local [^;]+;\s*/gim,
        "",
      );
      await db.exec(sql);
      const later = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0234_remote_gate_audit_window.sql"), "utf8").replace(
        /^set local [^;]+;\s*/gim,
        "",
      );
      await db.exec(later);
      await db.exec(`create table "user" (id text primary key, email text)`);
      await db.exec(`insert into "user" (id, email) values ('user-1', 'ada@example.com')`);
      const q = async (text: string, params?: unknown[]) => (await db.query(text, params)).rows as Array<Record<string, unknown>>;
      const row: AuditRow = {
        userId: "user-1",
        ingress: "tunnel",
        reason: "jwt_missing",
        trustedIp: "203.0.113.8",
        path: "/login",
        action: "refuse",
      };
      assert.equal((await writeGateAudit(q, row)).inserted, true);
      assert.equal(await wouldRefuseCount(q), 0);
      assert.equal((await writeGateAudit(q, { ...row, action: "would_refuse", reason: "developer_flag", path: "/me" })).inserted, true);
      assert.equal((await writeGateAudit(q, { ...row, action: "would_refuse", reason: "developer_flag", path: "/desk" })).inserted, false);
      assert.equal(await wouldRefuseCount(q), 2);
      const stored = await q(`select email, hit_count, path from remote_gate_audit where action = 'would_refuse'`);
      assert.equal(stored.length, 1);
      assert.equal(stored[0]?.email, "");
      assert.equal(Number(stored[0]?.hit_count), 2);
      assert.equal(stored[0]?.path, "/desk");
      const recent = await recentWouldRefuse(q);
      assert.equal(recent[0]?.email, "ada@example.com");
      assert.equal(recent[0]?.userId, "user-1");
      assert.equal(recent[0]?.hits, 2);
      await q(`update remote_gate_audit set at = now() - interval '11 minutes', last_at = now() - interval '11 minutes' where action = 'would_refuse'`);
      assert.equal((await writeGateAudit(q, { ...row, action: "would_refuse", reason: "developer_flag" })).inserted, true);
      const aged = await q(`update remote_gate_audit set last_at = now() - interval '91 days' returning 1 as n`);
      assert.equal(aged.length >= 1, true);
      assert.equal(await purgeRemoteGateAudit(q, undefined), aged.length);
      assert.equal(await purgeRemoteGateAudit(q, "0"), 0);
    } finally {
      await db.close();
    }
  });

  it("counts would-refuse rows and shows them to an owner or admin", async () => {
    assert.equal(await wouldRefuseCount(async () => [{ n: 4 }]), 4);
    assert.equal(await wouldRefuseCount(async () => { throw new Error('relation "remote_gate_audit" does not exist'); }), null);
    assert.equal(remoteGateCountVisible({ isOwner: true, role: "estimator" }), true);
    assert.equal(remoteGateCountVisible({ isDeveloper: true, role: "estimator" }), true);
    assert.equal(remoteGateCountVisible({ role: "admin" }), true);
    assert.equal(remoteGateCountVisible({ role: "owner" }), true);
    assert.equal(remoteGateCountVisible({ role: "it_admin" }), true);
    assert.equal(remoteGateCountVisible({ role: "developer" }), true);
    assert.equal(remoteGateCountVisible({ role: "estimator" }), false);
    assert.equal(remoteGatePlaceLine("remote", "report"), "Office / remote: remote. Gate: report.");
    assert.equal(remoteGateCountLine(4), "Would refuse, last 24 hours: 4.");
    assert.equal(remoteGateKeepDays(undefined), 90);
    assert.equal(remoteGateKeepDays(""), null);
    assert.equal(remoteGateKeepDays("0"), null);
    assert.equal(remoteGateKeepDays("30"), 30);
    assert.equal(remoteGateKeepDays("nope"), 90);
    assert.equal(
      remoteGateRecentLine({ email: "ada@example.com", userId: "user-1", ingress: "tunnel", reason: "developer_flag", trustedIp: "203.0.113.8", hits: 3 }),
      "ada@example.com · tunnel · developer_flag · 203.0.113.8 · 3",
    );
    assert.equal(
      remoteGateRecentLine({ email: "", userId: "", ingress: "unknown", reason: "access_config", trustedIp: "203.0.113.8", hits: 1 }),
      "Not signed in · unknown · access_config · 203.0.113.8",
    );
  });

  it("reads the stored Developer flag and not an email list", () => {
    const server = readFileSync(join(import.meta.dirname, "remote-gate.server.ts"), "utf8");
    assert.match(server, /developerFlagOn/);
    assert.doesNotMatch(server, /isDeveloperEmail|DEVELOPER_EMAILS/);
    const gate = readFileSync(join(import.meta.dirname, "remote-gate.ts"), "utf8");
    assert.doesNotMatch(gate, /isDeveloperEmail|DEVELOPER_EMAILS/);
  });
});
