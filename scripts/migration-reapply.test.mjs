/**
 * A remote restore drops a relation only when crok itself owns it and the
 * unfiltered pg_restore -l list does not name it. It does not cascade. If
 * something outside that drop depends on the relation, the restore stops
 * and the database is unchanged. Types, functions, and other non-relation
 * objects can remain, and so can a relation crok does not own. The restored
 * _migrations row does not list that newer file, and the next crok migrate
 * runs it again. The second run must not fail because the object already
 * exists.
 *
 * A temporary table dies with the session. A permanent CREATE of a table,
 * index, schema, or sequence needs IF NOT EXISTS, or it has to sit in a DO
 * block that checks to_regclass(...) IS NULL first (0123). ADD COLUMN needs
 * IF NOT EXISTS.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const migrationsDir = join(import.meta.dirname, "..", "migrations");

function sqlFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sqlFiles(path));
    else if (name.endsWith(".sql")) out.push(path);
  }
  return out;
}

function stripComments(sql) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    if (sql[i] === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i);
      i = nl < 0 ? sql.length : nl;
      continue;
    }
    if (sql[i] === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      continue;
    }
    if (sql[i] === "'") {
      out += sql[i++];
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += sql[++i];
          i++;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    const dollar = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(i));
    if (dollar) {
      const tag = dollar[0];
      const end = sql.indexOf(tag, i + tag.length);
      const stop = end < 0 ? sql.length : end + tag.length;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }
    out += sql[i++];
  }
  return out;
}

function doBlocks(sql) {
  const blocks = [];
  const re = /\bdo\s+(\$[A-Za-z0-9_]*\$)/gi;
  let match;
  while ((match = re.exec(sql))) {
    const tag = match[1];
    const start = match.index + match[0].length;
    const end = sql.indexOf(tag, start);
    if (end < 0) continue;
    blocks.push({ start, end });
    re.lastIndex = end + tag.length;
  }
  return blocks;
}

function guardedByRegclass(sql, blocks, at) {
  const block = blocks.find((item) => at >= item.start && at < item.end);
  if (!block) return false;
  const before = sql.slice(block.start, at);
  return /to_regclass\s*\([^)]*\)\s+is\s+null/i.test(before);
}

function creates(sql) {
  const found = [];
  const re = /\bcreate\s+(?:(?:temp|temporary)\s+)?(?:unique\s+)?(?:table|index|schema|sequence)\b[^;]*/gi;
  let match;
  while ((match = re.exec(sql))) found.push({ at: match.index, text: match[0].replace(/\s+/g, " ").trim() });
  return found;
}

function isReapplySafe(statement) {
  if (/^create\s+(?:temp|temporary)\s+table\b/i.test(statement)) return true;
  return /^create\s+(?:unique\s+)?(?:table|index|schema|sequence)\s+if\s+not\s+exists\b/i.test(statement);
}

test("migrations can be applied again after a rollback leaves their objects in place", () => {
  const problems = [];
  for (const path of sqlFiles(migrationsDir)) {
    const sql = stripComments(readFileSync(path, "utf8"));
    const blocks = doBlocks(sql);
    const file = relative(join(migrationsDir, ".."), path);
    for (const statement of creates(sql)) {
      if (isReapplySafe(statement.text)) continue;
      if (guardedByRegclass(sql, blocks, statement.at)) continue;
      problems.push(`${file}: ${statement.text.slice(0, 140)}`);
    }
    const add = /\badd\s+column\b(?!\s+if\s+not\s+exists)/gi;
    let column;
    while ((column = add.exec(sql))) {
      const snippet = sql.slice(column.index, column.index + 80).replace(/\s+/g, " ");
      problems.push(`${file}: ${snippet}`);
    }
  }
  assert.deepEqual(problems, []);
});
