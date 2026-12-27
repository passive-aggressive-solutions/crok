import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  APP_ROLE_FORCE_SQL,
  APP_ROLE_RLS_GAP_SQL,
  APP_ROLE_IDENTITY_SQL,
  APP_ROLE_MEMBER_SQL,
  APP_ROLE_OWNED_SQL,
  appRoleDoctor,
  formatAppRoleReport,
} from "./app-role-doctor.mjs";
import { applyRolePreamble, jobQueueRepairSql, migrationBody, roleStatement, splitRolePreamble } from "./app-role-migration.mjs";
import { ownerDatabaseUrl, urlFromMigrateFile } from "./db-owner-url.mjs";

const root = join(import.meta.dirname, "..");
const ddl = new RegExp(
  [
    "\\balter\\s+table\\b",
    "\\bcreate\\s+(?:or\\s+replace\\s+)?(?:temp(?:orary)?\\s+|unlogged\\s+)?table\\b",
    "\\bdrop\\s+table\\b",
    "\\bcreate\\s+(?:unique\\s+)?index\\b",
    "\\bdrop\\s+index\\b",
  ].join("|"),
  "i",
);

function read(path) {
  return readFileSync(join(root, path), "utf8");
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function filesIn(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) filesIn(path, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

function ensureBodies(src) {
  const bodies = [];
  const re = /(?:export\s+)?(?:async\s+)?function\s+ensure[A-Za-z0-9_]*\s*\(/g;
  let match;
  while ((match = re.exec(src))) {
    const open = src.indexOf("{", match.index);
    if (open < 0) continue;
    let depth = 0;
    let i = open;
    for (; i < src.length; i += 1) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          i += 1;
          break;
        }
      }
    }
    bodies.push(src.slice(match.index, i));
  }
  return bodies;
}

test("0238 creates crok_app outside the migration transaction", () => {
  const sql = read("migrations/0238_crok_app_role.sql");
  const split = splitRolePreamble(sql);
  assert.equal(roleStatement(split.preamble)?.role, "crok_app");
  assert.match(split.preamble, /NOLOGIN/);
  assert.match(split.preamble, /NOBYPASSRLS/);
  assert.match(split.preamble, /NOSUPERUSER/);
  assert.match(split.preamble, /NOCREATEROLE/);
  assert.match(split.preamble, /NOCREATEDB/);
  assert.match(split.preamble, /NOINHERIT/);
  assert.equal(roleStatement(migrationBody(sql)), null);
  assert.doesNotMatch(split.preamble, /password/i);
  assert.doesNotMatch(migrationBody(sql).replace(/--.*$/gm, ""), /\bpassword\b/i);
  assert.match(sql, /grant select, insert, update, delete on table/i);
  assert.match(sql, /grant usage, select, update on sequence/i);
  assert.doesNotMatch(sql, /grant\s+truncate/i);
  assert.match(sql, /crok_private/);
  assert.match(sql, /n\.nspname = 'public'/);
  assert.match(sql, /pg_policy/);
  assert.match(sql, /graphile_worker/);
  assert.match(sql, /no force row level security/i);
  assert.match(sql, /force row level security/i);
  const repair = jobQueueRepairSql(sql);
  assert.match(repair, /crok_app_dml/);
  assert.match(repair, /no force row level security/i);
  assert.doesNotMatch(repair.replace(/no force row level security/gi, ""), /force row level security/i);
  const appRoleDoc = read("docs/app-role.md");
  assert.match(appRoleDoc, /192\.0\.2\.32\/32/);
  assert.match(appRoleDoc, /192\.0\.2\.34\/32/);
  assert.match(appRoleDoc, /the staging container/);
  assert.match(read("docs/self-host-prod.md"), /192\.0\.2\.34\/32/);
  assert.match(read("packaging/lib/backup.sh"), /pg_policy/);
  const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql"));
  assert.equal(names.filter((name) => name.startsWith("0156")).length, 0);
  assert.equal(names.filter((name) => name.startsWith("0178")).length, 0);
  assert.ok(names.includes("0238_crok_app_role.sql"));
  assert.ok(names.includes("0237_contract_review_working.sql"));
});

