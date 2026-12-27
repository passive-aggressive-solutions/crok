import { test } from "node:test";
import assert from "node:assert/strict";
import { applySteadyGrants, assertDash, installPasswordFunction, linux, withBackupCluster } from "./backup-rls-harness.mjs";

test("backup preflight rejects an armed or over-granted restore role", { skip: !linux, timeout: 120_000 }, async () => {
  await withBackupCluster(async ({ db, preflight, restoreVerifier }) => {
    await applySteadyGrants(db);

    await db.query("ALTER ROLE crok_restore LOGIN");
    const canLogin = preflight();
    assert.notEqual(canLogin.status, 0, canLogin.stderr);
    assert.match(canLogin.stderr, /can log in while unarmed/);
    await db.query("ALTER ROLE crok_restore NOLOGIN");
    await db.query(`ALTER ROLE crok_restore PASSWORD '${restoreVerifier}'`);
    const hasPassword = preflight();
    assert.notEqual(hasPassword.status, 0, hasPassword.stderr);
    assert.match(hasPassword.stderr, /has a password while unarmed/);
    assert.doesNotMatch(hasPassword.stdout + hasPassword.stderr, /restorepw|bakpw/);
    await db.query("ALTER ROLE crok_restore PASSWORD NULL");
    await db.query("GRANT pg_read_all_data TO crok_restore");
    const readAll = preflight();
    assert.notEqual(readAll.status, 0, readAll.stderr);
    assert.match(readAll.stderr, /pg_read_all_data/);
    await db.query("REVOKE pg_read_all_data FROM crok_restore");
    await db.query("GRANT pg_write_all_data TO crok_restore");
    const writeAll = preflight();
    assert.notEqual(writeAll.status, 0, writeAll.stderr);
    assert.match(writeAll.stderr, /pg_write_all_data/);
    await db.query("REVOKE pg_write_all_data FROM crok_restore");
    await db.query("ALTER ROLE crok_restore INHERIT");
    const inherit = preflight();
    assert.notEqual(inherit.status, 0, inherit.stderr);
    assert.match(inherit.stderr, /NOINHERIT/);
    await db.query("ALTER ROLE crok_restore NOINHERIT");
    await db.query("DROP FUNCTION crok_private.crok_role_password_set(text)");
    await db.query("DROP SCHEMA crok_private");
    const noFn = preflight();
    assert.equal(noFn.status, 0, noFn.stderr);
    assert.match(noFn.stderr, /crok_private is missing/);
    assert.match(noFn.stderr, /step 3/);
    assert.doesNotMatch(noFn.stderr, /refusing to dump/);
    await installPasswordFunction(db);
    const crokPassword = await db.query("SELECT crok_private.crok_role_password_set('crok') AS set");
    assert.equal(crokPassword.rows[0].set, true);
    assertDash(preflight(), "password-login crok passes");
  });
});
