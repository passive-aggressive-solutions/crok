import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INSTALL_OPS_DENIED,
  INSTALL_OPS_SEAT_SQL,
  canSeeDeploys,
  canSeeInstallOps,
} from "./install-ops.ts";
import {
  applyDirectoryPlan,
  directoryProtectedRefusal,
  parseDirectoryFile,
  planDirectoryImport,
} from "./directory-import-core.ts";
import { PROTECTED_SHOP_EMAIL, protectedShopEmails, setOwnerEmails } from "./shop.ts";
import { canOpenScreen, emptyGrants, screenByNo } from "./screens.ts";
import { revokedSessionGoesToSignIn, sessionRowLive } from "./auth/session-live.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const OWNERS = ["doug@install.test"];

describe("who may see install Diagnostics and Deploys", () => {
  it("allows the install owner and that shop's Owner and Admin", () => {
    assert.equal(canSeeInstallOps({ email: "Doug@install.test", ownerEmails: OWNERS }), true);
    assert.equal(
      canSeeInstallOps({
        email: "ada@install.test",
        ownerEmails: OWNERS,
        seats: [{ role: "admin", installShop: true }],
      }),
      true,
    );
    assert.equal(
      canSeeInstallOps({
        email: "pat@install.test",
        ownerEmails: OWNERS,
        seats: [{ role: "Owner", installShop: true }],
      }),
      true,
    );
    assert.equal(canSeeDeploys({ role: "it_admin" }), true);
    assert.equal(canSeeDeploys({ role: "owner" }), true);
  });

  it("refuses an employee, a PM, an estimator, and another company's admin", () => {
    const refused = [
      { label: "employee", role: "viewer" },
      { label: "pm", role: "project_manager" },
      { label: "estimator", role: "estimator" },
      { label: "outside admin", role: "admin" },
      { label: "outside owner", role: "owner" },
    ];
    for (const person of refused) {
      assert.equal(
        canSeeInstallOps({
          email: `${person.label}@example.test`,
          ownerEmails: OWNERS,
          seats: [{ role: person.role, installShop: person.label.startsWith("outside") ? false : true }],
        }),
        false,
        person.label,
      );
    }
    assert.equal(canSeeInstallOps({ email: "dev@example.com", ownerEmails: OWNERS, seats: [] }), false);
    assert.equal(canSeeDeploys({ role: "estimator" }), false);
    assert.equal(canSeeDeploys({}), false);
  });

  it("the seat query only matches Owner/Admin on the install owner's shop", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table "user" (id text primary key, email text);
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        email text,
        role text not null,
        active boolean not null default true
      );
    `);
    await db.exec(`
      insert into "user" (id, email) values
        ('owner-user', 'doug@install.test'),
        ('admin-user', 'ada@install.test'),
        ('emp-user', 'emp@install.test'),
        ('pm-user', 'pm@install.test'),
        ('est-user', 'est@install.test'),
        ('out-user', 'out@other.test');
      insert into employees (shop_id, user_id, email, role) values
        ('owner-user', 'owner-user', 'doug@install.test', 'owner'),
        ('owner-user', 'admin-user', 'ada@install.test', 'admin'),
        ('owner-user', 'emp-user', 'emp@install.test', 'viewer'),
        ('owner-user', 'pm-user', 'pm@install.test', 'project_manager'),
        ('owner-user', 'est-user', 'est@install.test', 'estimator'),
        ('other-shop', 'out-user', 'out@other.test', 'admin'),
        ('other-shop', 'out-owner', 'out-owner@other.test', 'owner');
    `);
    const seat = async (userId: string) =>
      (await db.query(INSTALL_OPS_SEAT_SQL, [userId, OWNERS])).rows;
    assert.equal((await seat("owner-user")).length, 1);
    assert.equal((await seat("admin-user")).length, 1);
    assert.equal((await seat("emp-user")).length, 0, "employee");
    assert.equal((await seat("pm-user")).length, 0, "pm");
    assert.equal((await seat("est-user")).length, 0, "estimator");
    assert.equal((await seat("out-user")).length, 0, "outside admin");
  });

  it("importing the install-owner email as admin does not grant install ops", async () => {
    setOwnerEmails(["doug@install.test"]);
    try {
      const protectedEmails = protectedShopEmails();
      assert.ok(protectedEmails.includes("doug@install.test"));
      assert.ok(protectedEmails.includes("dev@example.com"));
      const { PGlite } = await import("@electric-sql/pglite");
      const db = new PGlite();
      await db.exec(`
        create table "user" (id text primary key, email text);
        create table employees (
          id serial primary key,
          shop_id text not null,
          user_id text,
          name text,
          email text,
          role text not null,
          active boolean not null default true
        );
      `);
      await db.exec(`
        insert into "user" (id, email) values
          ('doug-user', 'doug@install.test'),
          ('ada-user', 'ada@install.test'),
          ('demo-owner', 'demo.owner@shop.test');
        insert into employees (shop_id, user_id, name, email, role) values
          ('demo-shop', 'demo-owner', 'Demo Owner', 'demo.owner@shop.test', 'owner');
      `);
      const allowed = ["admin", "estimator", "viewer"];
      const csv = [
        "Name,Email,Role",
        "Install Owner,Doug@install.test,admin",
        "Dev Seat,dev@example.com,estimator",
        "Pat,pat@shop.test,estimator",
      ].join("\n");
      const parsed = parseDirectoryFile("people.csv", csv, allowed);
      assert.equal(parsed.find((person) => person.email === "doug@install.test")?.role, "admin");
      assert.equal(directoryProtectedRefusal(parsed, protectedEmails), PROTECTED_SHOP_EMAIL);
      const plan = planDirectoryImport([], parsed, allowed, protectedEmails);
      assert.deepEqual(plan.add.map((person) => person.email), ["pat@shop.test"]);
      const q = async <T,>(text: string, params: unknown[] = []) => (await db.query(text, params)).rows as T[];
      const applied = await applyDirectoryPlan(
        q,
        "demo-shop",
        {
          add: [
            { name: "Install Owner", email: "doug@install.test", role: "admin", windowsLogin: "", licenseSeat: "" },
            { name: "Dev", email: "dev@example.com", role: "estimator", windowsLogin: "", licenseSeat: "" },
          ],
          update: [],
          skipped: 0,
        },
        [],
        protectedEmails,
      );
      assert.deepEqual(applied, { added: 0, updated: 0 });
      const written = await db.query<{ email: string }>(`select email from employees where shop_id = 'demo-shop'`);
      assert.deepEqual(written.rows.map((row) => row.email), ["demo.owner@shop.test"]);
      await db.exec(`
        insert into employees (shop_id, user_id, name, email, role, active) values
          ('demo-shop', null, 'Spoof', 'doug@install.test', 'admin', true);
      `);
      const seat = async (userId: string) => (await db.query(INSTALL_OPS_SEAT_SQL, [userId, OWNERS])).rows;
      assert.equal((await seat("demo-owner")).length, 0, "copied install-owner email");
      await db.exec(`update employees set user_id = 'demo-owner' where shop_id = 'demo-shop' and email = 'doug@install.test'`);
      assert.equal((await seat("demo-owner")).length, 0, "email on someone else's user id");
      await db.exec(`
        insert into employees (shop_id, user_id, name, email, role) values
          ('harbor', 'doug-user', 'Doug', 'doug@install.test', 'owner'),
          ('harbor', 'ada-user', 'Ada', 'ada@install.test', 'admin');
      `);
      assert.equal((await seat("doug-user")).length, 1, "install owner via user_id");
      assert.equal((await seat("ada-user")).length, 1, "admin of that shop via the owner's user_id");
      await db.exec(`update employees set active = false where shop_id = 'harbor' and user_id = 'doug-user'`);
      assert.equal((await seat("ada-user")).length, 0, "inactive owner user_id");
      assert.doesNotMatch(INSTALL_OPS_SEAT_SQL, /own\.email/);
      assert.match(INSTALL_OPS_SEAT_SQL, /own\.user_id = owner_user\.id/);
    } finally {
      setOwnerEmails([]);
    }
  });
});

describe("Diagnostics screens use one gate", () => {
  const diag = screenByNo(200)!;
  const deploys = screenByNo(210)!;
  const open = (role: string, extra: { isOwner?: boolean; isDeveloper?: boolean } = {}) =>
    [diag, deploys].map((screen) =>
      canOpenScreen(
        {
          isOwner: extra.isOwner === true,
          isDeveloper: extra.isDeveloper === true,
          role,
          access: { estimate: "admin" },
          grants: emptyGrants(),
          installOps: false,
        },
        screen,
      ),
    );

  it("refuses admin, IT, estimator, and viewer on both screens", () => {
    for (const role of ["admin", "it", "chief_estimator", "estimator", "viewer", "project_manager"]) {
      assert.deepEqual(open(role), [false, false], role);
    }
    assert.equal(diag.path, "/diagnostics");
    assert.equal(deploys.path, "/diagnostics/deploys");
    assert.notEqual(deploys.module, "home");
  });

  it("lets an owner look, and IT admin and developer open both screens", () => {
    assert.deepEqual(open("owner"), [true, true]);
    assert.deepEqual(open("estimator", { isOwner: true }), [true, true]);
    assert.deepEqual(open("it_admin"), [true, true]);
    assert.deepEqual(open("IT Admin"), [true, true]);
    assert.deepEqual(open("developer"), [true, true]);
    assert.deepEqual(open("viewer", { isDeveloper: true }), [true, true]);
  });
});

describe("Diagnostics server functions refuse anyone else", () => {
  const files: Record<string, string[]> = {
    "src/lib/diagnostics.ts": ["getDiagnostics", "getDiagnosticsAddons", "getCoreHealth", "getConfigCheck"],
    "src/lib/db-diagnostics.ts": ["getDbDiagnostics"],
    "src/lib/infrastructure.ts": ["getInfrastructure"],
    "src/lib/pings.ts": ["getRackHealth"],
    "src/lib/system-mail-settings.ts": ["testSystemMail"],
    "src/lib/writer-fault.ts": ["getIngestFault"],
    "src/lib/deploys.ts": ["getDeploysBoard", "getDeployDetail"],
    "src/lib/pipeline.ts": ["getPipelineTimeline", "getPipelineHosts", "saveLxcLabel"],
    "src/lib/guest-membership.ts": ["getGuestMembership", "signGuestMembers", "revokeGuestMembers"],
    "src/lib/mfa.ts": ["listMfaPeople", "resetMfa"],
  };

  for (const [file, fns] of Object.entries(files)) {
    it(`${file} checks install ops before it reads anything sensitive`, () => {
      const src = read(file);
      for (const fn of fns) {
        const start = src.indexOf(`export const ${fn} = createServerFn`);
        assert.ok(start >= 0, fn);
        const next = src.indexOf("export const ", start + 20);
        const body = src.slice(start, next < 0 ? undefined : next);
        const gate = body.search(/assertOps\(|assertDiagnosticsRead\(|assertDiagnosticsWrite\(|assertInstallOps\(/);
        assert.ok(gate >= 0, fn);
        const sqlAt = body.indexOf("getSql(");
        assert.ok(sqlAt < 0 || gate < sqlAt, fn);
        assert.match(src, /install-ops/, fn);
      }
    });
  }

  it("the rack probe does not run before the check", () => {
    const src = read("src/lib/infrastructure.ts");
    const start = src.indexOf("export const getInfrastructure");
    const body = src.slice(start);
    assert.ok(body.indexOf("assertOps(") >= 0 && body.indexOf("assertOps(") < body.indexOf("probeHost()"));
    assert.ok(body.indexOf("assertOps(") < body.indexOf("readRackPings()"));
    assert.match(src, /assertDiagnosticsRead/);
  });

  it("Deploys renders in the Diagnostics outlet, under the same layout gate", () => {
    const layout = read("src/routes/diagnostics.tsx");
    assert.match(layout, /<Outlet \/>/);
    assert.match(layout, /loadDiagnosticsGate/);
    assert.match(read("src/lib/diagnostics.ts"), /setResponseStatus\(403\)|assertDiagnosticsRead/);
    assert.match(read("src/lib/install-ops.server.ts"), /setResponseStatus\(403\)/);
    assert.match(read("src/routes/diagnostics.deploys.tsx"), /DeploysPage/);
    assert.match(read("src/routes/diagnostics.index.tsx"), /lazy\(\(\) =>\s*loadWithTimeout\(import\("@\/components\/infrastructure-diagnostics"\)/);
    assert.equal(INSTALL_OPS_DENIED.includes("install owner"), true);
  });
});

describe("a revoked session goes to sign-in", () => {
  it("an expired or missing session row is not live", () => {
    assert.equal(sessionRowLive(null), false);
    assert.equal(sessionRowLive({ id: "s", expiresAt: "2000-01-01T00:00:00Z" }, Date.parse("2026-01-01T00:00:00Z")), false);
    assert.equal(sessionRowLive({ id: "s", expiresAt: "2026-02-01T00:00:00Z" }, Date.parse("2026-01-01T00:00:00Z")), true);
  });
  it("Unauthorized is sign-in, and the session cookie is not cached", () => {
    assert.equal(revokedSessionGoesToSignIn("Unauthorized"), true);
    assert.equal(revokedSessionGoesToSignIn("MFA required"), false);
    const server = read("src/lib/auth/server.ts");
    assert.doesNotMatch(server, /cookieCache:\s*\{\s*enabled:\s*true/);
    assert.match(server, /cookieCache:\s*\{\s*enabled:\s*false/);
    assert.match(read("src/lib/auth/verify.server.ts"), /sessionRowLive/);
    assert.match(read("src/components/app-shell.tsx"), /revokedSessionGoesToSignIn/);
    assert.match(read("src/routes/mfa.tsx"), /revokedSessionGoesToSignIn/);
  });
});

describe("clear sample catalog grammar", () => {
  it("says uses when one assembly is affected", () => {
    const src = read("src/components/clear-sample-catalog.tsx");
    assert.match(src, /affected\.length === 1 \? "uses" : "use"/);
  });
});
