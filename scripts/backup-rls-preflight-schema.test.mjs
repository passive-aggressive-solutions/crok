import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOwnedSchemaGrants, assertDash, linux, withBackupCluster } from "./backup-rls-harness.mjs";

test("backup preflight requires grants on every schema crok owns", { skip: !linux, timeout: 120_000 }, async () => {
  await withBackupCluster(async ({ db, preflight }) => {
    const missingUsage = preflight();
    assert.notEqual(missingUsage.status, 0, missingUsage.stderr);
    assert.match(missingUsage.stderr, /missing USAGE on schema graphile_worker/);
    assert.doesNotMatch(missingUsage.stdout + missingUsage.stderr, /bakpw/);

    await db.query("GRANT USAGE ON SCHEMA graphile_worker TO crok_backup");
    const missingTable = preflight();
    assert.notEqual(missingTable.status, 0, missingTable.stderr);
    assert.match(missingTable.stderr, /graphile_worker\.jobs/);
    assert.match(missingTable.stderr, /missing SELECT on tables/);

    await db.query("GRANT SELECT ON graphile_worker.jobs TO crok_backup");
    await db.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA graphile_worker TO crok_backup");
    const missingView = preflight();
    assert.notEqual(missingView.status, 0, missingView.stderr);
    assert.match(missingView.stderr, /missing SELECT on views: graphile_worker\.jobs_v/);

    await db.query("GRANT SELECT ON graphile_worker.jobs_v TO crok_backup");
    const missingDefault = preflight();
    assert.notEqual(missingDefault.status, 0, missingDefault.stderr);
    assert.match(missingDefault.stderr, /graphile_worker r SELECT/);
    assert.match(missingDefault.stderr, /A default that names only public does not cover graphile_worker/);
    assert.doesNotMatch(missingDefault.stdout + missingDefault.stderr, /bakpw/);

    await applyOwnedSchemaGrants(db);
    assertDash(preflight(), "preflight after grants on every schema crok owns");
  });
});

test("step 1 grants skip extension objects crok does not own", { skip: !linux, timeout: 120_000 }, async () => {
  await withBackupCluster(async ({ db, preflight }) => {
    await db.query("CREATE EXTENSION pg_stat_statements");
    await db.query("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.pg_stat_statements TO crok_restore");
    await db.query("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.pg_stat_statements_info TO crok_restore");
    await db.query("SET ROLE crok");
    await db.query("CREATE EXTENSION btree_gist");
    await db.query("CREATE TABLE ext_owned (id int)");
    await db.query("RESET ROLE");
    await db.query("ALTER EXTENSION btree_gist ADD TABLE ext_owned");
    await db.query("CREATE TABLE ext_skip (id int)");
    await db.query("ALTER EXTENSION pg_stat_statements ADD TABLE ext_skip");
    await applyOwnedSchemaGrants(db);

    const grants = async (rel) => {
      const found = await db.query(
        `SELECT x.privilege_type
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN LATERAL aclexplode(c.relacl) AS x ON true
         JOIN pg_roles g ON g.oid = x.grantee
         WHERE n.nspname = 'public' AND c.relname = $1 AND g.rolname = 'crok_restore'
         ORDER BY 1`,
        [rel],
      );
      return found.rows.map((row) => row.privilege_type);
    };
    assert.deepEqual(await grants("pg_stat_statements"), []);
    assert.deepEqual(await grants("pg_stat_statements_info"), []);
    assert.deepEqual(await grants("ext_skip"), []);
    assert.ok((await grants("ext_owned")).includes("INSERT"));
    assert.ok((await grants("shop_note")).includes("INSERT"));
    await applyOwnedSchemaGrants(db);
    assert.deepEqual(await grants("pg_stat_statements"), []);
    assert.ok((await grants("ext_owned")).includes("DELETE"));

    const crokPassword = await db.query("SELECT crok_private.crok_role_password_set('crok') AS set");
    assert.equal(crokPassword.rows[0].set, true);
    assertDash(preflight(), "password-login crok passes after extension grants are skipped");
  });
});
