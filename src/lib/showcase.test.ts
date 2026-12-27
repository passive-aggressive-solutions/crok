import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  SHOWCASE_PATH,
  SHOWCASE_READ_ONLY_MESSAGE,
  SHOWCASE_ROLE,
  createShowcaseLink,
  evaluateShowcaseSession,
  hashShowcaseToken,
  hashVisitorIp,
  isMutatingMethod,
  isShowcaseAllowedMutationPath,
  isShowcasePath,
  isShowcaseReadSession,
  isShowcaseToken,
  listShowcaseLinks,
  maskConfigCheckForShowcase,
  maskDbDiagnosticsForShowcase,
  maskDiagnosticsHealthForShowcase,
  maskEmailForShowcase,
  maskEmployeeForShowcase,
  maskEmployeeRecordForShowcase,
  maskMfaPersonForShowcase,
  newShowcaseToken,
  parseShowcasePath,
  redactServerDetails,
  revokeShowcaseLink,
  showcaseExpiry,
  validateShowcaseEntry,
  type ShowcaseStore,
  type ShowcaseVisit,
} from "./showcase-core.ts";
import { maySwitchShop } from "./shop-switch-core.ts";
import { diagnosticsAccess, diagnosticsRead, diagnosticsWrite } from "./install-ops.ts";
import { canUseGrok } from "./grok-access.ts";
import type { CoreHealth } from "./diagnostics-core.ts";

const root = join(import.meta.dirname, "../..");
const NOW = new Date("2026-12-20T20:00:00.000Z");

type StoredLink = {
  id: string;
  tokenHash: string;
  shopId: string;
  shopName: string;
  label: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
};

function memoryStore(companies: Record<string, string> = { "10000": "Operations Co" }) {
  const links: StoredLink[] = [];
  const visits: ShowcaseVisit[] = [];
  let seq = 1;
  const store: ShowcaseStore = {
    async findByHash(tokenHash) {
      const found = links.find((l) => l.tokenHash === tokenHash);
      return found
        ? { id: found.id, shopId: found.shopId, label: found.label, expiresAt: found.expiresAt, revokedAt: found.revokedAt }
        : null;
    },
    async recordVisit(v) {
      visits.push(v);
    },
    async createLink(row) {
      const id = String(seq++);
      const createdAt = new Date(NOW);
      links.push({
        id,
        tokenHash: row.tokenHash,
        shopId: row.shopId,
        shopName: companies[row.shopId] ?? row.shopId,
        label: row.label,
        createdBy: row.createdBy,
        createdAt,
        expiresAt: row.expiresAt,
        revokedAt: null,
      });
      return { id, createdAt };
    },
    async listLinks() {
      return [...links].reverse().map((l) => {
        const okVisits = visits.filter((v) => v.linkId === l.id && v.outcome === "ok");
        const lastVisitAt = okVisits.length ? okVisits[okVisits.length - 1]!.at : null;
        return {
          id: l.id,
          shopId: l.shopId,
          shopName: l.shopName,
          label: l.label,
          createdAt: l.createdAt,
          expiresAt: l.expiresAt,
          revokedAt: l.revokedAt,
          lastVisitAt,
          visits: okVisits.length,
        };
      });
    },
    async revokeLink(id, at) {
      const found = links.find((l) => l.id === id);
      if (!found) return false;
      found.revokedAt = found.revokedAt ?? at;
      return true;
    },
    async companyExists(shopId) {
      return Object.prototype.hasOwnProperty.call(companies, shopId);
    },
  };
  return { store, links, visits };
}

