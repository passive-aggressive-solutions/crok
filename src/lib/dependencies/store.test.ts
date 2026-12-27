import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { readOffline, writeModuleOffline, type StoreQuery } from "./store.ts";

describe("module offline store", () => {
  let close: (() => Promise<void>) | null = null;

  after(async () => {
    await close?.();
  });

  it("applies the migration twice and audits a maintenance change", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    close = () => db.close();
    const sql = readFileSync(join(import.meta.dirname, "../../../migrations/0208_module_dependencies.sql"), "utf8");
    await db.exec(`begin; ${sql}; commit;`);
    await db.exec(`begin; ${sql}; commit;`);
    const q: StoreQuery = async (text, params) => (await db.query(text, params)).rows as never;
    assert.deepEqual(await readOffline(q, "shop-a"), []);
    assert.equal(
      await writeModuleOffline(q, { shopId: "shop-a", moduleId: "apps", offline: true, note: "", actorId: "owner-1" }),
      "changed",
    );
    assert.equal(
      await writeModuleOffline(q, { shopId: "shop-a", moduleId: "apps", offline: true, note: "", actorId: "owner-1" }),
      "same",
    );
    const rows = await readOffline(q, "shop-a");
    assert.deepEqual(rows, [{ moduleId: "apps", offline: true, note: "" }]);
    const other = await readOffline(q, "shop-b");
    assert.deepEqual(other, []);
    const audit = await q<{ module_id: string; offline: boolean; actor_id: string }>(
      `select module_id, offline, actor_id from module_offline_audit where shop_id = $1`,
      ["shop-a"],
    );
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.actor_id, "owner-1");
    assert.equal(audit[0]?.module_id, "apps");
    assert.equal(audit[0]?.offline, true);
  });
});
