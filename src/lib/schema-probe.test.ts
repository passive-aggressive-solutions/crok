import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cachedColumnExists,
  cachedColumnSet,
  cachedProbe,
  cachedTableExists,
  invalidateSchemaProbes,
  schemaProbeGeneration,
} from "./schema-probe.ts";

describe("schema probe cache", () => {
  it("reads the public catalog once per query function and drops it on invalidation", async () => {
    const before = schemaProbeGeneration();
    let scans = 0;
    const query = async <T>(_text: string, _params?: unknown[]) => {
      scans += 1;
      return [{ table_name: "line_items", column_name: "misc_base" }, { table_name: "line_items", column_name: "qty" }] as T[];
    };
    assert.equal(await cachedColumnExists(query, "line_items", "misc_base"), true);
    assert.equal(await cachedColumnExists(query, "line_items", "missing"), false);
    assert.equal(await cachedTableExists(query, "line_items"), true);
    assert.equal(await cachedTableExists(query, "parts"), false);
    const present = await cachedColumnSet(query, "line_items", ["misc_base", "qty", "missing"]);
    assert.deepEqual([...present].sort(), ["misc_base", "qty"]);
    assert.equal(scans, 1);

    let regclass = 0;
    const probe = async <T>(_text: string, _params?: unknown[]) => {
      regclass += 1;
      return [{ t: "public.projects" }] as T[];
    };
    assert.deepEqual(await cachedProbe(probe, "select to_regclass($1)::text as t", ["public.projects"]), [{ t: "public.projects" }]);
    assert.deepEqual(await cachedProbe(probe, "select to_regclass($1)::text as t", ["public.projects"]), [{ t: "public.projects" }]);
    assert.equal(regclass, 1);

    invalidateSchemaProbes();
    assert.equal(schemaProbeGeneration(), before + 1);
    assert.equal(await cachedTableExists(query, "line_items"), true);
    assert.equal(scans, 2);
    assert.equal((await cachedProbe(probe, "select to_regclass($1)::text as t", ["public.projects"])).length, 1);
    assert.equal(regclass, 2);
  });

  it("keeps a second database's catalog separate", async () => {
    const full = async <T>() => [{ table_name: "parts", column_name: "misc_applies" }] as T[];
    const empty = async <T>() => [] as T[];
    assert.equal(await cachedColumnExists(full, "parts", "misc_applies"), true);
    assert.equal(await cachedColumnExists(empty, "parts", "misc_applies"), false);
    assert.equal(await cachedTableExists(empty, "parts"), false);
  });
});