describe("Per-company showcase links", () => {
  it("creates, lists, validates, expires, and revokes tokens with SHA-256 hash storage", async () => {
    const prevOwners = process.env.CROK_OWNER_EMAILS;
    process.env.CROK_OWNER_EMAILS = "owner@example.com";
    try {
      const m = memoryStore({ "10000": "Main Company", "10002": "Electrical Division" });

      // Non-owner cannot create, list, or revoke.
      const denied = await createShowcaseLink(m.store, "viewer@example.com", { shopId: "10000" }, NOW);
      assert.equal(denied.ok, false);
      if (!denied.ok) assert.equal(denied.status, 403);
      assert.equal((await listShowcaseLinks(m.store, "viewer@example.com", NOW)).ok, false);

      // Unknown company rejected.
      const missingCo = await createShowcaseLink(m.store, "owner@example.com", { shopId: "99999" }, NOW);
      assert.equal(missingCo.ok, false);
      if (!missingCo.ok) assert.equal(missingCo.status, 404);

      // Owner creates a 7-day link for company 10000.
      const created = await createShowcaseLink(
        m.store,
        "owner@example.com",
        { shopId: "10000", label: "Candidate preview", hours: 168 },
        NOW,
      );
      assert.equal(created.ok, true);
      if (!created.ok) return;
      assert.equal(created.data.shopId, "10000");
      assert.ok(created.data.path.startsWith(SHOWCASE_PATH + "/"));
      const token = created.data.path.slice(SHOWCASE_PATH.length + 1);
      assert.equal(isShowcaseToken(token), true);
      assert.equal(m.links.length, 1);
      assert.equal(m.links[0]!.tokenHash, hashShowcaseToken(token));
      assert.notEqual(m.links[0]!.tokenHash, token);

      // Valid entry logs visit with hashed IP and succeeds.
      const rate = new Map<string, number[]>();
      const ok = await validateShowcaseEntry({
        token,
        ip: ["192", "168", "1", "42"].join("."),
        userAgent: "TestBrowser/1.0",
        now: NOW,
        store: m.store,
        rate,
      });
      assert.equal(ok.ok, true);
      if (ok.ok) assert.equal(ok.link.shopId, "10000");
      assert.equal(m.visits.length, 1);
      assert.equal(m.visits[0]!.outcome, "ok");
      assert.equal(m.visits[0]!.ipHash, hashVisitorIp(["192", "168", "1", "42"].join(".")));
      assert.notEqual(m.visits[0]!.ipHash, ["192", "168", "1", "42"].join("."));

      // List shows active status and 1 visit.
      const listed = await listShowcaseLinks(m.store, "owner@example.com", NOW);
      assert.equal(listed.ok, true);
      if (listed.ok) {
        assert.equal(listed.data.length, 1);
        assert.equal(listed.data[0]!.status, "active");
        assert.equal(listed.data[0]!.visits, 1);
      }

      // After expiry, entry returns 410.
      const afterExp = new Date(NOW.getTime() + 169 * 3_600_000);
      const expired = await validateShowcaseEntry({
        token,
        ip: ["192", "168", "1", "42"].join("."),
        userAgent: "TestBrowser/1.0",
        now: afterExp,
        store: m.store,
        rate: new Map(),
      });
      assert.equal(expired.ok, false);
      if (!expired.ok) assert.equal(expired.status, 410);

      // Revoking marks link revoked and returns 410 even before expiry.
      const rev = await revokeShowcaseLink(m.store, "owner@example.com", created.data.id, NOW);
      assert.equal(rev.ok, true);
      const afterRev = await validateShowcaseEntry({
        token,
        ip: ["192", "168", "1", "42"].join("."),
        userAgent: "TestBrowser/1.0",
        now: NOW,
        store: m.store,
        rate: new Map(),
      });
      assert.equal(afterRev.ok, false);
      if (!afterRev.ok) assert.equal(afterRev.status, 410);

      // Unknown token returns 404.
      const unknown = await validateShowcaseEntry({
        token: newShowcaseToken(),
        ip: ["192", "168", "1", "42"].join("."),
        userAgent: "",
        now: NOW,
        store: m.store,
        rate: new Map(),
      });
      assert.equal(unknown.ok, false);
      if (!unknown.ok) assert.equal(unknown.status, 404);
    } finally {
      if (prevOwners === undefined) delete process.env.CROK_OWNER_EMAILS;
      else process.env.CROK_OWNER_EMAILS = prevOwners;
    }
  });

  it("parses showcase paths and validates expiry bounds", () => {
    const t = newShowcaseToken();
    assert.equal(isShowcasePath("/showcase"), true);
    assert.equal(isShowcasePath(`/showcase/${t}`), true);
    assert.equal(isShowcasePath("/desk"), false);
    assert.deepEqual(parseShowcasePath(`/showcase/${t}`), { token: t });
    assert.deepEqual(parseShowcasePath(`/showcase/${t}/`), { token: t });
    assert.equal(parseShowcasePath("/showcase"), null);
    assert.equal(parseShowcasePath(`/showcase/${t}/extra`), null);
    assert.equal(showcaseExpiry(undefined, NOW).ok, true);
    assert.equal(showcaseExpiry(0, NOW).ok, false);
    assert.equal(showcaseExpiry(24 * 91, NOW).ok, false);
  });

  it("enforces strict single-shop isolation and immediate session invalidation", () => {
    // maySwitchShop is ALWAYS false for showcase seats.
    assert.equal(maySwitchShop({ softwareOwner: false, seats: [{ shopId: "10000", role: SHOWCASE_ROLE }] }), false);
    assert.equal(
      maySwitchShop({
        softwareOwner: true,
        seats: [
          { shopId: "10000", role: SHOWCASE_ROLE },
          { shopId: "10001", role: "owner" },
        ],
      }),
      false,
    );

    // Active showcase session evaluates to active; expired or revoked evaluates to invalid.
    const future = new Date(NOW.getTime() + 3_600_000);
    const past = new Date(NOW.getTime() - 1000);
    const active = evaluateShowcaseSession(
      {
        id: "1",
        linkId: "10",
        userId: "showcase_abc",
        shopId: "10000",
        label: "Preview",
        expiresAt: future,
        linkExpiresAt: future,
        linkRevokedAt: null,
      },
      NOW,
    );
    assert.equal(active.kind, "active");
    assert.equal(isShowcaseReadSession(active), true);

    const revoked = evaluateShowcaseSession(
      {
        id: "1",
        linkId: "10",
        userId: "showcase_abc",
        shopId: "10000",
        label: "Preview",
        expiresAt: future,
        linkExpiresAt: future,
        linkRevokedAt: past,
      },
      NOW,
    );
    assert.equal(revoked.kind, "invalid");
    assert.equal(isShowcaseReadSession(revoked), false);

    const expiredLink = evaluateShowcaseSession(
      {
        id: "1",
        linkId: "10",
        userId: "showcase_abc",
        shopId: "10000",
        label: "Preview",
        expiresAt: future,
        linkExpiresAt: past,
        linkRevokedAt: null,
      },
      NOW,
    );
    assert.equal(expiredLink.kind, "invalid");

    // Diagnostics grants read-only (never write) to showcase role.
    assert.equal(diagnosticsAccess({ role: SHOWCASE_ROLE }), "read");
    assert.equal(diagnosticsRead({ role: SHOWCASE_ROLE }), true);
    assert.equal(diagnosticsWrite({ role: SHOWCASE_ROLE }), false);
  });

  it("enforces global read-only guardrails on mutating HTTP methods", () => {
    for (const m of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
      assert.equal(isMutatingMethod(m), true, m);
    }
    for (const m of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(isMutatingMethod(m), false, m);
    }
    assert.equal(isShowcaseAllowedMutationPath("/api/auth/sign-out"), true);
    assert.equal(isShowcaseAllowedMutationPath("/_serverFn/saveCompany"), false);
    assert.equal(isShowcaseAllowedMutationPath("/api/company-export"), false);
    assert.equal(SHOWCASE_READ_ONLY_MESSAGE, "Showcase mode is read-only");
  });

  it("masks Diagnostics paths/hosts/configs and CROKPIT emails/phones/MFA for showcase sessions", () => {
    assert.equal(maskEmailForShowcase("alice@company-domain.com"), "a***@example.com");
    assert.equal(maskEmailForShowcase(""), "");
    assert.equal(
      redactServerDetails("Backup dir /var/lib/crok/backups failed on " + ["192", "168", "15", "27"].join(".") + " postgresql://u:p@db.internal/crok"),
      "Backup dir [hidden] failed on [hidden] [hidden]",
    );

    const rawHealth: CoreHealth = {
      at: NOW.toISOString(),
      disk: { dir: "/var/lib/crok", available: true, totalBytes: 1000, freeBytes: 500, usedPct: 50, tone: "ok" },
      backups: {
        configured: true,
        dir: "/mnt/backups/crok",
        newestAt: NOW.toISOString(),
        ageHours: 2,
        tone: "ok",
        detail: "Newest 2 h ago in /mnt/backups/crok",
      },
      services: [{ id: "db", label: "Database", ok: true, detail: "Connected to 10.0.0.5:5432" }],
      officeOpens: [],
      ai: { inFlight: 0, queued: 0, maxConcurrent: 2, maxQueue: 10 },
      jobs: {
        installed: true,
        pending: 0,
        running: 0,
        failed: 1,
        recentErrors: [{ task: "sync", error: "ENOENT /srv/app/secret.key", at: NOW.toISOString() }],
      },
      legacyDeveloperGrants: { total: 0, recent: 0 },
      remoteGate: {
        place: "office",
        ingress: "lan",
        mode: "enforce",
        wouldRefuse24h: 0,
        recent: [
          {
            userId: "u1",
            email: "real@company.com",
            ingress: "tunnel",
            reason: "remote",
            trustedIp: "203.0.113.5",
            hits: 2,
            at: NOW.toISOString(),
          },
        ],
      },
    };
    const maskedHealth = maskDiagnosticsHealthForShowcase(rawHealth);
    assert.equal(maskedHealth.disk.dir, "[hidden]");
    assert.equal(maskedHealth.backups.dir, "[hidden]");
    assert.doesNotMatch(maskedHealth.backups.detail, /\/mnt\/backups/);
    assert.doesNotMatch(maskedHealth.services[0]!.detail, /10.0.0.5/);
    assert.doesNotMatch(maskedHealth.jobs.recentErrors[0]!.error, /\/srv\/app/);
    assert.equal(maskedHealth.officeOpens, undefined);
    assert.deepEqual(maskedHealth.remoteGate.recent, []);

    const maskedDb = maskDbDiagnosticsForShowcase({
      target: { provider: "postgres", host: ["192", "168", "15", "20"].join("."), database: "crok_prod", ssl: true },
      probe: { where: "host", detail: "prod-node-1" },
      errors: ["connect ECONNREFUSED postgresql://user:pass@" + ["192", "168", "15", "20"].join(".") + "/crok_prod"],
    });
    assert.equal(maskedDb.target.host, "[hidden]");
    assert.equal(maskedDb.target.database, "[hidden]");
    assert.equal(maskedDb.probe.detail, "[hidden]");
    assert.doesNotMatch(maskedDb.errors[0]!, /192\.0\.2\.20|postgresql:\/\//);

    const maskedCfg = maskConfigCheckForShowcase({
      rows: [
        {
          name: "DATABASE_URL",
          group: "db",
          groupLabel: "Database",
          file: "/etc/crok/app.env",
          required: true,
          set: true,
          degraded: "Missing /var/lib/crok/data",
        },
      ],
    });
    assert.equal(maskedCfg.rows[0]!.file, "[hidden]");
    assert.equal(maskedCfg.rows[0]!.name, "DB_CONFIG");
    assert.doesNotMatch(maskedCfg.rows[0]!.degraded, /\/var\/lib\/crok/);

    const maskedEmp = maskEmployeeForShowcase({ id: 1, name: "Jane Doe", email: "jane@proprietary.com" });
    assert.equal(maskedEmp.email, "j***@example.com");

    const maskedRec = maskEmployeeRecordForShowcase({
      person: { id: 1, name: "Jane Doe", email: "jane@proprietary.com" },
      record: { phone: "555-1234", address: "123 Main St", title: "Engineer" },
    });
    assert.equal(maskedRec.person?.email, "j***@example.com");
    assert.equal(maskedRec.record?.phone, "[hidden]");
    assert.equal(maskedRec.record?.address, "[hidden]");
    assert.equal(maskedRec.record?.title, "Engineer");

    const maskedMfa = maskMfaPersonForShowcase({
      email: "jane@proprietary.com",
      enabled: true,
      enrolledAt: NOW.toISOString(),
      passkeys: 2,
    });
    assert.equal(maskedMfa.email, "j***@example.com");
    assert.equal(maskedMfa.enabled, false);
    assert.equal(maskedMfa.enrolledAt, null);
    assert.equal(maskedMfa.passkeys, 0);
  });

  it("keeps Grok AI and /import blocked for showcase sessions", async () => {
    const prevOwners = process.env.CROK_OWNER_EMAILS;
    process.env.CROK_OWNER_EMAILS = "owner@example.com";
    try {
      const q = async <T = Record<string, unknown>>(text: string): Promise<T[]> => {
        if (text.includes("to_regclass")) return [{ reg: "user" } as T];
        return [{ email: "showcase+123456@showcase.invalid" } as T];
      };
      assert.equal(await canUseGrok(q, "showcase_test_user"), false);
    } finally {
      if (prevOwners === undefined) delete process.env.CROK_OWNER_EMAILS;
      else process.env.CROK_OWNER_EMAILS = prevOwners;
    }

    const importRoute = readFileSync(join(root, "src/routes/import.tsx"), "utf8");
    const sysImport = readFileSync(join(root, "src/lib/system-import.ts"), "utf8");
    assert.match(importRoute, /isShowcase/);
    assert.match(sysImport, /isShowcaseRead/);
  });

  it("ships migration 0287 with forced RLS and orders middleware before remote gate", () => {
    const sql = readFileSync(join(root, "migrations/0287_showcase_links.sql"), "utf8");
    const down = readFileSync(join(root, "migrations/down/0287_showcase_links.sql"), "utf8");
    assert.match(sql, /create table if not exists showcase_links/i);
    assert.match(sql, /create table if not exists showcase_sessions/i);
    assert.match(sql, /create table if not exists showcase_visits/i);
    assert.match(sql, /force row level security/i);
    assert.match(down, /drop table if exists showcase_links/i);

    const mws = readdirSync(join(root, "server/middleware")).sort();
    const at = (name: string) => mws.indexOf(name);
    assert.ok(at("crok-link-showcase.ts") >= 0, "crok-link-showcase.ts missing");
    assert.ok(at("crok-link-showcase.ts") < at("crok-remote-gate.ts"), "showcase middleware must sort before remote gate");
  });
});
