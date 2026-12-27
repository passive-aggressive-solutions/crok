import { test } from "node:test";
import assert from "node:assert/strict";
import { applySteadyGrants, assertDash, linux, withBackupCluster } from "./backup-rls-harness.mjs";

test("backup preflight warns when the dump login still has writes", { skip: !linux, timeout: 120_000 }, async () => {
  await withBackupCluster(async ({ db, preflight }) => {
    await applySteadyGrants(db);

    await db.query("GRANT INSERT ON public.shop_note TO crok_backup");
    const writes = preflight();
    assert.equal(writes.status, 0, writes.stderr);
    assert.match(writes.stderr, /still has table writes/);
    assert.match(writes.stderr, /Run the revoke/);
    assert.match(writes.stderr, /shop_note/);
    assert.doesNotMatch(writes.stderr, /refusing to dump/);
    assert.doesNotMatch(writes.stdout + writes.stderr, /bakpw|restorepw/);
    await db.query("REVOKE INSERT ON public.shop_note FROM crok_backup");
    await db.query("GRANT UPDATE ON ALL SEQUENCES IN SCHEMA public TO crok_backup");
    const seqWrite = preflight();
    assert.equal(seqWrite.status, 0, seqWrite.stderr);
    assert.match(seqWrite.stderr, /still has sequence UPDATE/);
    assert.match(seqWrite.stderr, /Run the revoke/);
    await db.query("REVOKE UPDATE ON ALL SEQUENCES IN SCHEMA public FROM crok_backup");
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA public GRANT INSERT ON TABLES TO crok_backup");
    const defWrite = preflight();
    assert.equal(defWrite.status, 0, defWrite.stderr);
    assert.match(defWrite.stderr, /still has write default privileges/);
    assert.match(defWrite.stderr, /Run the revoke/);
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA public REVOKE INSERT ON TABLES FROM crok_backup");
    const quiet = preflight();
    assertDash(quiet, "dump login is select-only again");
    assert.doesNotMatch(quiet.stderr, /Run the revoke/);
  });
});