test("migrations use the owner URL and fall back without printing it", () => {
  const migrate = read("scripts/migrate.mjs");
  const db = stripComments(read("src/lib/db.ts"));
  assert.match(migrate, /ownerDatabaseUrl/);
  assert.doesNotMatch(db, /DATABASE_OWNER_URL/);
  assert.doesNotMatch(db, /migrate\.url/);
  const envUrl = "postgresql://crok_app:app-pw@127.0.0.1:5432/crok";
  const ownerUrl = "postgresql://crok:owner-pw@127.0.0.1:5432/crok";
  assert.equal(ownerDatabaseUrl({ DATABASE_OWNER_URL: ownerUrl, DATABASE_URL: envUrl }).source, "env");
  assert.equal(ownerDatabaseUrl({ DATABASE_OWNER_URL: "  ", DATABASE_URL: envUrl }).fallback, true);
  const fromFile = ownerDatabaseUrl(
    { DATABASE_URL: envUrl },
    {
      exists: () => true,
      readFile: () => `${ownerUrl}\n`,
      stat: () => ({ mode: 0o100600 }),
    },
  );
  assert.equal(fromFile.source, "file");
  assert.equal(fromFile.url, ownerUrl);
  assert.equal(fromFile.fallback, false);
  assert.equal(urlFromMigrateFile(`# note\n\n${ownerUrl}\n`), ownerUrl);
  const missing = ownerDatabaseUrl({ DATABASE_URL: envUrl }, { exists: () => false });
  assert.equal(missing.fallback, true);
  assert.equal(missing.url, envUrl);
  const blocked = ownerDatabaseUrl(
    { DATABASE_URL: envUrl },
    {
      exists: () => true,
      stat: () => {
        const err = new Error("denied");
        err.code = "EACCES";
        throw err;
      },
      readFile: () => {
        throw new Error("the owner file was read");
      },
    },
  );
  assert.equal(blocked.unreadable, true);
  assert.equal(blocked.url, envUrl);
});

