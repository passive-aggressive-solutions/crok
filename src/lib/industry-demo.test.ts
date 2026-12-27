/**
 * Industry demos: a fictional seed, a private copy after email confirmation,
 * and a wipe that leaves real companies alone.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  DEMO_DAYS,
  DEMO_LIVE_CAP,
  assertDemoSeedWrite,
  cleanDemoEmail,
  demoDaysLabel,
  demoDaysLeft,
  demoRateRefusal,
  demoRecipientAllowed,
  demoRecipientsAllowed,
  demoShopId,
  foldPlusAddress,
  industryDemoCounts,
  lineDirect,
  markedUp,
  type Q,
} from "./industry-demo/core.ts";
import { DISPOSABLE_EMAIL_DOMAINS, DISPOSABLE_EMAIL_ERROR, isDisposableEmail } from "./industry-demo/disposable-domains.ts";
import { DEMO_TURNSTILE_ERROR, demoTurnstileHosts, demoTurnstileSiteKey, verifyDemoTurnstile } from "./industry-demo/turnstile.ts";
import { TURNSTILE_VERIFY_URL } from "./careers-core.ts";
import { INDUSTRIAL_CONTROLS } from "./industry-demo/industrial-controls.ts";
import { applyIndustryDemo } from "./industry-demo/seed.ts";
import { beginIndustryDemo, confirmIndustryDemo, demoSignInRefusal, industryDemoForUser } from "./industry-demo/signup.ts";
import { wipeExpiredIndustryDemos } from "./industry-demo/wipe.ts";
import { buildWipeScope, guardedWhere, quoteIdent, type WipeFk, type WipeTable } from "./industry-demo/wipe-plan.ts";

const root = join(import.meta.dirname, "..", "..");
const counts = industryDemoCounts(INDUSTRIAL_CONTROLS);

describe("industry demo rules", () => {
  it("publishes the Industrial Controls counts from the definition", () => {
    assert.equal(INDUSTRIAL_CONTROLS.id, "industrial-controls");
    assert.equal(INDUSTRIAL_CONTROLS.fieldIndustry, "Industrial Controls");
    assert.equal(counts.offices, 2);
    assert.equal(counts.employees, 9);
    assert.equal(counts.clients, 5);
    assert.equal(counts.parts, 19);
    assert.equal(counts.assemblies, 3);
    assert.equal(counts.assemblyMembers, 25);
    assert.equal(counts.labor, 5);
    assert.equal(counts.equipment, 3);
    assert.equal(counts.subcontract, 3);
    assert.equal(counts.costCodes, 5);
    assert.deepEqual(
      { estimates: counts.estimates, draft: counts.draft, published: counts.published, pending: counts.pending, accepted: counts.accepted, jobs: counts.jobs },
      { estimates: 5, draft: 1, published: 1, pending: 1, accepted: 2, jobs: 2 },
    );
    assert.equal(counts.timeEntries, 8);
    assert.equal(counts.purchases, 3);
    const pending = INDUSTRIAL_CONTROLS.estimates.find((row) => row.stage === "pending");
    const published = INDUSTRIAL_CONTROLS.estimates.find((row) => row.stage === "published");
    assert.ok(pending && markedUp(lineDirect(pending.lines), INDUSTRIAL_CONTROLS.markup) >= 25000);
    assert.ok(published && markedUp(lineDirect(published.lines), INDUSTRIAL_CONTROLS.markup) < 25000);
    assert.equal(INDUSTRIAL_CONTROLS.markup.tax, 0.0825);
  });

  it("does not read company tables from the seed", () => {
    const seed = readFileSync(join(import.meta.dirname, "industry-demo/seed.ts"), "utf8");
    const data = readFileSync(join(import.meta.dirname, "industry-demo/industrial-controls.ts"), "utf8");
    assert.doesNotMatch(seed, /\bselect\b/i);
    assert.doesNotMatch(data, /\bselect\b/i);
    assert.doesNotMatch(`${seed}\n${data}`, /Harbor|seed-sample|catalog-sample|from parts|from projects|from employees|scan:\s*false|BOSS/i);
    assert.throws(() => assertDemoSeedWrite("select * from parts"), /only inserts|does not read/);
  });

  it("limits signups and demo mail", () => {
    const open = { emailDay: 0, ipHour: 0, ipDay: 0, activeEmail: 0, activeIp: 0, liveTotal: 0 };
    assert.equal(demoRateRefusal(open), null);
    assert.match(demoRateRefusal({ ...open, emailDay: 3 }) ?? "", /too many times today/i);
    assert.match(demoRateRefusal({ ...open, ipHour: 5 }) ?? "", /this network/i);
    assert.match(demoRateRefusal({ ...open, ipDay: 20 }) ?? "", /this network/i);
    assert.match(demoRateRefusal({ ...open, activeEmail: 1 }) ?? "", /already has a demo/i);
    assert.match(demoRateRefusal({ ...open, activeIp: 3 }) ?? "", /this network/i);
    assert.match(demoRateRefusal({ ...open, liveTotal: DEMO_LIVE_CAP }) ?? "", /full right now/i);
    assert.equal(DEMO_LIVE_CAP, 50);
    assert.equal(demoRecipientAllowed(null, "ada@client.example").ok, true);
    assert.equal(demoRecipientAllowed("ada@northline.example", "ada@northline.example").ok, true);
    assert.equal(demoRecipientAllowed("ada@northline.example", "buyer@client.example").ok, false);
    assert.equal(demoRecipientAllowed("ada@northline.example", "ada@northline.example, buyer@client.example").ok, false);
    assert.equal(demoRecipientsAllowed("ada@northline.example", ["ada@northline.example", "buyer@client.example"]).ok, false);
    const expires = new Date("2026-11-17T15:00:00Z");
    assert.equal(demoDaysLeft(expires, new Date("2026-11-03T15:00:00Z")), 14);
    assert.equal(demoDaysLeft(expires, new Date("2026-11-17T16:00:00Z")), 0);
    assert.equal(demoDaysLabel(14), "14 days left");
    assert.equal(demoDaysLabel(0), "This demo is removed today.");
    assert.equal(DEMO_DAYS, 14);
    assert.doesNotMatch(demoDaysLabel(14), /UTC/);
  });

  it("lists the demo on the public home page and keeps the file scan", () => {
    const page = readFileSync(join(root, "src/components/crok-x-landing.tsx"), "utf8");
    const form = readFileSync(join(root, "src/components/demo-signup.tsx"), "utf8");
    const days = readFileSync(join(root, "src/components/demo-days.tsx"), "utf8");
    assert.match(page, /Try a demo/);
    assert.match(page, /industryDemoList/);
    assert.match(form, /Email me a confirmation/);
    assert.match(days, /formatDeviceDateTime/);
    assert.doesNotMatch(`${page}\n${form}\n${days}`, /BOSS|UTC|type=["']file["']|scan:\s*false/);
    const mail = readFileSync(join(root, "src/lib/mail.ts"), "utf8");
    const system = readFileSync(join(root, "src/lib/system-mail.server.ts"), "utf8");
    assert.match(mail, /requireCleanUpload/);
    assert.match(mail, /demoRecipientsAllowed/);
    assert.match(system, /demoRecipientAllowed/);
  });

  it("refuses a demo signup when the passwords differ and does not touch the database", async () => {
    let called = false;
    const result = await beginIndustryDemo(
      {
        q: async () => {
          called = true;
          return [];
        },
        now: new Date("2026-11-03T15:00:00Z"),
        ip: "203.0.113.10",
        linkBase: "https://crok.us.com",
        hashPassword: async () => "hashed-password",
        sendMail: async () => undefined,
      },
      {
        industryId: "industrial-controls",
        name: "Cora West",
        email: "cora.west@mail.example",
        password: "correct-horse-battery",
        confirmPassword: "other-horse-battery",
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "Passwords don't match");
    assert.equal(called, false);
  });

  it("still refuses a weak demo password when the confirmation matches", async () => {
    let called = false;
    const result = await beginIndustryDemo(
      {
        q: async () => {
          called = true;
          return [];
        },
        now: new Date("2026-11-03T15:00:00Z"),
        ip: "203.0.113.10",
        linkBase: "https://crok.us.com",
        hashPassword: async () => "hashed-password",
        sendMail: async () => undefined,
      },
      {
        industryId: "industrial-controls",
        name: "Cora West",
        email: "cora.west@mail.example",
        password: "short",
        confirmPassword: "short",
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "Use at least 12 characters.");
    assert.equal(called, false);
  });

  it("folds a plus address and refuses a disposable domain before any query", async () => {
    assert.equal(foldPlusAddress("Ada+West@Mail.Example"), "Ada@Mail.Example");
    assert.equal(cleanDemoEmail("  Ada+West+Sales@Mail.Example "), "ada@mail.example");
    assert.equal(cleanDemoEmail("+nope@mail.example"), null);
    assert.equal(cleanDemoEmail("ada@mail.example"), "ada@mail.example");
    assert.equal(isDisposableEmail("ada@mailinator.com"), true);
    assert.equal(isDisposableEmail("ada@inbox.mailinator.com"), true);
    assert.equal(isDisposableEmail("ada@mailinator.com.evil.example"), false);
    assert.equal(isDisposableEmail("ada@notmailinator.com"), false);
    assert.equal(isDisposableEmail("ada@mail.example"), false);
    assert.ok(DISPOSABLE_EMAIL_DOMAINS.has("mailinator.com"));
    let called = false;
    const result = await beginIndustryDemo(
      {
        q: async () => {
          called = true;
          return [];
        },
        now: new Date("2026-11-03T15:00:00Z"),
        ip: "203.0.113.10",
        linkBase: "https://crok.us.com",
        hashPassword: async () => "hashed-password",
        sendMail: async () => undefined,
      },
      {
        industryId: "industrial-controls",
        name: "Cora West",
        email: "cora.west+drop@mailinator.com",
        password: "correct-horse-battery",
        confirmPassword: "correct-horse-battery",
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, DISPOSABLE_EMAIL_ERROR);
    assert.equal(called, false);
  });

  it("requires a Turnstile answer when the check is configured", async () => {
    const env = { DEMO_TURNSTILE_SITE_KEY: "site-key", DEMO_TURNSTILE_SECRET_KEY: "check-key" };
    assert.equal(demoTurnstileSiteKey({}), null);
    assert.equal(demoTurnstileSiteKey({ DEMO_TURNSTILE_SITE_KEY: "site-key" }), null);
    assert.equal(demoTurnstileSiteKey(env), "site-key");
    assert.deepEqual(demoTurnstileHosts({}), ["crok.us.com", "estimate.crok.us.com"]);
    assert.ok(demoTurnstileHosts({ BETTER_AUTH_URL: "https://shop.example/desk" }).includes("shop.example"));
    const boom = async () => {
      throw new Error("should not fetch");
    };
    const missing = await verifyDemoTurnstile({ env, token: "", ip: "203.0.113.8", fetchImpl: boom });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.error, DEMO_TURNSTILE_ERROR);
    const off = await verifyDemoTurnstile({ env: {}, token: "", ip: "203.0.113.8", fetchImpl: boom });
    assert.equal(off.ok, true);
    const bad = await verifyDemoTurnstile({
      env,
      token: "bad-answer",
      ip: "203.0.113.8",
      fetchImpl: async () => ({ ok: true, json: async () => ({ success: false, hostname: "crok.us.com" }) }),
    });
    assert.equal(bad.ok, false);
    const evil = await verifyDemoTurnstile({
      env,
      token: "ok-answer",
      ip: "203.0.113.8",
      fetchImpl: async () => ({ ok: true, json: async () => ({ success: true, hostname: "evil.example" }) }),
    });
    assert.equal(evil.ok, false);
    const good = await verifyDemoTurnstile({
      env,
      token: "ok-answer",
      ip: "203.0.113.8",
      fetchImpl: async (url, init) => {
        assert.equal(url, TURNSTILE_VERIFY_URL);
        assert.equal(init.body.get("response"), "ok-answer");
        assert.equal(init.body.get("secret"), "check-key");
        assert.equal(init.body.get("remoteip"), "203.0.113.8");
        return { ok: true, json: async () => ({ success: true, hostname: "estimate.crok.us.com" }) };
      },
    });
    assert.equal(good.ok, true);
    const entry = readFileSync(join(root, "src/lib/industry-demo.ts"), "utf8");
    const form = readFileSync(join(root, "src/components/demo-signup.tsx"), "utf8");
    assert.ok(entry.indexOf("verifyDemoTurnstile(") < entry.indexOf("beginIndustryDemo("));
    assert.match(entry, /turnstileToken/);
    assert.match(entry, /getIndustryDemoCaptcha/);
    assert.match(form, /getIndustryDemoCaptcha/);
    assert.match(form, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
    assert.match(form, /data-testid="demo-turnstile"/);
    assert.doesNotMatch(form, /DEMO_TURNSTILE_SECRET_KEY/);
    assert.match(readFileSync(join(root, "src/lib/industry-demo/wipe.ts"), "utf8"), /purgeExpiredUnconfirmedDemoUsers/);
  });

  it("orders children first and refuses an unscoped delete", () => {
    const tables: WipeTable[] = [
      { name: "employees", columns: [{ name: "id", nullable: false }, { name: "shop_id", nullable: false }, { name: "user_id", nullable: true }] },
      { name: "field_jobs", columns: [{ name: "id", nullable: false }, { name: "shop_id", nullable: false }] },
      { name: "job_materials", columns: [{ name: "id", nullable: false }, { name: "field_job_id", nullable: false }] },
      { name: "parts", columns: [{ name: "id", nullable: false }, { name: "user_id", nullable: false }] },
      { name: "field_industries", columns: [{ name: "id", nullable: false }, { name: "user_id", nullable: false }] },
      { name: "time_codes", columns: [{ name: "id", nullable: false }, { name: "code", nullable: false }] },
      { name: "ai_access", columns: [{ name: "id", nullable: false }, { name: "shop_id", nullable: false }] },
      { name: "drawing_folders", columns: [{ name: "id", nullable: false }, { name: "shop_id", nullable: false }, { name: "parent_id", nullable: true }] },
      { name: "demo_company", columns: [{ name: "shop_id", nullable: false }] },
      { name: "cycle_a", columns: [{ name: "id", nullable: false }, { name: "shop_id", nullable: false }, { name: "b_id", nullable: false }] },
      { name: "cycle_b", columns: [{ name: "id", nullable: false }, { name: "shop_id", nullable: false }, { name: "a_id", nullable: false }] },
    ];
    const fks: WipeFk[] = [
      { name: "job_materials_job_fkey", child: "job_materials", parent: "field_jobs", childCols: ["field_job_id"], parentCols: ["id"], deferrable: false, onDelete: "r" },
      { name: "drawing_folders_parent_fkey", child: "drawing_folders", parent: "drawing_folders", childCols: ["parent_id"], parentCols: ["id"], deferrable: false, onDelete: "r" },
      { name: "cycle_a_b_fkey", child: "cycle_a", parent: "cycle_b", childCols: ["b_id"], parentCols: ["id"], deferrable: true, onDelete: "a" },
      { name: "cycle_b_a_fkey", child: "cycle_b", parent: "cycle_a", childCols: ["a_id"], parentCols: ["id"], deferrable: true, onDelete: "a" },
    ];
    const scope = buildWipeScope(tables, fks);
    assert.equal(scope.unbreakable.length, 0);
    assert.ok(scope.tables.indexOf("job_materials") < scope.tables.indexOf("field_jobs"));
    assert.ok(scope.tables.indexOf("field_industries") < scope.tables.indexOf("employees"));
    assert.equal(scope.tables.at(-1), "demo_company");
    assert.equal(scope.tables.includes("time_codes"), false);
    assert.equal(scope.tables.includes("ai_access"), false);
    assert.equal(scope.where.has("time_codes"), false);
    const folders = scope.steps.find((step) => step.kind === "null" && step.table === "drawing_folders");
    assert.ok(folders && folders.kind === "null" && folders.columns.includes("parent_id"));
    const deferred = scope.steps.find((step) => step.kind === "defer");
    assert.ok(deferred && deferred.kind === "defer");
    assert.ok(deferred.names.includes("cycle_a_b_fkey") || deferred.names.includes("cycle_b_a_fkey"));
    for (const name of scope.tables) {
      const pred = scope.where.get(name);
      assert.ok(pred, name);
      assert.match(pred, /\$1/);
      assert.doesNotMatch(pred, /delete from/i);
      assert.match(guardedWhere(pred), /demo_company/);
    }
    assert.throws(() => quoteIdent("shop id"), /Refusing identifier/);
    const parts = scope.where.get("parts") ?? "";
    assert.match(parts, /"user_id" = \$1/);
    assert.match(scope.where.get("employees") ?? "", /"shop_id" = \$1/);
  });

  it("keeps the replica session parameter out of app code and the worker", () => {
    const needle = ["session", "replication", "role"].join("_");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name === "node_modules" || name === "ai-map") continue;
          walk(path);
          continue;
        }
        if (!/\.(ts|tsx|js|mjs)$/.test(name) || /\.test\.(ts|tsx|js|mjs)$/.test(name)) continue;
        if (readFileSync(path, "utf8").includes(needle)) hits.push(path.slice(root.length + 1));
      }
    };
    walk(join(root, "src"));
    for (const file of ["scripts/crok-worker.mjs", "scripts/job-tasks.mjs"]) {
      if (readFileSync(join(root, file), "utf8").includes(needle)) hits.push(file);
    }
    assert.deepEqual(hits, []);
    const migration = readFileSync(join(root, "migrations/0245_demo_wipe_frozen.sql"), "utf8");
    assert.match(migration, /security invoker/i);
    assert.doesNotMatch(migration, /security definer/i);
    assert.equal(migration.includes(needle), false);
    assert.doesNotMatch(migration, /grant\s+set\s+on\s+parameter/i);
  });
});

describe("industry demo company", () => {
  let q: Q;
  let db: { transaction<T>(fn: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<T>): Promise<T> };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite();
    db = pg;
    q = async <T>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      try {
        await pg.exec(readFileSync(join(dir, name), "utf8"));
      } catch (err) {
        throw new Error(`${name}: ${err instanceof Error ? err.message : err}`);
      }
    }
    await pg.exec(readFileSync(join(dir, "auth/0001_auth.sql"), "utf8"));
  });

  it("keeps prospect copies apart and does not read a real company", async () => {
    await q(
      `insert into parts (user_id, part_number, description, unit_cost) values ('real-shop', 'REAL-1', 'Real breaker', 12)`,
    );
    await q(
      `insert into projects (user_id, year, seq, number, name, status, bid_state) values ('real-shop', 2026, 1, 'R-1', 'Real plant', 'active', 'accepted')`,
    );
    await q(
      `insert into employees (shop_id, user_id, name, email, role) values ('real-shop', 'real-user', 'Real Owner', 'real.owner@real.example', 'owner')`,
    );
    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ('real-user', 'Real Owner', 'real.owner@real.example', true, now(), now())`,
    );
    const sqlLog: string[] = [];
    const logged: Q = async (text, params) => {
      sqlLog.push(text);
      return q(text, params);
    };
    await applyIndustryDemo(logged, INDUSTRIAL_CONTROLS, { userId: "prospect-a", name: "Ada North", email: "ada.north@mail.example" }, demoShopId("industrial-controls", "prospect-a"));
    await applyIndustryDemo(q, INDUSTRIAL_CONTROLS, { userId: "prospect-b", name: "Ben South", email: "ben.south@mail.example" }, demoShopId("industrial-controls", "prospect-b"));
    assert.equal(sqlLog.some((sql) => /\bselect\b/i.test(sql)), false);
    const shopA = demoShopId("industrial-controls", "prospect-a");
    const shopB = demoShopId("industrial-controls", "prospect-b");
    assert.notEqual(shopA, shopB);
    const partsA = await q<{ id: number }>(`select id from parts where user_id = $1`, [shopA]);
    const partsB = await q<{ id: number }>(`select id from parts where user_id = $1`, [shopB]);
    assert.equal(partsA.length, counts.parts + counts.assemblies);
    assert.equal(partsB.length, counts.parts + counts.assemblies);
    assert.equal(partsA.filter((row) => partsB.some((other) => other.id === row.id)).length, 0);
    const realParts = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = 'real-shop'`);
    assert.equal(realParts[0]?.n, 1);
    const peopleA = await q<{ email: string }>(`select email from employees where shop_id = $1`, [shopA]);
    assert.equal(peopleA.length, counts.employees);
    assert.equal(peopleA.some((row) => row.email === "ben.south@mail.example"), false);
    assert.equal(peopleA.some((row) => row.email === "ada.north@mail.example"), true);
    const jobsA = await q<{ n: number }>(`select count(*)::int as n from field_jobs where shop_id = $1`, [shopA]);
    assert.equal(jobsA[0]?.n, counts.jobs);
    const pending = await q<{ n: number }>(
      `select count(*)::int as n from projects p
        where p.user_id = $1 and p.bid_state = 'published' and p.number = 'E-1003'
          and not exists (select 1 from estimate_signoffs s where s.project_id = p.id)`,
      [shopA],
    );
    assert.equal(pending[0]?.n, 1);
  });

  it("refuses the desk until the email is confirmed", async () => {
    const now = new Date("2026-11-03T15:00:00Z");
    const sent: string[] = [];
    const started = await beginIndustryDemo(
      {
        q,
        now,
        ip: "203.0.113.10",
        linkBase: "https://crok.us.com",
        hashPassword: async () => "hashed-password",
        sendMail: async (_to, _subject, text) => {
          sent.push(text);
        },
      },
      {
        industryId: "industrial-controls",
        name: "Cora West",
        email: "cora.west@mail.example",
        password: "correct-horse-battery", confirmPassword: "correct-horse-battery",
      },
    );
    assert.equal(started.ok, true);
    const before = await q<{ n: number; verified: boolean }>(
      `select count(*)::int as n, bool_or("emailVerified") as verified from "user" u
        left join employees e on lower(e.email) = lower(u.email)
       where lower(u.email) = 'cora.west@mail.example'`,
    );
    assert.equal(before[0]?.verified, false);
    const seated = await q<{ n: number }>(`select count(*)::int as n from employees where lower(email) = 'cora.west@mail.example'`);
    assert.equal(seated[0]?.n, 0);
    const refusal = await demoSignInRefusal(q, "cora.west@mail.example", now);
    assert.match(refusal ?? "", /Confirm your email/);
    const token = /token=([A-Za-z0-9_-]+)/.exec(sent[0] ?? "")?.[1] ?? "";
    assert.ok(token);
    assert.equal(await confirmIndustryDemo(q, token, now), true);
    const after = await q<{ verified: boolean }>(`select "emailVerified" as verified from "user" where lower(email) = 'cora.west@mail.example'`);
    assert.equal(after[0]?.verified, true);
    assert.equal(await demoSignInRefusal(q, "cora.west@mail.example", now), null);
    const shop = await q<{ shop_id: string; owner_user_id: string }>(
      `select shop_id, owner_user_id from demo_company where lower(owner_email) = 'cora.west@mail.example'`,
    );
    assert.equal(shop.length, 1);
    const ownParts = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = $1`, [shop[0]!.shop_id]);
    assert.equal(ownParts[0]?.n, counts.parts + counts.assemblies);
    const other = await q<{ n: number }>(
      `select count(*)::int as n from parts where user_id = $1 and user_id <> $2`,
      [demoShopId("industrial-controls", "prospect-a"), shop[0]!.shop_id],
    );
    assert.equal(other[0]?.n, counts.parts + counts.assemblies);
    const status = await industryDemoForUser(q, shop[0]!.owner_user_id, now);
    assert.equal(status?.days, 14);
    assert.equal(status?.label, "Industrial Controls");
    assert.doesNotMatch(JSON.stringify(status), /UTC/);
  });

  it("rate limits signups by email and by network", async () => {
    const now = new Date("2026-11-03T18:00:00Z");
    const deps = {
      q,
      now,
      ip: "203.0.113.44",
      linkBase: "https://crok.us.com",
      hashPassword: async () => "hashed-password",
      sendMail: async () => undefined,
    };
    for (let i = 0; i < 3; i += 1) {
      const result = await beginIndustryDemo(deps, {
        industryId: "industrial-controls",
        name: "Repeated Person",
        email: "repeat.person@mail.example",
        password: "correct-horse-battery", confirmPassword: "correct-horse-battery",
      });
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const fourth = await beginIndustryDemo(deps, {
      industryId: "industrial-controls",
      name: "Repeated Person",
      email: "repeat.person@mail.example",
      password: "correct-horse-battery", confirmPassword: "correct-horse-battery",
    });
    assert.equal(fourth.ok, false);
    if (!fourth.ok) assert.match(fourth.error, /too many times today/i);
    for (let i = 0; i < 5; i += 1) {
      const result = await beginIndustryDemo(
        { ...deps, ip: "203.0.113.77" },
        {
          industryId: "industrial-controls",
          name: `Net ${i}`,
          email: `net${i}@mail.example`,
          password: "correct-horse-battery", confirmPassword: "correct-horse-battery",
        },
      );
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const blocked = await beginIndustryDemo(
      { ...deps, ip: "203.0.113.77" },
      {
        industryId: "industrial-controls",
        name: "Net extra",
        email: "net-extra@mail.example",
        password: "correct-horse-battery", confirmPassword: "correct-horse-battery",
      },
    );
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.match(blocked.error, /this network/i);
  });

  it("wipes only expired demo companies", async () => {
    const now = new Date("2026-11-03T15:00:00Z");
    const open = async (email: string, name: string, ip: string) => {
      const sent: string[] = [];
      const started = await beginIndustryDemo(
        {
          q,
          now,
          ip,
          linkBase: "https://crok.us.com",
          hashPassword: async () => "hashed-password",
          sendMail: async (_to, _subject, text) => {
            sent.push(text);
          },
        },
        { industryId: "industrial-controls", name, email, password: "correct-horse-battery", confirmPassword: "correct-horse-battery" },
      );
      assert.equal(started.ok, true, JSON.stringify(started));
      const token = /token=([A-Za-z0-9_-]+)/.exec(sent[0] ?? "")?.[1] ?? "";
      assert.equal(await confirmIndustryDemo(q, token, now), true);
      return (await q<{ shop_id: string; owner_user_id: string }>(
        `select shop_id, owner_user_id from demo_company where lower(owner_email) = $1`,
        [email],
      ))[0]!;
    };
    const expired = await open("expired.demo@mail.example", "Erin Expired", "203.0.113.90");
    const fresh = await open("fresh.demo@mail.example", "Finn Fresh", "203.0.113.91");
    await q(`update demo_company set expires_at = '2026-10-01T00:00:00Z' where shop_id = $1`, [expired.shop_id]);
    await q(
      `insert into shop_files (user_id, filename, shop_id) values ($1, 'demo.txt', $1), ('real-shop', 'keep.txt', 'real-shop')`,
      [expired.shop_id],
    );
    const later = new Date("2026-11-10T15:00:00Z");
    const result = await db.transaction(async (tx) => {
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      return wipeExpiredIndustryDemos(tq, later);
    });
    assert.ok(result.wiped.includes(expired.shop_id));
    assert.equal(result.wiped.includes(fresh.shop_id), false);
    const gone = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = $1`, [expired.shop_id]);
    const stay = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = $1`, [fresh.shop_id]);
    const real = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = 'real-shop'`);
    const realJob = await q<{ n: number }>(`select count(*)::int as n from projects where user_id = 'real-shop' and name = 'Real plant'`);
    const realUser = await q<{ n: number }>(`select count(*)::int as n from "user" where id = 'real-user'`);
    const expiredUser = await q<{ n: number }>(`select count(*)::int as n from "user" where id = $1`, [expired.owner_user_id]);
    const freshUser = await q<{ n: number }>(`select count(*)::int as n from "user" where id = $1`, [fresh.owner_user_id]);
    const demoFile = await q<{ n: number }>(`select count(*)::int as n from shop_files where shop_id = $1`, [expired.shop_id]);
    const realFile = await q<{ n: number }>(`select count(*)::int as n from shop_files where shop_id = 'real-shop'`);
    const demoAccepted = await q<{ n: number }>(
      `select count(*)::int as n from projects where user_id = $1 and bid_state in ('published', 'accepted')`,
      [expired.shop_id],
    );
    const freshAccepted = await q<{ n: number }>(
      `select count(*)::int as n from projects where user_id = $1 and bid_state in ('published', 'accepted')`,
      [fresh.shop_id],
    );
    const timeCode = await q<{ n: number }>(`select count(*)::int as n from time_codes where code = 910`);
    assert.equal(gone[0]?.n, 0);
    assert.equal(stay[0]?.n, counts.parts + counts.assemblies);
    assert.equal(real[0]?.n, 1);
    assert.equal(realJob[0]?.n, 1);
    assert.equal(realUser[0]?.n, 1);
    assert.equal(expiredUser[0]?.n, 0);
    assert.equal(freshUser[0]?.n, 1);
    assert.equal(demoFile[0]?.n, 0);
    assert.equal(realFile[0]?.n, 1);
    assert.equal(demoAccepted[0]?.n, 0);
    assert.ok((freshAccepted[0]?.n ?? 0) > 0);
    assert.equal(timeCode[0]?.n, 1);
  });

  it("folds plus addresses into one signup and one daily limit", async () => {
    const now = new Date("2026-11-04T12:00:00Z");
    const deps = {
      q,
      now,
      ip: "203.0.113.120",
      linkBase: "https://crok.us.com",
      hashPassword: async () => "hashed-password",
      sendMail: async () => undefined,
    };
    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ('seated-fold', 'Seated Fold', 'seated.fold@mail.example', true, $1, $1)`,
      [now.toISOString()],
    );
    const seated = await beginIndustryDemo(deps, {
      industryId: "industrial-controls",
      name: "Seated Fold",
      email: "seated.fold+extra@mail.example",
      password: "correct-horse-battery",
      confirmPassword: "correct-horse-battery",
    });
    assert.equal(seated.ok, false);
    if (!seated.ok) assert.match(seated.error, /already has a CROK account/i);
    for (const email of ["plus.person+a@mail.example", "Plus.Person+b@Mail.Example", "plus.person+c@mail.example"]) {
      const result = await beginIndustryDemo(deps, {
        industryId: "industrial-controls",
        name: "Plus Person",
        email,
        password: "correct-horse-battery",
        confirmPassword: "correct-horse-battery",
      });
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const users = await q<{ email: string; n: number }>(
      `select email, count(*)::int as n from "user" where lower(email) = 'plus.person@mail.example' group by email`,
    );
    assert.equal(users.length, 1);
    assert.equal(users[0]?.email, "plus.person@mail.example");
    assert.equal(users[0]?.n, 1);
    const signups = await q<{ n: number }>(
      `select count(*)::int as n from demo_signup where lower(email) = 'plus.person@mail.example'`,
    );
    assert.equal(signups[0]?.n, 3);
    const fourth = await beginIndustryDemo(deps, {
      industryId: "industrial-controls",
      name: "Plus Person",
      email: "plus.person+d@mail.example",
      password: "correct-horse-battery",
      confirmPassword: "correct-horse-battery",
    });
    assert.equal(fourth.ok, false);
    if (!fourth.ok) assert.match(fourth.error, /too many times today/i);
  });

  it("purges expired unconfirmed demo users and leaves everyone else", async () => {
    const now = new Date("2026-11-05T15:00:00Z");
    const open = async (email: string, ip: string) => {
      const started = await beginIndustryDemo(
        {
          q,
          now,
          ip,
          linkBase: "https://crok.us.com",
          hashPassword: async () => "hashed-password",
          sendMail: async () => undefined,
        },
        {
          industryId: "industrial-controls",
          name: "Purge Person",
          email,
          password: "correct-horse-battery",
          confirmPassword: "correct-horse-battery",
        },
      );
      assert.equal(started.ok, true, JSON.stringify(started));
    };
    await open("purge.me@mail.example", "203.0.113.160");
    await open("wait.me@mail.example", "203.0.113.161");
    await open("owner.demo@mail.example", "203.0.113.162");
    const purgeId = (await q<{ id: string }>(`select id from "user" where lower(email) = 'purge.me@mail.example'`))[0]!.id;
    await q(`update demo_signup set expires_at = '2026-11-04T00:00:00Z' where lower(email) = 'purge.me@mail.example'`);
    await q(`update demo_signup set expires_at = '2026-11-04T00:00:00Z' where lower(email) = 'owner.demo@mail.example'`);
    await q(`insert into shop_owner (email, source) values ('owner.demo@mail.example', 'setup')`);
    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ('keep-admin', 'Keep Admin', 'keep.admin@mail.example', false, $1, $1)`,
      [now.toISOString()],
    );
    const later = new Date("2026-11-06T12:00:00Z");
    const result = await db.transaction(async (tx) => {
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      return wipeExpiredIndustryDemos(tq, later);
    });
    assert.ok(result.purged >= 1);
    const gone = await q<{ n: number }>(`select count(*)::int as n from "user" where lower(email) = 'purge.me@mail.example'`);
    const goneAccount = await q<{ n: number }>(`select count(*)::int as n from account where "userId" = $1`, [purgeId]);
    const goneSignup = await q<{ n: number }>(`select count(*)::int as n from demo_signup where user_id = $1`, [purgeId]);
    const waiting = await q<{ n: number }>(`select count(*)::int as n from "user" where lower(email) = 'wait.me@mail.example'`);
    const owner = await q<{ n: number }>(`select count(*)::int as n from "user" where lower(email) = 'owner.demo@mail.example'`);
    const admin = await q<{ n: number }>(`select count(*)::int as n from "user" where id = 'keep-admin'`);
    const real = await q<{ n: number }>(`select count(*)::int as n from "user" where id = 'real-user'`);
    assert.equal(gone[0]?.n, 0);
    assert.equal(goneAccount[0]?.n, 0);
    assert.equal(goneSignup[0]?.n, 0);
    assert.equal(waiting[0]?.n, 1);
    assert.equal(owner[0]?.n, 1);
    assert.equal(admin[0]?.n, 1);
    assert.equal(real[0]?.n, 1);
  });

  it("stops a new demo when the live company cap is reached", async () => {
    const now = new Date("2026-11-05T16:00:00Z");
    const live = await q<{ n: number }>(`select count(*)::int as n from demo_company where expires_at > $1`, [now.toISOString()]);
    const have = Number(live[0]?.n ?? 0);
    assert.ok(have < DEMO_LIVE_CAP);
    const sent: string[] = [];
    const started = await beginIndustryDemo(
      {
        q,
        now,
        ip: "203.0.113.170",
        linkBase: "https://crok.us.com",
        hashPassword: async () => "hashed-password",
        sendMail: async (_to, _subject, text) => {
          sent.push(text);
        },
      },
      {
        industryId: "industrial-controls",
        name: "Cap Confirm",
        email: "cap.confirm@mail.example",
        password: "correct-horse-battery",
        confirmPassword: "correct-horse-battery",
      },
    );
    assert.equal(started.ok, true, JSON.stringify(started));
    const token = /token=([A-Za-z0-9_-]+)/.exec(sent[0] ?? "")?.[1] ?? "";
    assert.ok(token);
    for (let i = 0; i < DEMO_LIVE_CAP - have; i += 1) {
      await q(
        `insert into demo_company (shop_id, industry_id, owner_user_id, owner_email, signup_ip, created_at, expires_at)
         values ($1, 'industrial-controls', $2, $3, $4, $5, $6)`,
        [`cap-shop-${i}`, `cap-user-${i}`, `cap${i}@mail.example`, `198.51.100.${(i % 200) + 1}`, now.toISOString(), "2026-12-01T00:00:00Z"],
      );
    }
    assert.equal(await confirmIndustryDemo(q, token, now), false);
    const created = await q<{ n: number; verified: boolean }>(
      `select count(*)::int as n, bool_or("emailVerified") as verified from "user" where lower(email) = 'cap.confirm@mail.example'`,
    );
    assert.equal(created[0]?.n, 1);
    assert.equal(created[0]?.verified, false);
    const company = await q<{ n: number }>(
      `select count(*)::int as n from demo_company where lower(owner_email) = 'cap.confirm@mail.example'`,
    );
    assert.equal(company[0]?.n, 0);
    const full = await beginIndustryDemo(
      {
        q,
        now,
        ip: "203.0.113.171",
        linkBase: "https://crok.us.com",
        hashPassword: async () => "hashed-password",
        sendMail: async () => undefined,
      },
      {
        industryId: "industrial-controls",
        name: "Cap Full",
        email: "cap.full@mail.example",
        password: "correct-horse-battery",
        confirmPassword: "correct-horse-battery",
      },
    );
    assert.equal(full.ok, false);
    if (!full.ok) assert.match(full.error, /full right now/i);
    const fullUser = await q<{ n: number }>(`select count(*)::int as n from "user" where lower(email) = 'cap.full@mail.example'`);
    assert.equal(fullUser[0]?.n, 0);
  });

  it("orders deletes from the live foreign keys", async () => {
    const cols = await q<{ table_name: string; column_name: string; nullable: boolean }>(
      `select c.relname as table_name, a.attname as column_name, not a.attnotnull as nullable
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid
        where n.nspname = 'public' and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped`,
    );
    const tables = new Map<string, WipeTable>();
    for (const row of cols) {
      const nullable = row.nullable === true || (row.nullable as unknown) === "t";
      let table = tables.get(row.table_name);
      if (!table) {
        table = { name: row.table_name, columns: [] };
        tables.set(row.table_name, table);
      }
      table.columns.push({ name: row.column_name, nullable });
    }
    const asCols = (value: unknown): string[] => {
      if (Array.isArray(value)) return value.map((item) => String(item));
      if (typeof value !== "string" || value === "{}") return [];
      return value.replace(/^\{|\}$/g, "").split(",").map((item) => item.replace(/^"|"$/g, ""));
    };
    const fkRows = await q<{
      name: string;
      child: string;
      parent: string;
      child_cols: unknown;
      parent_cols: unknown;
      deferrable: boolean;
      on_delete: string;
    }>(
      `select con.conname as name, src.relname as child, dst.relname as parent,
              (select array_agg(sa.attname order by ck.ord)
                 from unnest(con.conkey) with ordinality as ck(attnum, ord)
                 join pg_attribute sa on sa.attrelid = src.oid and sa.attnum = ck.attnum) as child_cols,
              (select array_agg(da.attname order by pk.ord)
                 from unnest(con.confkey) with ordinality as pk(attnum, ord)
                 join pg_attribute da on da.attrelid = dst.oid and da.attnum = pk.attnum) as parent_cols,
              con.condeferrable as deferrable, con.confdeltype as on_delete
         from pg_constraint con
         join pg_class src on src.oid = con.conrelid
         join pg_class dst on dst.oid = con.confrelid
         join pg_namespace ns on ns.oid = src.relnamespace
        where con.contype = 'f' and ns.nspname = 'public'`,
    );
    const fks: WipeFk[] = fkRows.map((row) => ({
      name: row.name,
      child: row.child,
      parent: row.parent,
      childCols: asCols(row.child_cols),
      parentCols: asCols(row.parent_cols),
      deferrable: row.deferrable === true || (row.deferrable as unknown) === "t",
      onDelete: String(row.on_delete || "a"),
    }));
    const scope = buildWipeScope([...tables.values()], fks);
    assert.deepEqual(scope.unbreakable, []);
    assert.equal(scope.tables.includes("ai_access"), false);
    assert.equal(scope.tables.includes("time_codes"), false);
    assert.equal(scope.tables.at(-1), "demo_company");
    for (const name of ["parts", "projects", "field_jobs", "employees", "drawing_folders", "demo_company"]) {
      assert.ok(scope.tables.includes(name), name);
      assert.match(scope.where.get(name) ?? "", /\$1/);
    }
    const folders = scope.steps.find((step) => step.kind === "null" && step.table === "drawing_folders");
    assert.ok(folders && folders.kind === "null" && folders.columns.includes("parent_id"));
    for (const fk of fks) {
      if (fk.onDelete !== "a" && fk.onDelete !== "r") continue;
      if (!scope.tables.includes(fk.child) || !scope.tables.includes(fk.parent)) continue;
      if (fk.child === fk.parent) {
        const handled = scope.steps.some(
          (step) =>
            (step.kind === "null" && step.table === fk.child && fk.childCols.every((col) => step.columns.includes(col))) ||
            (step.kind === "leaves" && step.table === fk.child) ||
            (step.kind === "defer" && step.names.includes(fk.name)),
        );
        assert.ok(handled, fk.name);
        continue;
      }
      const nulled = scope.steps.some(
        (step) => step.kind === "null" && step.table === fk.child && fk.childCols.every((col) => step.columns.includes(col)),
      );
      const deferred = scope.steps.some((step) => step.kind === "defer" && step.names.includes(fk.name));
      if (nulled || deferred) continue;
      assert.ok(
        scope.tables.indexOf(fk.child) < scope.tables.indexOf(fk.parent),
        `${fk.name}: ${fk.child} before ${fk.parent}`,
      );
    }
  });

  it("wipes an expired demo as a non-owner role and leaves a real shop", async () => {
    const role = await q<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `select rolsuper, rolbypassrls from pg_roles where rolname = 'crok_app'`,
    );
    assert.equal(role[0]?.rolsuper, false);
    assert.equal(role[0]?.rolbypassrls, false);
    const folder = await q<{ owner: string; forced: boolean }>(
      `select r.rolname as owner, c.relforcerowsecurity as forced
         from pg_class c
         join pg_roles r on r.oid = c.relowner
        where c.relname = 'drawing_folders'`,
    );
    assert.notEqual(folder[0]?.owner, "crok_app");
    assert.equal(folder[0]?.forced, true);
    await q(`grant select, insert, update, delete on all tables in schema public to crok_app`);
    await q(`grant usage, select, update on all sequences in schema public to crok_app`);
    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.query(`set local role crok_app`);
          await tx.query(`select set_config('session_replication_role', 'replica', true)`);
        }),
      /permission denied/,
    );

    const ownerId = "wipe-owner-1";
    const shopId = demoShopId("industrial-controls", ownerId);
    const now = new Date();
    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ($1, 'Wipe Owner', 'wipe.owner@mail.example', true, $2, $2)`,
      [ownerId, now.toISOString()],
    );
    await q(
      `insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt", password)
       values ('wipe-acct-1', $1, 'credential', $1, $2, $2, 'hashed')`,
      [ownerId, now.toISOString()],
    );
    await q(
      `insert into session (id, "expiresAt", token, "createdAt", "updatedAt", "userId")
       values ('wipe-sess-1', $2, 'wipe-session-token', $2, $2, $1)`,
      [ownerId, now.toISOString()],
    );
    await applyIndustryDemo(
      q,
      INDUSTRIAL_CONTROLS,
      { userId: ownerId, name: "Wipe Owner", email: "wipe.owner@mail.example" },
      shopId,
    );
    await q(
      `insert into demo_company (shop_id, industry_id, owner_user_id, owner_email, signup_ip, created_at, expires_at)
       values ($1, 'industrial-controls', $2, 'wipe.owner@mail.example', '203.0.113.200', $3, '2020-01-01T00:00:00Z')`,
      [shopId, ownerId, now.toISOString()],
    );
    const parent = await q<{ id: string }>(
      `insert into drawing_folders (shop_id, name, created_by) values ($1, 'Demo parent', $2) returning id`,
      [shopId, ownerId],
    );
    await q(`insert into drawing_folders (shop_id, name, parent_id, created_by) values ($1, 'Demo child', $2, $3)`, [
      shopId,
      parent[0]!.id,
      ownerId,
    ]);
    await q(`insert into shop_files (user_id, filename, shop_id) values ($1, 'demo.txt', $1)`, [shopId]);

    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ('kept-user', 'Kept Owner', 'kept.owner@real.example', true, $1, $1)`,
      [now.toISOString()],
    );
    await q(
      `insert into employees (shop_id, user_id, name, email, role)
       values ('kept-shop', 'kept-user', 'Kept Owner', 'kept.owner@real.example', 'owner')`,
    );
    await q(
      `insert into parts (user_id, part_number, description, unit_cost) values ('kept-shop', 'KEEP-1', 'Kept breaker', 12)`,
    );
    await q(
      `insert into projects (user_id, year, seq, number, name, status, bid_state)
       values ('kept-shop', 2026, 9, 'K-1', 'Kept plant', 'active', 'accepted')`,
    );
    await q(`insert into drawing_folders (shop_id, name, created_by) values ('kept-shop', 'Keep drawings', 'kept-user')`);
    await q(`insert into shop_files (user_id, filename, shop_id) values ('kept-shop', 'keep.txt', 'kept-shop')`);
    await q(
      `insert into session (id, "expiresAt", token, "createdAt", "updatedAt", "userId")
       values ('kept-sess-1', $1, 'kept-session-token', $1, $1, 'kept-user')`,
      [now.toISOString()],
    );

    const liveId = "dlivewipe";
    await q(
      `insert into demo_company (shop_id, industry_id, owner_user_id, owner_email, signup_ip, created_at, expires_at)
       values ($1, 'industrial-controls', 'live-owner', 'live.owner@mail.example', '203.0.113.201', $2, '2099-01-01T00:00:00Z')`,
      [liveId, now.toISOString()],
    );
    await q(`insert into parts (user_id, part_number, description, unit_cost) values ($1, 'LIVE-1', 'Live breaker', 4)`, [liveId]);
    await q(
      `insert into projects (user_id, year, seq, number, name, status, bid_state)
       values ($1, 2026, 8, 'L-1', 'Live plant', 'estimate', 'accepted')`,
      [liveId],
    );
    await q(`insert into drawing_folders (shop_id, name) values ($1, 'Live drawings')`, [liveId]);

    const codesBefore = await q<{ n: number }>(`select count(*)::int as n from time_codes`);
    const modulesBefore = await q<{ n: number }>(`select count(*)::int as n from company_module`);

    let stopped = 0;
    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.query(`set local role crok_app`);
          const tq: Q = async (text, params = []) => {
            if (/^\s*delete\s+from/i.test(text)) {
              stopped += 1;
              if (stopped === 2) throw new Error("stop wipe");
            }
            return (await tx.query(text, params)).rows as never;
          };
          await wipeExpiredIndustryDemos(tq, now);
        }),
      /stop wipe/,
    );
    const mid = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = $1`, [shopId]);
    assert.equal(mid[0]?.n, counts.parts + counts.assemblies);

    const result = await db.transaction(async (tx) => {
      await tx.query(`set local role crok_app`);
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      return wipeExpiredIndustryDemos(tq, now);
    });
    assert.ok(result.wiped.includes(shopId));
    assert.equal(result.wiped.includes(liveId), false);

    const demoParts = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = $1`, [shopId]);
    const demoJobs = await q<{ n: number }>(`select count(*)::int as n from field_jobs where shop_id = $1`, [shopId]);
    const demoProjects = await q<{ n: number }>(`select count(*)::int as n from projects where user_id = $1`, [shopId]);
    const demoFolders = await q<{ n: number }>(`select count(*)::int as n from drawing_folders where shop_id = $1`, [shopId]);
    const demoCompany = await q<{ n: number }>(`select count(*)::int as n from demo_company where shop_id = $1`, [shopId]);
    const demoUser = await q<{ n: number }>(`select count(*)::int as n from "user" where id = $1`, [ownerId]);
    const demoSession = await q<{ n: number }>(`select count(*)::int as n from session where "userId" = $1`, [ownerId]);
    const keptParts = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = 'kept-shop'`);
    const keptJob = await q<{ n: number }>(
      `select count(*)::int as n from projects where user_id = 'kept-shop' and name = 'Kept plant'`,
    );
    const keptFolders = await q<{ n: number }>(`select count(*)::int as n from drawing_folders where shop_id = 'kept-shop'`);
    const keptFiles = await q<{ n: number }>(`select count(*)::int as n from shop_files where shop_id = 'kept-shop'`);
    const keptUser = await q<{ n: number }>(`select count(*)::int as n from "user" where id = 'kept-user'`);
    const keptSession = await q<{ n: number }>(`select count(*)::int as n from session where id = 'kept-sess-1'`);
    const liveParts = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = $1`, [liveId]);
    const liveProjects = await q<{ n: number }>(`select count(*)::int as n from projects where user_id = $1`, [liveId]);
    const liveFolders = await q<{ n: number }>(`select count(*)::int as n from drawing_folders where shop_id = $1`, [liveId]);
    const liveCompany = await q<{ n: number }>(`select count(*)::int as n from demo_company where shop_id = $1`, [liveId]);
    const codesAfter = await q<{ n: number }>(`select count(*)::int as n from time_codes`);
    const modulesAfter = await q<{ n: number }>(`select count(*)::int as n from company_module`);
    assert.equal(demoParts[0]?.n, 0);
    assert.equal(demoJobs[0]?.n, 0);
    assert.equal(demoProjects[0]?.n, 0);
    assert.equal(demoFolders[0]?.n, 0);
    assert.equal(demoCompany[0]?.n, 0);
    assert.equal(demoUser[0]?.n, 0);
    assert.equal(demoSession[0]?.n, 0);
    assert.equal(keptParts[0]?.n, 1);
    assert.equal(keptJob[0]?.n, 1);
    assert.equal(keptFolders[0]?.n, 1);
    assert.equal(keptFiles[0]?.n, 1);
    assert.equal(keptUser[0]?.n, 1);
    assert.equal(keptSession[0]?.n, 1);
    assert.equal(liveParts[0]?.n, 1);
    assert.equal(liveProjects[0]?.n, 1);
    assert.equal(liveFolders[0]?.n, 1);
    assert.equal(liveCompany[0]?.n, 1);
    assert.equal(codesAfter[0]?.n, codesBefore[0]?.n);
    assert.equal(modulesAfter[0]?.n, modulesBefore[0]?.n);

    const again = await db.transaction(async (tx) => {
      await tx.query(`set local role crok_app`);
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      return wipeExpiredIndustryDemos(tq, now);
    });
    assert.equal(again.wiped.includes(shopId), false);
    assert.equal(again.wiped.includes(liveId), false);
    const keptStill = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = 'kept-shop'`);
    assert.equal(keptStill[0]?.n, 1);

    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.query(`set local role crok_app`);
          await tx.query(`select set_config('crok.shop_id', 'kept-shop', true), set_config('crok.user_id', 'kept-user', true)`);
          await tx.query(`delete from projects where user_id = 'kept-shop' and name = 'Kept plant'`);
        }),
      /accepted|submitted|revision/i,
    );
    await assert.rejects(
      () =>
        db.transaction(async (tx) => {
          await tx.query(`set local role crok_app`);
          await tx.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', 'live-owner', true)`, [liveId]);
          await tx.query(`delete from projects where user_id = $1`, [liveId]);
        }),
      /accepted|submitted|revision/i,
    );
    const keptAfterLock = await q<{ n: number }>(
      `select count(*)::int as n from projects where user_id = 'kept-shop' and name = 'Kept plant'`,
    );
    const liveAfterLock = await q<{ n: number }>(`select count(*)::int as n from projects where user_id = $1`, [liveId]);
    assert.equal(keptAfterLock[0]?.n, 1);
    assert.equal(liveAfterLock[0]?.n, 1);
  });
});
