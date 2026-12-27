import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOwnedSchemaGrants, assertDash, linux, withBackupCluster } from "./backup-rls-harness.mjs";

test("backup preflight covers a schema created after the per-schema grants", { skip: !linux, timeout: 120_000 }, async () => {
  await withBackupCluster(async ({ db, preflight }) => {
    await applyOwnedSchemaGrants(db);

    await db.query("REVOKE SELECT ON public.ai_access FROM crok_backup");
    const missingPublic = preflight();
    assert.notEqual(missingPublic.status, 0, missingPublic.stderr);
    assert.match(missingPublic.stderr, /public\.ai_access/);
    await db.query("GRANT SELECT ON public.ai_access TO crok_backup");

    await db.query("CREATE SCHEMA extra AUTHORIZATION crok");
    const missingExtra = preflight();
    assert.notEqual(missingExtra.status, 0, missingExtra.stderr);
    assert.match(missingExtra.stderr, /missing USAGE on schema extra/);
    await db.query("GRANT USAGE ON SCHEMA extra TO crok_backup");
    const missingExtraDefault = preflight();
    assert.notEqual(missingExtraDefault.status, 0, missingExtraDefault.stderr);
    assert.match(missingExtraDefault.stderr, /extra r SELECT/);
    await db.query("GRANT USAGE ON SCHEMA extra TO crok_restore");
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT SELECT ON TABLES TO crok_backup");
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT USAGE, SELECT ON SEQUENCES TO crok_backup");
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO crok_restore");
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO crok_restore");
    assertDash(preflight(), "global default privileges cover a schema with no per-schema default");
  });
});
