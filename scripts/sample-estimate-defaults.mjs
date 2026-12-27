/**
 * Apply migration 0097 from seed-sample and the demo seed.
 * The SQL file is the only copy of the rules. This splits it into single
 * statements so a query function that cannot run a whole script still can.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SAMPLE_ESTIMATE_DEFAULTS_FILE = "0097_sample_estimate_defaults.sql";

const sqlPath = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations", SAMPLE_ESTIMATE_DEFAULTS_FILE);

export function readSampleEstimateDefaultsSql() {
  return readFileSync(sqlPath, "utf8");
}

/**
 * Split a script on semicolons that are not inside comments, quotes, or
 * dollar-quoted bodies.
 * @param {string} sql
 * @returns {string[]}
 */
export function splitSql(sql) {
  const statements = [];
  let buf = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      const line = end === -1 ? sql.slice(i) : sql.slice(i, end + 1);
      buf += line;
      i += line.length;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      const block = end === -1 ? sql.slice(i) : sql.slice(i, end + 2);
      buf += block;
      i += block.length;
      continue;
    }
    if (c === "'") {
      buf += c;
      i += 1;
      while (i < n) {
        buf += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            buf += sql[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === "$") {
      const m = /^\$([A-Za-z0-9_]*)\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        const chunk = end === -1 ? sql.slice(i) : sql.slice(i, end + tag.length);
        buf += chunk;
        i += chunk.length;
        continue;
      }
    }
    if (c === ";") {
      const statement = buf.trim();
      if (statement) statements.push(statement);
      buf = "";
      i += 1;
      continue;
    }
    buf += c;
    i += 1;
  }
  const tail = buf.trim();
  if (tail) statements.push(tail);
  return statements;
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<unknown>} q
 */
export async function applySampleEstimateDefaults(q) {
  for (const statement of splitSql(readSampleEstimateDefaultsSql())) {
    await q(statement);
  }
}
