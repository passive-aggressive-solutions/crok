import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { verifyPassword } from "better-auth/crypto";
import { APP_MODULES } from "./modules.ts";
import { hashCredentialPassword } from "./credential-password.ts";
import { DEFAULT_ROLE_RANK } from "./contract-review-core.ts";
import { passwordProblem } from "./auth/reset-core.ts";
import {
  TEST_SHOP_TAG,
  accessForRole,
  prefixProblem,
  strongPassword,
  testShopDecision,
  testShopEmail,
} from "./test-shop-core.ts";
import { createTestShop, removeTestShop, unlinkTestShopPasswordFile, type Q } from "./test-shop.ts";

const moduleIds = APP_MODULES.map((mod) => mod.id);

function roleBlock(src: string, slug: string): Record<string, string> {
  const start = src.indexOf(`\n  ${slug}: {`);
  assert.ok(start > 0, slug);
  const end = src.indexOf("\n  }", start);
  const block = src.slice(start, end);
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/(\w+): "(\w+)"/g)) out[match[1]!] = match[2]!;
  return out;
}

test("production refuses and an allow flag does not override it", () => {
  const prod = testShopDecision({ CROK_ENVIRONMENT: "prod", CROK_ALLOW_TEST_SHOPS: "1" });
  assert.equal(prod.ok, false);
  if (!prod.ok) {
    assert.equal(prod.code, "refused_production");
    assert.match(prod.message, /production/);
  }
  assert.equal(testShopDecision({ CROK_DEPLOY_ENV: "production" }).ok, false);
  assert.equal(testShopDecision({ CROK_ENVIRONMENT: "staging", CROK_PUBLIC_URL: "https://estimate.crok.us.com" }).ok, false);
  assert.equal(testShopDecision({ CROK_ENVIRONMENT: "staging" }).ok, true);
  assert.equal(testShopDecision({ CROK_DEPLOY_ENV: "staging" }).ok, true);
  assert.equal(testShopDecision({}).ok, false);
  const unmarked = testShopDecision({});
  if (!unmarked.ok) assert.match(unmarked.message, /CROK_ALLOW_TEST_SHOPS=1/);
  assert.equal(testShopDecision({ CROK_ALLOW_TEST_SHOPS: "1" }).ok, true);
  assert.equal(testShopDecision({ CROK_ALLOW_TEST_SHOPS: "true" }).ok, false);
});

test("prefix, password, and role access follow the desk", () => {
  assert.equal(prefixProblem("alpha"), null);
  assert.ok(prefixProblem("-alpha"));
  assert.ok(prefixProblem("alpha-"));
  assert.equal(testShopEmail("Alpha", "owner"), "alpha+owner@example.test");
  const email = "alpha+owner@example.test";
  const password = strongPassword(email);
  assert.equal(passwordProblem(password, email), null);
  assert.equal(password.includes("alpha"), false);
  const accessSrc = readFileSync(new URL("./access.ts", import.meta.url), "utf8");
  for (const slug of ["admin", "chief_estimator", "viewer"] as const) {
    const expected = roleBlock(accessSrc, slug === "viewer" ? "viewer" : slug);
    const role = slug === "viewer" ? "employee" : slug;
    const got = accessForRole(role, moduleIds);
    for (const id of moduleIds) assert.equal(got[id], expected[id] ?? "none", `${role} ${id}`);
  }
  const pmSrc = readFileSync(new URL("./access.ts", import.meta.url), "utf8");
  const pmStart = pmSrc.indexOf("export const PROJECT_MANAGER_DEFAULTS");
  const pmBlock = pmSrc.slice(pmStart, pmSrc.indexOf("\n};", pmStart));
  const pmExpected = roleBlock(pmSrc, "viewer");
  for (const match of pmBlock.matchAll(/(\w+): "(\w+)"/g)) pmExpected[match[1]!] = match[2]!;
  const pm = accessForRole("project_manager", moduleIds);
  for (const id of moduleIds) assert.equal(pm[id], pmExpected[id] ?? "none", id);
  for (const id of moduleIds) assert.equal(accessForRole("owner", moduleIds)[id], "admin");
  assert.equal(DEFAULT_ROLE_RANK.chief_estimator, 40);
});

