/**
 * A request must not change the schema. CREATE INDEX IF NOT EXISTS still
 * takes ShareLock when the index is already there, and that wait fired on
 * the first page load. ALTER TABLE does the same for a column that is
 * already there. Schema changes belong in migrations/.
 *
 * The check is the statement, not only CREATE TABLE and ALTER TABLE. It
 * includes CREATE [UNIQUE] INDEX, DROP INDEX, and the other DDL forms
 * below. Test fixtures are not the request path. A file that is not on the
 * list fails.
 *
 * src/lib/db.ts is the one file left. It creates `_migrations` before any
 * migration file can run, the same statement scripts/migrate.mjs uses for
 * deploy. A migration cannot create the table that records migrations.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

const root = join(import.meta.dirname, "..");
const ddl = new RegExp(
  [
    "\\balter\\s+table\\b",
    "\\bcreate\\s+(?:or\\s+replace\\s+)?(?:temp(?:orary)?\\s+|unlogged\\s+)?table\\b",
    "\\bdrop\\s+table\\b",
    "\\bcreate\\s+(?:unique\\s+)?index\\b",
    "\\bdrop\\s+index\\b",
    "\\balter\\s+index\\b",
    "\\breindex\\s+(?:table|index|schema|database|system)\\b",
    "\\bcreate\\s+(?:or\\s+replace\\s+)?(?:schema|sequence|view|materialized\\s+view|type|domain|extension|function|procedure|trigger|policy|aggregate)\\b",
    "\\bdrop\\s+(?:schema|sequence|view|materialized\\s+view|type|domain|extension|function|procedure|trigger|policy|aggregate)\\b",
    "\\balter\\s+(?:schema|sequence|view|type|domain|extension|function|procedure|policy)\\b",
    "\\btruncate\\s+(?:table|only)\\b",
    "\\bcomment\\s+on\\s+(?:table|column|index|extension|function|schema|view|sequence|policy)\\b",
    "\\b(?:enable|disable|force)\\s+row\\s+level\\s+security\\b",
    "\\bno\\s+force\\s+row\\s+level\\s+security\\b",
  ].join("|"),
  "i",
);

const legacy = ["src/lib/db.ts"];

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

describe("request code does not change the schema", () => {
  it("matches index DDL and does not match English or CSS", () => {
    assert.match("create unique index if not exists foo on t (id)", ddl);
    assert.match("create index if not exists foo on t (id)", ddl);
    assert.match("drop index if exists foo", ddl);
    assert.match("alter index foo rename to bar", ddl);
    assert.match("alter table t add column a int", ddl);
    assert.match("create table t (id int)", ddl);
    assert.match("create or replace function f() returns void", ddl);
    assert.match("truncate table t", ddl);
    assert.match("enable row level security", ddl);
    assert.doesNotMatch("create rule failed (500)", ddl);
    assert.doesNotMatch('className="mt-1 truncate text-sm"', ddl);
    assert.doesNotMatch("export async function reindex(sql)", ddl);
    assert.doesNotMatch("createServerFn({ method: \"GET\" })", ddl);
  });

  it("fails for any src file outside the migration-table exception", () => {
    const hits = [];
    for (const path of filesIn(join(root, "src"))) {
      if (/\.test\.(ts|tsx|js|mjs)$/.test(path)) continue;
      const rel = relative(root, path);
      const text = stripComments(readFileSync(path, "utf8"));
      if (ddl.test(text)) hits.push(rel);
    }
    hits.sort();
    const unexpected = hits.filter((file) => !legacy.includes(file));
    assert.deepEqual(unexpected, []);
    const stale = legacy.filter((file) => !hits.includes(file));
    assert.deepEqual(stale, []);
    for (const file of ["src/lib/field-jobs.ts", "src/lib/user-prefs.ts", "src/lib/nav-pins.ts"]) {
      assert.equal(hits.includes(file), false, file);
    }
  });
});
