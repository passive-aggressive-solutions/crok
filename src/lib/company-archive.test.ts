/**
 * Owner-only company export, restore, and reset.
 * Synthetic shops only. Admin is 403. Shop A never reads or changes shop B.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { totpCode } from "./totp.ts";
import {
  TAMPERED,
  companyNameMatches,
  companyOwnerDecision,
  frameBytes,
  frameFileEnd,
  frameFileHeader,
  frameManifest,
  frameRows,
  migrationCompatible,
  packArchive,
  sha256Hex,
  unpackArchive,
} from "./company-archive-format.ts";
import {
  acceptCompanyArchive,
  companyDisplayName,
  exportCompanyFor,
  requireCompanyOwner,
  resetCompanyFor,
  restoreCompanyFor,
  type FilePorts,
  type Q,
} from "./company-archive-core.ts";

const PASS = "harbor-pine-export";
const SECRET = "JBSWY3DPEHPK3PXP";
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const HARBOR_FILE = Buffer.from("harbor-panel-drawing");
const PINE_FILE = Buffer.from("PINE_ONLY_SENTINEL");

const ports: FilePorts = {
  async readDisk() {
    return null;
  },
  async writeDisk() {},
  async removeDisk() {},
  async readVolume() {
    return null;
  },
  async writeVolume() {},
  async removeVolume() {},
};

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "crok-company-"));
  dirs.push(dir);
  return dir;
}

function dbQuery(db: PGlite): Q {
  return (async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows) as Q;
}

async function setup() {
  const db = new PGlite();
  const q = dbQuery(db);
  await db.exec(`
    create table company (
      id int primary key,
      name text not null default '',
      shop_id text not null default ''
    );
    create table employees (
      id serial primary key,
      shop_id text not null,
      user_id text,
      name text not null,
      email text,
      role text not null default 'estimator',
      active boolean not null default true
    );
    create table projects (
      id serial primary key,
      user_id text,
      name text not null,
      client text not null default ''
    );
    create table attachments (
      id serial primary key,
      user_id text,
      project_id int references projects(id),
      filename text not null,
      content_type text not null default 'application/octet-stream',
      data bytea
    );
    create table field_jobs (
      id serial primary key,
      shop_id text,
      user_id text,
      name text not null
    );
    create table field_files (
      id serial primary key,
      job_id int references field_jobs(id),
      filename text not null,
      data bytea
    );
    create table employee_access (
      employee_id int references employees(id),
      module_id text not null,
      access text not null
    );
    create table knox_drops (
      id text primary key,
      user_id text not null,
      label text not null,
      shop_id text,
      size int not null default 0
    );
    create table "user" (
      id text primary key,
      email text,
      name text
    );
    create table shop_mfa (
      user_id text primary key,
      secret text not null,
      enabled boolean not null default false,
      fails int not null default 0,
      locked_until timestamptz
    );
    create table _migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );
  `);
  await q(`insert into company (id, name, shop_id) values (1, 'Harbor & Pine', 'harbor')`);
  await q(`insert into _migrations (name) values ('0177_office_show_on_estimate.sql')`);
  await q(
    `insert into employees (shop_id, user_id, name, email, role) values
      ('harbor', 'ada', 'Ada Owner', 'ada@example.com', 'owner'),
      ('harbor', 'cam', 'Cam Admin', 'cam@example.com', 'admin'),
      ('harbor', 'ita', 'Ita', 'ita@example.com', 'it_admin'),
      ('harbor', 'sam', 'Sam', 'sam@example.com', 'estimator'),
      ('pine', 'bee', 'Bee Owner', 'bee@example.com', 'owner')`,
  );
  await q(`insert into "user" (id, email, name) values ('ada', 'ada@example.com', 'Ada Owner'), ('bee', 'bee@example.com', 'Bee Owner')`);
  await q(`insert into shop_mfa (user_id, secret, enabled) values ('ada', $1, true), ('bee', $1, true)`, [SECRET]);
  await q(`insert into projects (user_id, name, client) values ('harbor', 'Harbor panel', 'Harbor client'), ('pine', 'Pine plant', 'PINE_ONLY_SENTINEL')`);
  const harborProject = await q<{ id: number }>(`select id from projects where user_id = 'harbor'`);
  const pineProject = await q<{ id: number }>(`select id from projects where user_id = 'pine'`);
  await q(
    `insert into attachments (user_id, project_id, filename, data) values ('harbor', $1, 'panel.bin', $2), ('pine', $3, 'pine.bin', $4)`,
    [harborProject[0]!.id, HARBOR_FILE, pineProject[0]!.id, PINE_FILE],
  );
  await q(`insert into field_jobs (shop_id, user_id, name) values ('harbor', 'ada', 'Harbor job'), ('pine', 'bee', 'Pine job')`);
  const harborJob = await q<{ id: number }>(`select id from field_jobs where shop_id = 'harbor'`);
  await q(`insert into field_files (job_id, filename, data) values ($1, 'job.bin', $2)`, [harborJob[0]!.id, HARBOR_FILE]);
  const sam = await q<{ id: number }>(`select id from employees where user_id = 'sam'`);
  await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'estimate', 'edit')`, [sam[0]!.id]);
  await q(
    `insert into knox_drops (id, user_id, label, shop_id, size) values
      ('knoxharbor', 'ada', 'knox-harbor-secret', 'harbor', 4),
      ('knoxpine', 'bee', 'knox-pine-secret', 'pine', 4)`,
  );
  const dir = await tempDir();
  return { db, q, dir, env: { CROK_COMPANY_EXPORT_DIR: dir } };
}

async function count(q: Q, sql: string, params: unknown[] = []): Promise<number> {
  const rows = await q<{ n: number }>(sql, params);
  return Number(rows[0]?.n ?? 0);
}

async function pineUntouched(q: Q): Promise<void> {
  assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'pine'`), 1);
  assert.equal(await count(q, `select count(*)::int as n from employees where shop_id = 'pine'`), 1);
  assert.equal(await count(q, `select count(*)::int as n from field_jobs where shop_id = 'pine'`), 1);
  assert.equal(await count(q, `select count(*)::int as n from knox_drops where shop_id = 'pine'`), 1);
  const file = await q<{ data: Uint8Array }>(`select data from attachments where user_id = 'pine'`);
  assert.equal(Buffer.from(file[0]!.data).equals(PINE_FILE), true);
}

describe("company owner gate", () => {
  it("refuses admin and IT admin and allows only the owner role", () => {
    const admin = companyOwnerDecision("admin");
    const itAdmin = companyOwnerDecision("it_admin");
    const itLabel = companyOwnerDecision("IT Admin");
    const owner = companyOwnerDecision("owner");
    const estimator = companyOwnerDecision("estimator");
    assert.equal(admin.ok, false);
    if (!admin.ok) assert.equal(admin.status, 403);
    assert.equal(itAdmin.ok, false);
    if (!itAdmin.ok) assert.equal(itAdmin.status, 403);
    assert.equal(itLabel.ok, false);
    if (!itLabel.ok) assert.equal(itLabel.status, 403);
    assert.equal(owner.ok, true);
    assert.equal(estimator.ok, false);
    if (!estimator.ok) assert.equal(estimator.status, 403);
    assert.equal(migrationCompatible("0177_office_show_on_estimate.sql", "0177_office_show_on_estimate.sql"), true);
    assert.equal(migrationCompatible("0170_manager_pto.sql", "0177_office_show_on_estimate.sql"), true);
    assert.equal(migrationCompatible("9999_future.sql", "0177_office_show_on_estimate.sql"), false);
    assert.equal(companyNameMatches("Harbor & Pine", "Harbor & Pine"), true);
    assert.equal(companyNameMatches("harbor & pine", "Harbor & Pine"), false);
  });

  it("refuses an admin on the server before any other table is read", async () => {
    const { db, q } = await setup();
    const seen: string[] = [];
    const wrapped: Q = async (text, params) => {
      seen.push(text);
      return q(text, params);
    };
    const admin = await requireCompanyOwner(wrapped, "cam");
    const it = await requireCompanyOwner(wrapped, "ita");
    assert.equal("ok" in admin && admin.ok, false);
    if ("ok" in admin && !admin.ok) assert.equal(admin.status, 403);
    assert.equal("ok" in it && it.ok, false);
    if ("ok" in it && !it.ok) assert.equal(it.status, 403);
    assert.equal(seen.every((sql) => /from employees/i.test(sql)), true);
    assert.equal(seen.some((sql) => /projects|attachments|field_files|knox_drops/i.test(sql)), false);
    const exported = await exportCompanyFor(q, { userId: "cam", password: PASS, confirmPassword: PASS, env: { CROK_COMPANY_EXPORT_DIR: await tempDir() }, ports });
    assert.equal(exported.ok, false);
    if (!exported.ok) assert.equal(exported.status, 403);
    await pineUntouched(q);
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), 1);
    await db.close();
  });
});

describe("export, reset, and restore", () => {
  it("round-trips one company and does not read or change the other", async () => {
    const { db, q, env } = await setup();
    const beforeHarborProjects = await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`);
    const beforeHarborFiles = await count(q, `select count(*)::int as n from attachments where user_id = 'harbor'`);
    const beforeField = await count(q, `select count(*)::int as n from field_files`);
    const beforeStaff = await count(q, `select count(*)::int as n from employees where shop_id = 'harbor' and role <> 'owner'`);
    const exported = await exportCompanyFor(q, { userId: "ada", password: PASS, confirmPassword: PASS, env, ports });
    assert.equal(exported.ok, true);
    if (!exported.ok) return;
    const unpacked = join(env.CROK_COMPANY_EXPORT_DIR, "unpacked");
    const { exportPath } = await import("./company-archive-core.ts");
    const archive = exportPath(env.CROK_COMPANY_EXPORT_DIR, "harbor", exported.id);
    assert.ok(archive);
    const manifest = await unpackArchive(archive!, PASS, unpacked);
    assert.equal(manifest.shopId, "harbor");
    assert.equal(manifest.migration, "0177_office_show_on_estimate.sql");
    assert.ok(manifest.crokVersion.length > 0);
    const dumped = readFileSync(join(unpacked, "tables", "projects.ndjson"), "utf8");
    assert.match(dumped, /Harbor panel/);
    const allTables = readdirSync(join(unpacked, "tables"))
      .map((name) => readFileSync(join(unpacked, "tables", name), "utf8"))
      .join("\n");
    assert.doesNotMatch(allTables, /PINE_ONLY_SENTINEL/);
    assert.doesNotMatch(allTables, /knox-harbor-secret/);
    assert.equal(existsSync(join(unpacked, "tables", "knox_drops.ndjson")), false);
    const code = await totpCode(SECRET);
    const wrongName = await resetCompanyFor(q, { userId: "ada", password: PASS, confirmPassword: PASS, companyName: "Pine", code, env, ports });
    assert.equal(wrongName.ok, false);
    if (!wrongName.ok) assert.match(wrongName.message, /company name/);
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), beforeHarborProjects);
    const wrongCode = await resetCompanyFor(q, {
      userId: "ada",
      password: PASS,
      confirmPassword: PASS,
      companyName: "Harbor & Pine",
      code: "000000",
      env,
      ports,
    });
    assert.equal(wrongCode.ok, false);
    if (!wrongCode.ok) assert.match(wrongCode.message, /authenticator|bad codes/i);
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), beforeHarborProjects);
    const fresh = await totpCode(SECRET);
    const reset = await resetCompanyFor(q, {
      userId: "ada",
      password: PASS,
      confirmPassword: PASS,
      companyName: "Harbor & Pine",
      code: fresh,
      env,
      ports,
    });
    assert.equal(reset.ok, true, !reset.ok ? reset.message : "");
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), 0);
    assert.equal(await count(q, `select count(*)::int as n from attachments where user_id = 'harbor'`), 0);
    assert.equal(await count(q, `select count(*)::int as n from employees where shop_id = 'harbor' and role = 'owner'`), 1);
    assert.equal(await count(q, `select count(*)::int as n from employees where shop_id = 'harbor' and role <> 'owner'`), 0);
    assert.equal(await count(q, `select count(*)::int as n from knox_drops where shop_id = 'harbor'`), 1);
    const company = await q<{ name: string }>(`select name from company where id = 1`);
    assert.equal(company[0]?.name, "Harbor & Pine");
    const login = await q<{ email: string }>(`select email from "user" where id = 'ada'`);
    assert.equal(login[0]?.email, "ada@example.com");
    const mfa = await q<{ secret: string }>(`select secret from shop_mfa where user_id = 'ada'`);
    assert.equal(mfa[0]?.secret, SECRET);
    await pineUntouched(q);
    const restored = await restoreCompanyFor(q, { userId: "ada", password: PASS, archivePath: archive!, env, ports });
    assert.equal(restored.ok, true, !restored.ok ? restored.message : "");
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), beforeHarborProjects);
    assert.equal(await count(q, `select count(*)::int as n from attachments where user_id = 'harbor'`), beforeHarborFiles);
    assert.equal(await count(q, `select count(*)::int as n from field_files`), beforeField);
    assert.equal(await count(q, `select count(*)::int as n from employees where shop_id = 'harbor' and role <> 'owner'`), beforeStaff);
    const file = await q<{ data: Uint8Array }>(`select data from attachments where user_id = 'harbor'`);
    assert.equal(sha256Hex(Buffer.from(file[0]!.data)), sha256Hex(HARBOR_FILE));
    const jobFile = await q<{ data: Uint8Array }>(`select data from field_files`);
    assert.equal(sha256Hex(Buffer.from(jobFile[0]!.data)), sha256Hex(HARBOR_FILE));
    await pineUntouched(q);
    assert.equal(company[0]?.name, "Harbor & Pine");
    await db.close();
  });

  it("refuses reset when the export cannot be written", async () => {
    const { db, q, dir } = await setup();
    const blocked = join(dir, "not-a-directory");
    await writeFile(blocked, "x");
    const code = await totpCode(SECRET);
    const reset = await resetCompanyFor(q, {
      userId: "ada",
      password: PASS,
      confirmPassword: PASS,
      companyName: "Harbor & Pine",
      code,
      env: { CROK_COMPANY_EXPORT_DIR: blocked },
      ports,
    });
    assert.equal(reset.ok, false);
    if (!reset.ok) assert.match(reset.message, /export did not finish/i);
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), 1);
    assert.equal(await count(q, `select count(*)::int as n from employees where shop_id = 'harbor'`), 4);
    await pineUntouched(q);
    await db.close();
  });

  it("rejects a tampered archive, a newer migration, and another company's export", async () => {
    const { db, q, env } = await setup();
    const exported = await exportCompanyFor(q, { userId: "ada", password: PASS, confirmPassword: PASS, env, ports });
    assert.equal(exported.ok, true);
    if (!exported.ok) return;
    const { exportPath } = await import("./company-archive-core.ts");
    const archive = exportPath(env.CROK_COMPANY_EXPORT_DIR, "harbor", exported.id)!;
    const bad = join(env.CROK_COMPANY_EXPORT_DIR, "bad.crokco");
    const bytes = Buffer.from("hello");
    await packArchive(bad, PASS, (async function* () {
      yield frameRows("projects", []);
      yield frameFileHeader({
        id: "projects.1.data",
        sha256: "ab".repeat(32),
        bytes: bytes.length,
        filename: "a.bin",
        table: "projects",
        column: "data",
      });
      yield frameBytes(bytes);
      yield frameFileEnd();
      yield frameManifest({
        v: 1,
        shopId: "harbor",
        companyName: "Harbor & Pine",
        createdAt: new Date().toISOString(),
        migration: "0177_office_show_on_estimate.sql",
        crokVersion: "dev",
        tables: { projects: { rows: 0, sha256: sha256Hex(Buffer.alloc(0)) } },
        files: [{ id: "projects.1.data", sha256: "ab".repeat(32), bytes: bytes.length }],
      });
    })());
    const tampered = await restoreCompanyFor(q, { userId: "ada", password: PASS, archivePath: bad, env, ports });
    assert.equal(tampered.ok, false);
    if (!tampered.ok) assert.equal(tampered.message, TAMPERED);
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), 1);
    await q(`update _migrations set name = '9999_future.sql'`);
    const future = await exportCompanyFor(q, { userId: "ada", password: PASS, confirmPassword: PASS, env, ports });
    assert.equal(future.ok, true);
    await q(`update _migrations set name = '0177_office_show_on_estimate.sql'`);
    if (future.ok) {
      const futureFile = exportPath(env.CROK_COMPANY_EXPORT_DIR, "harbor", future.id)!;
      const newer = await restoreCompanyFor(q, { userId: "ada", password: PASS, archivePath: futureFile, env, ports });
      assert.equal(newer.ok, false);
      if (!newer.ok) assert.match(newer.message, /newer CROK/);
    }
    const other = await restoreCompanyFor(q, { userId: "bee", password: PASS, archivePath: archive, env, ports });
    assert.equal(other.ok, false);
    if (!other.ok) assert.match(other.message, /different company/);
    await pineUntouched(q);
    assert.equal(await count(q, `select count(*)::int as n from projects where user_id = 'harbor'`), 1);
    const infected = await q<{ id: number }>(`select id from projects where user_id = 'harbor'`);
    await q(`update attachments set data = $2 where project_id = $1`, [infected[0]!.id, Buffer.from(EICAR)]);
    const dirty = await exportCompanyFor(q, { userId: "ada", password: PASS, confirmPassword: PASS, env, ports });
    assert.equal(dirty.ok, true);
    if (dirty.ok) {
      const dirtyFile = exportPath(env.CROK_COMPANY_EXPORT_DIR, "harbor", dirty.id)!;
      const blocked = await acceptCompanyArchive(q, { userId: "ada", password: PASS, archivePath: dirtyFile, env, ports });
      assert.equal(blocked.ok, false);
      if (!blocked.ok) assert.match(blocked.message, /virus scan/);
    }
    await q(`update attachments set data = $2 where project_id = $1`, [infected[0]!.id, HARBOR_FILE]);
    await pineUntouched(q);
    assert.equal(await companyDisplayName(q, "harbor"), "Harbor & Pine");
    await db.close();
  });
});

describe("company archive password confirm", () => {
  it("refuses a mismatched export password before it reads the shop", async () => {
    let calls = 0;
    const q = (async () => {
      calls += 1;
      return [];
    }) as unknown as Q;
    const exported = await exportCompanyFor(q, {
      userId: "ada",
      password: "correct horse battery",
      confirmPassword: "other horse battery",
    });
    assert.equal(exported.ok, false);
    if (!exported.ok) assert.equal(exported.message, "Passwords don't match");
    const reset = await resetCompanyFor(q, {
      userId: "ada",
      password: "correct horse battery",
      confirmPassword: "",
      companyName: "Harbor & Pine",
      code: "000000",
    });
    assert.equal(reset.ok, false);
    if (!reset.ok) assert.equal(reset.message, "Passwords don't match");
    assert.equal(calls, 0);
    const server = readFileSync(join(import.meta.dirname, "company-archive.ts"), "utf8");
    const exportFn = server.slice(server.indexOf("export const exportCompany"));
    const resetFn = server.slice(server.indexOf("export const resetCompany"));
    assert.ok(exportFn.indexOf("refuseMismatch(") < exportFn.indexOf("exportCompanyFor("));
    assert.ok(resetFn.indexOf("refuseMismatch(") < resetFn.indexOf("resetCompanyFor("));
  });
});

describe("company data screen", () => {
  it("lives on the company settings tab, uses device time, and styles reset as danger", () => {
    const root = join(import.meta.dirname, "..");
    const settings = readFileSync(join(root, "components", "company-settings.tsx"), "utf8");
    const screen = readFileSync(join(root, "components", "company-data.tsx"), "utf8");
    const server = readFileSync(join(import.meta.dirname, "company-archive.ts"), "utf8");
    const core = readFileSync(join(import.meta.dirname, "company-archive-core.ts"), "utf8");
    const route = readFileSync(join(root, "routes", "api", "company-export.ts"), "utf8");
    assert.match(settings, /Company data/);
    assert.match(settings, /CompanyData/);
    assert.match(screen, /variant="danger"/);
    assert.match(screen, /DeviceStamp/);
    assert.match(screen, /type="file"/);
    assert.doesNotMatch(screen, /\bUTC\b/);
    assert.doesNotMatch(core, /\bUTC\b/);
    assert.match(server, /authMiddleware/);
    assert.match(route, /authorizeRoute\(/);
    assert.match(route, /acceptCompanyArchive/);
    assert.doesNotMatch(core, /process\.argv|spawn\(|execFile\(/);
    assert.doesNotMatch(server, /process\.argv|spawn\(|execFile\(/);
    assert.match(core, /requireCleanStream\(/);
    assert.match(core, /knox_drops/);
  });
});