test("doctor reports the runtime role and warns when the owner URL is unset", async () => {
  const quiet = await appRoleDoctor({ DATABASE_URL: "configured" });
  assert.equal(quiet.text, "");
  assert.equal(quiet.fail, false);
  const warn = formatAppRoleReport({
    role: "crok",
    superuser: false,
    bypass: false,
    createrole: false,
    createdb: false,
    inherit: false,
    owned: ["public.projects"],
    forceGap: [],
    members: [],
    fallback: true,
    ownerInEnv: false,
    looseOwnerFile: false,
    ownerUnreadable: false,
  });
  assert.equal(warn.fail, false);
  assert.match(warn.text, /Runtime role: crok/);
  assert.match(warn.text, /Owns a table: yes/);
  assert.match(warn.text, /BYPASSRLS: no/);
  assert.match(warn.text, /FORCE RLS: on for every app table that has a row-security policy/);
  assert.match(warn.text, /Warning: the app is still connected/);
  assert.match(warn.text, /Warning: migrations are using the runtime login/);
  const bad = formatAppRoleReport({
    role: "crok_app",
    superuser: false,
    bypass: true,
    createrole: false,
    createdb: false,
    inherit: false,
    owned: ["public.leaked"],
    forceGap: ["public.ai_access"],
    members: ["crok"],
    fallback: false,
    ownerInEnv: true,
    looseOwnerFile: true,
    ownerUnreadable: false,
  });
  assert.equal(bad.fail, true);
  assert.match(bad.text, /BYPASSRLS: yes/);
  assert.match(bad.text, /member of crok/);
  assert.match(bad.text, /mode 600/);
  assert.doesNotMatch(`${warn.text}\n${bad.text}`, /postgres(?:ql)?:\/\//);
  for (const sql of [APP_ROLE_IDENTITY_SQL, APP_ROLE_OWNED_SQL, APP_ROLE_FORCE_SQL, APP_ROLE_RLS_GAP_SQL, APP_ROLE_MEMBER_SQL]) {
    assert.doesNotMatch(sql, /\b(insert|update|delete|truncate|drop|alter|create)\b/i);
  }
  const doctor = read("scripts/crok-doctor.mjs");
  assert.match(doctor, /appRoleDoctor/);
  assert.match(doctor, /appRole\.fail/);
});

test("the installer stores the app password mode 600 and migrate runs as root", () => {
  const setup = read("packaging/lib/setup-app-role.sh");
  const unit = read("packaging/systemd/crok.service");
  const pre = read("packaging/lib/migrate-pre.sh");
  const backup = read("packaging/lib/backup.sh");
  assert.match(setup, /chmod 600/);
  assert.match(setup, /\/etc\/crok\/migrate\.url/);
  assert.match(setup, /\/etc\/crok\/env\.d\/database\.env/);
  assert.match(setup, /NOLOGIN/);
  assert.match(setup, /--rotate/);
  assert.match(setup, /ALTER ROLE crok_app WITH LOGIN PASSWORD/);
  assert.match(setup, /app_user" != crok_app/);
  assert.doesNotMatch(setup, /echo[^\n]*\$pw|echo[^\n]*\$app_url|echo[^\n]*\$owner/);
  assert.match(unit, /User=crok/);
  assert.match(unit, /ExecStartPre=\+\/opt\/crok\/lib\/migrate-pre\.sh/);
  assert.match(pre, /DATABASE_OWNER_URL/);
  assert.doesNotMatch(pre, /echo/);
  assert.match(read("packaging/build-deb.sh"), /setup-app-role\.sh/);
  assert.match(read("packaging/build-deb.sh"), /app-role-migration\.mjs/);
  assert.match(read("packaging/debian/postinst"), /setup-app-role\.sh --ensure-role/);
  assert.match(read("packaging/debian/postinst"), /setup-app-role\.sh --apply/);
  const data = backup.slice(backup.indexOf("--section=data"));
  assert.match(data, /--section=data --no-owner --single-transaction/);
  assert.doesNotMatch(data.slice(0, data.indexOf("\n")), /crok_app/);
  assert.match(backup, /--role=crok/);
  assert.doesNotMatch(backup, /--role=crok_app/);
  const mfa = read("src/lib/auth/mfa-methods-core.ts");
  assert.match(mfa, /company\.restore/);
});

test("request ensure helpers do not run DDL", () => {
  const hits = [];
  let count = 0;
  for (const path of filesIn(join(root, "src"))) {
    if (/\.test\.(ts|tsx|js|mjs)$/.test(path)) continue;
    const text = stripComments(readFileSync(path, "utf8"));
    for (const body of ensureBodies(text)) {
      count += 1;
      if (ddl.test(body)) hits.push(body.slice(0, 80));
    }
  }
  assert.equal(hits.length, 0, hits.join("\n"));
  assert.ok(count >= 40, `expected the ensure helpers, found ${count}`);
});

test("crok_app cannot alter or cross shops, and migrations reapply as the owner", { timeout: 180000 }, async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.waitReady;
  const dir = join(root, "migrations");
  const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  for (const name of names) {
    await db.exec(readFileSync(join(dir, name), "utf8"));
  }
  const who = await db.query("select current_user as role");
  assert.notEqual(who.rows[0].role, "crok_app");
  const sql = readFileSync(join(dir, "0238_crok_app_role.sql"), "utf8");
  await applyRolePreamble(sql, async (text, params) => (await db.query(text, params)).rows);
  await db.exec(migrationBody(sql));

  const attrs = (
    await db.query(
      `select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit
         from pg_roles where rolname = 'crok_app'`,
    )
  ).rows[0];
  assert.equal(attrs.rolcanlogin, false);
  assert.equal(attrs.rolsuper, false);
  assert.equal(attrs.rolbypassrls, false);
  assert.equal(attrs.rolcreaterole, false);
  assert.equal(attrs.rolcreatedb, false);
  assert.equal(attrs.rolinherit, false);

  await db.exec("create table app_role_probe (id serial primary key, note text)");
  const priv = async (sqlText) => (await db.query(sqlText)).rows[0].ok;
  assert.equal(await priv("select has_table_privilege('crok_app', 'app_role_probe', 'INSERT') as ok"), true);
  assert.equal(await priv("select has_table_privilege('crok_app', 'app_role_probe', 'TRUNCATE') as ok"), false);
  assert.equal(await priv("select has_sequence_privilege('crok_app', 'app_role_probe_id_seq', 'UPDATE') as ok"), true);
  assert.equal(await priv("select has_schema_privilege('crok_app', 'public', 'CREATE') as ok"), false);

  const gap = await db.query(APP_ROLE_FORCE_SQL);
  assert.deepEqual(gap.rows, []);

  await db.exec("insert into ai_access (shop_id, user_id, action) values ('shop-a', 'ada', 'query'), ('shop-b', 'zed', 'query')");
  await db.exec("create role crok nologin nosuperuser nobypassrls nocreaterole nocreatedb noinherit");

  // SET ROLE keeps the superuser as session_user, and a superuser session may
  // assume any role. A real crok_app login has session_user crok_app. This
  // matches that login.
  const denied = async (statement) => {
    await db.exec("rollback");
    await db.exec("set session authorization crok_app");
    const actor = await db.query("select current_user as role, session_user as session");
    assert.equal(actor.rows[0].role, "crok_app", statement);
    assert.equal(actor.rows[0].session, "crok_app", statement);
    await assert.rejects(db.exec(statement), /permission denied|must be owner/i);
  };
  await denied("alter table ai_access no force row level security");
  await denied("alter table ai_access disable row level security");
  await denied("drop table app_role_probe");
  await denied("create table crok_app_owned (id int)");
  await denied("set role crok");

  await db.exec("set session authorization crok_app");
  const hidden = await db.query("select count(*)::int as n from ai_access");
  assert.equal(Number(hidden.rows[0].n), 0);
  await db.query("select set_config('crok.shop_id', 'shop-a', false)");
  const seen = await db.query("select shop_id from ai_access order by shop_id");
  assert.deepEqual(seen.rows.map((row) => row.shop_id), ["shop-a"]);
  await assert.rejects(
    db.query("insert into ai_access (shop_id, user_id, action) values ('shop-b', 'ada', 'query')"),
    /row-level security/i,
  );
  await db.query("insert into ai_access (shop_id, user_id, action) values ('shop-a', 'ada', 'retrieve')");
  const own = await db.query("select action from ai_access where shop_id = 'shop-a' order by action");
  assert.deepEqual(own.rows.map((row) => row.action), ["query", "retrieve"]);

  await db.exec("set session authorization postgres");
  const other = await db.query("select count(*)::int as n from ai_access where shop_id = 'shop-b'");
  assert.equal(Number(other.rows[0].n), 1);
  // The probe has no row security. Drop it so the doctor sees only migration tables.
  await db.exec("drop table app_role_probe");
  const runDoctor = () =>
    appRoleDoctor(
      { DATABASE_URL: "postgresql://crok_app@127.0.0.1/crok" },
      {
        exists: () => false,
        query: async (text, params) => {
          await db.exec("set role crok_app");
          return (await db.query(text, params)).rows;
        },
      },
    );
  const report = await runDoctor();
  assert.equal(report.fail, false, report.text);
  assert.match(report.text, /Runtime role: crok_app/);
  assert.match(report.text, /Owns a table: no/);
  assert.match(report.text, /BYPASSRLS: no/);
  assert.match(report.text, /Row security: on for every app table outside the legacy list/);

  // A new table with no row security fails the doctor (the 0254 and 0255 class).
  await db.exec("reset role");
  await db.exec("create table rls_doctor_probe (id serial primary key, shop_id text not null)");
  const flagged = await runDoctor();
  assert.equal(flagged.fail, true, flagged.text);
  assert.match(flagged.text, /Row security: missing on public\.rls_doctor_probe/);
  await db.exec("reset role");
  await db.exec("drop table rls_doctor_probe");
  await db.close();
});

test("the job queue stays writable and is never forced without a policy", { timeout: 180000 }, async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.waitReady;
  const dir = join(root, "migrations");
  const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  for (const name of names.filter((item) => item < "0238")) {
    await db.exec(readFileSync(join(dir, name), "utf8"));
  }
  await db.exec(`
    create role crok nologin nosuperuser nobypassrls nocreaterole nocreatedb noinherit;
    create schema graphile_worker authorization crok;
    create table graphile_worker._private_known_crontabs (
      identifier text primary key,
      known_since timestamptz not null default now(),
      last_execution timestamptz
    );
    alter table graphile_worker._private_known_crontabs owner to crok;
    alter table graphile_worker._private_known_crontabs enable row level security;
    create table graphile_worker._private_jobs (
      id int generated by default as identity primary key,
      task_identifier text not null
    );
    alter table graphile_worker._private_jobs owner to crok;
    alter table graphile_worker._private_jobs enable row level security;
  `);
  for (const name of names.filter((item) => item >= "0238")) {
    const text = readFileSync(join(dir, name), "utf8");
    await applyRolePreamble(text, async (statement, params) => (await db.query(statement, params)).rows);
    const body = migrationBody(text);
    if (body.trim()) await db.exec(body);
  }
  await db.exec(jobQueueRepairSql(readFileSync(join(dir, "0238_crok_app_role.sql"), "utf8")));

  const forcedEmpty = await db.query(`
    select n.nspname || '.' || c.relname as name
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where c.relforcerowsecurity
       and c.relkind in ('r', 'p')
       and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
  `);
  assert.deepEqual(forcedEmpty.rows, []);
  const queueForce = await db.query(`
    select c.relname, c.relforcerowsecurity as forced
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'graphile_worker' and c.relkind = 'r'
     order by c.relname
  `);
  assert.deepEqual(
    queueForce.rows.map((row) => ({ name: row.relname, forced: row.forced })),
    [
      { name: "_private_jobs", forced: false },
      { name: "_private_known_crontabs", forced: false },
    ],
  );

  const writeQueue = async () => {
    await db.query(
      `insert into graphile_worker._private_known_crontabs (identifier) values ('nightly')
       on conflict (identifier) do update set last_execution = now()`,
    );
    await db.query(`insert into graphile_worker._private_jobs (task_identifier) values ('mail')`);
    await db.query(`update graphile_worker._private_jobs set task_identifier = 'mail-sent' where task_identifier = 'mail'`);
  };
  await db.exec("set session authorization crok");
  await writeQueue();
  await db.exec("set session authorization crok_app");
  await writeQueue();
  const rows = await db.query(
    `select identifier from graphile_worker._private_known_crontabs where identifier = 'nightly'`,
  );
  assert.equal(rows.rows[0].identifier, "nightly");
  await db.exec("set session authorization postgres");
  await db.close();
});