test("the credential hash is the one sign-in checks", async () => {
  const password = strongPassword("alpha+owner@example.test");
  const hash = await hashCredentialPassword(password);
  assert.equal(await verifyPassword({ hash, password }), true);
  assert.equal(await verifyPassword({ hash, password: `${password}x` }), false);
  assert.equal(hash.includes(password), false);
});

async function migrated() {
  const db = new PGlite();
  const dir = join(import.meta.dirname, "..", "..", "migrations");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) await db.exec(await readFile(join(dir, name), "utf8"));
  const q: Q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await db.query(text, params)).rows as T[];
  return { db, q };
}

test("create tags a shop and remove deletes only those rows", async () => {
  const { db, q } = await migrated();
  const dir = mkdtempSync(join(tmpdir(), "crok-test-shop-"));
  const env = { CROK_ENVIRONMENT: "staging" };
  const actor = "tester@host";
  try {
    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ('real-user', 'Sample Neighbor', 'neighbor@example.test', true, now(), now())`,
    );
    await q(
      `insert into employees (shop_id, user_id, name, email, role, active) values ('real-shop', 'real-user', 'Sample Neighbor', 'neighbor@example.test', 'owner', true)`,
    );
    await q(
      `insert into projects (user_id, year, seq, number, name, client, status, is_test)
       values ('real-shop', 2026, 1, '000009-2026', 'Neighbor estimate', 'Sample Neighbor', 'estimate', true)`,
    );
    await q(
      `insert into field_jobs (user_id, shop_id, number, name, client, year, is_test) values ('real-user', 'real-shop', '000009-2026', 'Neighbor job', 'Sample Neighbor', 2026, false)`,
    );

    await assert.rejects(
      createTestShop(q, { env: { CROK_ENVIRONMENT: "production", CROK_ALLOW_TEST_SHOPS: "1" }, name: "Test Shop A", prefix: "alpha", actor, passwordDir: dir }),
      (err: unknown) => err instanceof Error && /production/.test(err.message),
    );
    assert.equal((await q(`select shop_id from test_shops`)).length, 0);
    const refused = await q<{ detail: string }>(
      `select detail from auth_event_log where event = 'test_shop_create' and detail like 'refused_production%'`,
    );
    assert.equal(refused.length, 1);
    assert.equal(JSON.stringify(refused).includes("password"), false);

    await assert.rejects(
      createTestShop(q, { env: {}, name: "Test Shop A", prefix: "alpha", actor, passwordDir: dir }),
      (err: unknown) => err instanceof Error && /CROK_ALLOW_TEST_SHOPS=1/.test(err.message),
    );

    await q("begin");
    const created = await createTestShop(q, { env, name: "Test Shop A", prefix: "Alpha", actor, passwordDir: dir });
    await q("commit");

    const file = readFileSync(created.passwordFile, "utf8");
    const mode = statSync(created.passwordFile).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal((statSync(dir).mode & 0o777) & 0o077, 0);
    const ownerLine = file.split("\n").find((line) => line.startsWith("owner\t"));
    assert.ok(ownerLine);
    const password = ownerLine!.split("\t")[3]!;
    assert.ok(password.length >= 12);
    assert.equal(JSON.stringify(created).includes(password), false);
    const stored = await q<{ password: string }>(`select password from account where "userId" = $1`, [created.shopId]);
    assert.equal(await verifyPassword({ hash: stored[0]!.password, password }), true);
    assert.equal(stored[0]!.password.includes(password), false);

    assert.deepEqual(
      created.seats.map((seat) => seat.email),
      ["alpha+owner@example.test", "alpha+chief@example.test", "alpha+pm@example.test", "alpha+employee@example.test"],
    );
    assert.equal(created.seats.find((seat) => seat.role === "chief_estimator")?.rank, 40);
    assert.equal(created.seats.find((seat) => seat.role === "owner")?.role, "owner");
    const roles = await q<{ slug: string; rank: number | null }>(
      `select slug, rank from shop_roles where shop_id = $1 order by slug`,
      [created.shopId],
    );
    assert.deepEqual(roles.map((row) => row.slug), ["admin", "chief_estimator", "employee", "owner", "project_manager"]);
    assert.equal(roles.find((row) => row.slug === "chief_estimator")?.rank, 40);
    const estimate = await q<{ name: string; client: string; is_test: boolean; created_by: string }>(
      `select name, client, is_test, created_by from projects where user_id = $1`,
      [created.shopId],
    );
    assert.deepEqual(estimate, [{ name: "Sample estimate", client: "Sample Client", is_test: true, created_by: TEST_SHOP_TAG }]);
    const job = await q<{ name: string; is_test: boolean }>(
      `select name, is_test from field_jobs where shop_id = $1`,
      [created.shopId],
    );
    assert.deepEqual(job, [{ name: "Sample job", is_test: true }]);
    const tagged = await q<{ n: number }>(`select count(*)::int as n from employees where shop_id = $1 and is_test = true`, [
      created.shopId,
    ]);
    assert.equal(tagged[0]!.n, 4);
    assert.equal((await q(`select email from shop_owner`)).length, 0);
    const createdAudit = await q<{ detail: string }>(
      `select detail from auth_event_log where event = 'test_shop_create' and detail like 'created%'`,
    );
    assert.match(createdAudit[0]!.detail, /created Test Shop A/);
    assert.equal(createdAudit[0]!.detail.includes(password), false);

    await q("begin");
    const kept = await createTestShop(q, { env, name: "Test Shop B", prefix: "beta", actor, passwordDir: dir });
    await q("commit");

    await assert.rejects(
      removeTestShop(q, { env, name: "Test Shop A", confirm: "Test Shop A ", actor }),
      (err: unknown) => err instanceof Error && /Confirmation didn't match/.test(err.message),
    );
    assert.equal((await q(`select id from employees where shop_id = $1`, [created.shopId])).length, 4);

    await q("begin");
    const removed = await removeTestShop(q, { env, name: "Test Shop A", confirm: "Test Shop A", actor });
    await q("commit");
    assert.equal(await unlinkTestShopPasswordFile(removed.passwordFile, dir), true);
    assert.equal((await q(`select id from "user" where id = $1`, [created.shopId])).length, 0);
    assert.equal((await q(`select id from employees where shop_id = $1`, [created.shopId])).length, 0);
    assert.equal((await q(`select id from projects where user_id = $1`, [created.shopId])).length, 0);
    assert.equal((await q(`select id from field_jobs where shop_id = $1`, [created.shopId])).length, 0);
    assert.equal((await q(`select id from shop_roles where shop_id = $1`, [created.shopId])).length, 0);
    assert.equal((await q(`select shop_id from test_shops where shop_id = $1`, [created.shopId])).length, 0);
    assert.equal((await q(`select id from "user" where id = 'real-user'`)).length, 1);
    assert.equal((await q(`select id from projects where user_id = 'real-shop' and is_test = true`)).length, 1);
    assert.equal((await q(`select id from field_jobs where shop_id = 'real-shop'`)).length, 1);
    assert.equal((await q(`select shop_id from test_shops where shop_id = $1`, [kept.shopId])).length, 1);
    assert.equal(statSync(kept.passwordFile).isFile(), true);
    const removedAudit = await q<{ detail: string }>(`select detail from auth_event_log where event = 'test_shop_remove' and detail like 'removed%'`);
    assert.match(removedAudit[0]!.detail, /removed Test Shop A/);
    assert.equal(removedAudit[0]!.detail.includes(password), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await db.close();
  }
});
