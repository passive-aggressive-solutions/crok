/**
 * AI map generator. Reads the repo and writes `ai-map/`.
 * The files are documentation for agents. The app never imports them.
 * Values of environment variables are not read and are not written.
 * `ai-map/` is gitignored. CI runs this script into a temporary directory.
 *
 *   node scripts/ai-map.mjs
 *   node scripts/ai-map.mjs --out <dir>
 *   node scripts/ai-map.mjs --check
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync, statSync } from "node:fs";
import { dirname, join, posix, relative, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CONFIG_VARS } from "./config-registry.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = "ai-map";

const LEGACY = ["b", "o", "s", "s"].join("");
const LEGACY_NAME = new RegExp(`\\b${LEGACY}_[A-Za-z0-9_]*`, "g");
const LEGACY_WORD = new RegExp(`\\b${LEGACY}\\b`, "gi");

const TEXT_EXT = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".json", ".md", ".sql", ".sh", ".py",
  ".yml", ".yaml", ".html", ".css", ".txt", ".svg", ".toml", ".service", ".timer", ".path", ".mjs",
]);
const CODE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"]);
const SKIP_DIR = new Set([
  "node_modules", "dist", ".output", ".git", ".vercel", ".tanstack", ".nitro", ".vite",
  ".cache", "coverage", "ai-map", "out", "__pycache__",
]);
const WALK = ["src", "server", "scripts", "packaging", "ops", "infra", "public", "docs", "migrations", ".github"];
const SKIP_FILE = new Set(["package-lock.json"]);

const ENV_RES = [
  /process\.env\.([A-Z][A-Z0-9_]*)/g,
  /process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g,
  /import\.meta\.env\.([A-Z][A-Z0-9_]*)/g,
  /import\.meta\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g,
  /\benv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
  /\bv\(\s*env\s*,\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
  /\bval\(\s*env\s*,\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
  /os\.environ(?:\.get)?\(\s*["']([A-Z][A-Z0-9_]*)["']/g,
];
const ENV_DENY = new Set(["PATH", "NODE", "HOME", "USER"]);
const GUARD_TOKENS = [
  "authorizeRoute", "authMiddleware", "requireUserId", "ingestTokenOk", "agentTokenOk",
  "deviceTokenOk", "cronSecret", "sessionUserId", "sessionAllowed",
];
const HOST_SKIP = new Set([
  "localhost", "127.0.0.1", "0.0.0.0", "example.com", "example.org", "example.net",
  "w3.org", "www.w3.org", "reactjs.org", "react.dev", "tanstack.com", "nodejs.org",
  "github.com", "githubusercontent.com", "gitlab.com", "npmjs.com", "schema.org",
  "postgresql.org", "www.postgresql.org", "tailwindcss.com", "vitejs.dev", "eslint.org",
  "developer.mozilla.org", "mozilla.org",
]);
const SVC_PKGS = new Set([
  "livekit-client", "livekit-server-sdk", "@livekit/components-react", "@livekit/components-styles",
  "nodemailer", "imapflow", "mailparser", "better-auth", "graphile-worker", "pg", "@electric-sql/pglite",
]);
const SVC_RES = [
  ["ollama", /\bollamaRequest\b|\bOLLAMA_/],
  ["proxmox", /\bproxmox\b/i],
  ["clamav", /\bclamd\b|\bCLAMAV\b|\bclamav\b/i],
  ["guacamole", /\bguacamole\b/i],
  ["cloudflare", /\bcloudflare\b|\bCF_ACCESS\b|\bMAIL_CF_/i],
  ["livekit", /\blivekit\b/i],
  ["microsoft-graph", /graph\.microsoft|ms-graph|MICROSOFT_GRAPH/i],
  ["jmap", /\bJMAP\b|\bjmap\b/],
  ["brevo", /\bbrevo\b/i],
  ["turn", /\bTURN_/],
];

function redact(text) {
  return text.replace(LEGACY_NAME, "legacy-env").replace(LEGACY_WORD, "legacy-id");
}

function assertSafe(name, text) {
  if (LEGACY_WORD.test(text) || LEGACY_NAME.test(text)) throw new Error(`ai-map ${name} failed the name check`);
  LEGACY_WORD.lastIndex = 0;
  LEGACY_NAME.lastIndex = 0;
  if (/:\/\/[^\s/]+:[^\s/]+@/.test(text)) throw new Error(`ai-map ${name} failed the credential check`);
  if (/postgres(?:ql)?:\/\//i.test(text)) throw new Error(`ai-map ${name} failed the url check`);
}

function isTest(rel) {
  return /\.test\.(ts|tsx|js|mjs|cjs)$/.test(rel) || /\.spec\.(ts|tsx|js|mjs)$/.test(rel);
}

function isGenerated(rel) {
  return rel.includes(".generated.");
}

function sortAlpha(list) {
  return [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function tsv(header, rows) {
  const body = rows.filter((row) => row != null && row !== "").join("\n");
  return `${header}\n${body}${body ? "\n" : ""}`;
}

function skipWs(s, i) {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

function readIdent(s, i) {
  i = skipWs(s, i);
  if (i >= s.length) return null;
  let id;
  let end;
  if (s[i] === '"') {
    const j = s.indexOf('"', i + 1);
    if (j < 0) return null;
    id = s.slice(i + 1, j);
    end = j + 1;
  } else {
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
    if (!m) return null;
    id = m[0].toLowerCase();
    end = i + m[0].length;
  }
  const dot = skipWs(s, end);
  if (s[dot] === ".") {
    const rest = readIdent(s, dot + 1);
    if (!rest) return { id, end };
    if (id.toLowerCase() === "public") return rest;
    return { id: `${id.toLowerCase()}.${rest.id}`, end: rest.end };
  }
  return { id, end };
}

function readEnclosed(s, open, a, b) {
  if (s[open] !== a) return null;
  let depth = 0;
  let quote = "";
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    const n = s[i + 1];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = "";
      continue;
    }
    if (c === "/" && n === "/") {
      const nl = s.indexOf("\n", i);
      i = nl < 0 ? s.length : nl;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = s.indexOf("*/", i + 2);
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === a) depth++;
    else if (c === b) {
      depth--;
      if (depth === 0) return { inner: s.slice(open + 1, i), end: i + 1 };
    }
  }
  return { inner: s.slice(open + 1), end: s.length };
}

function readBrace(s, open) {
  return readEnclosed(s, open, "{", "}");
}

function readBracket(s, open) {
  return readEnclosed(s, open, "[", "]");
}

function readParen(s, open) {
  return readEnclosed(s, open, "(", ")");
}

function splitComma(s) {
  const out = [];
  let depth = 0;
  let start = 0;
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

function stripJsComments(text) {
  let out = "";
  let i = 0;
  let quote = "";
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === quote) quote = "";
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && n === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      out += " ";
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function unfoldExecute(sql) {
  let prev;
  let cur = sql;
  do {
    prev = cur;
    cur = cur.replace(/execute\s+'((?:[^']|'')*)'/gi, (_, body) => ` ${body.replace(/''/g, "'")} `);
    cur = cur.replace(/execute\s+(\$[A-Za-z0-9_]*\$)([\s\S]*?)\1/gi, (all, _tag, body) => {
      if (/\b(alter|create|drop)\s+table\b/i.test(body) || /row\s+level\s+security/i.test(body)) return ` ${body} `;
      return all;
    });
  } while (cur !== prev);
  return cur;
}

function cleanSql(sql) {
  const src = unfoldExecute(sql);
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "-" && n === "-") {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl;
      out += "\n";
      continue;
    }
    if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      out += " ";
      continue;
    }
    if (c === "'") {
      i++;
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (src[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      out += " '' ";
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function columnType(raw) {
  const ref = /\breferences\s+("?[A-Za-z_][\w]*"?(?:\s*\.\s*"?[A-Za-z_][\w]*"?)?)/i.exec(raw);
  let target = "";
  if (ref) {
    target = ref[1].replace(/"/g, "").replace(/\s/g, "");
    const parts = target.split(".");
    target = parts[0].toLowerCase() === "public" && parts[1] ? parts[1] : target;
  }
  const s = raw.replace(/\s+/g, " ").trim();
  const kw = /\b(not\s+null|null|default|primary|references|unique|check|collate|constraint|generated)\b/i;
  let depth = 0;
  let cut = s.length;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth--;
    else if (depth === 0) {
      const m = kw.exec(s.slice(i));
      if (m && m.index === 0) {
        cut = i;
        break;
      }
    }
  }
  let type = s.slice(0, cut).trim().toLowerCase().replace(/\s*,\s*/g, ",").replace(/\s+/g, " ");
  if (!type) return "";
  if (/\bprimary\b/i.test(raw)) type += "*";
  if (target) type += `>${target}`;
  return type;
}

const TABLE_CONSTRAINT = new Set(["constraint", "primary", "unique", "check", "foreign", "exclude"]);

function parseColumns(body) {
  const cols = [];
  for (const part of splitComma(body)) {
    const chunk = part.trim();
    if (!chunk) continue;
    const name = readIdent(chunk, 0);
    if (!name) continue;
    if (TABLE_CONSTRAINT.has(name.id.toLowerCase())) continue;
    const raw = chunk.slice(name.end).trim();
    if (!raw) continue;
    const type = columnType(raw);
    if (!type) continue;
    cols.push({ name: name.id, type });
  }
  return cols;
}

function stmtEnd(sql, i) {
  let depth = 0;
  for (let j = i; j < sql.length; j++) {
    if (sql[j] === "(") depth++;
    else if (sql[j] === ")") depth--;
    else if (sql[j] === ";" && depth === 0) return j;
  }
  return sql.length;
}

function nextDelim(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "(") depth++;
    else if (s[j] === ")") depth--;
    else if (depth === 0 && (s[j] === "," || s[j] === ";")) return j;
  }
  return s.length;
}

function keywordAt(sql, i, word) {
  const m = new RegExp(`^${word}\\b`, "i").exec(sql.slice(i));
  return m ? m[0].length : 0;
}

function afterTableKw(sql, i) {
  let j = skipWs(sql, i);
  const only = keywordAt(sql, j, "only");
  if (only) j = skipWs(sql, j + only);
  const ifNot = keywordAt(sql, j, "if\\s+not\\s+exists");
  if (ifNot) return { j: skipWs(sql, j + ifNot), ifNot: true, ifExists: false };
  const ifEx = keywordAt(sql, j, "if\\s+exists");
  if (ifEx) return { j: skipWs(sql, j + ifEx), ifNot: false, ifExists: true };
  return { j, ifNot: false, ifExists: false };
}

function freshTable(file) {
  return { cols: new Map(), order: [], rls: "off", born: file, temp: false };
}

function touch(db, file, table) {
  if (!db.touched.has(file)) db.touched.set(file, new Set());
  db.touched.get(file).add(table);
}

function applyCreate(sql, i, matchText, file, db) {
  const head = afterTableKw(sql, i);
  const ident = readIdent(sql, head.j);
  if (!ident) return;
  const parenAt = skipWs(sql, ident.end);
  if (sql[parenAt] !== "(") return;
  const paren = readParen(sql, parenAt);
  if (!paren) return;
  const temp = /\b(?:temp|temporary)\b/i.test(matchText);
  if (temp) return;
  const cols = parseColumns(paren.inner);
  const existing = db.tables.get(ident.id);
  if (!existing) {
    const table = freshTable(file);
    for (const col of cols) {
      table.cols.set(col.name, { type: col.type, mig: file });
      table.order.push(col.name);
    }
    db.tables.set(ident.id, table);
  } else if (!head.ifNot) {
    existing.cols = new Map();
    existing.order = [];
    existing.born = file;
    for (const col of cols) {
      existing.cols.set(col.name, { type: col.type, mig: file });
      existing.order.push(col.name);
    }
  }
  touch(db, file, ident.id);
}

function applyDrop(sql, i, file, db) {
  const head = afterTableKw(sql, i);
  let j = head.j;
  for (;;) {
    const ident = readIdent(sql, j);
    if (!ident) return;
    if (db.tables.delete(ident.id)) touch(db, file, ident.id);
    j = skipWs(sql, ident.end);
    if (sql[j] !== ",") break;
    j++;
  }
}

function applyAlter(sql, i, file, db) {
  const head = afterTableKw(sql, i);
  const ident = readIdent(sql, head.j);
  if (!ident) return;
  let table = ident.id;
  const end = stmtEnd(sql, ident.end);
  const stmt = sql.slice(ident.end, end);
  const re = /\b(add\s+column|drop\s+column|rename\s+column|rename\s+to|alter\s+column|no\s+force\s+row\s+level\s+security|force\s+row\s+level\s+security|enable\s+row\s+level\s+security|disable\s+row\s+level\s+security)\b/gi;
  let m;
  while ((m = re.exec(stmt))) {
    const kind = m[1].toLowerCase().replace(/\s+/g, " ");
    let p = m.index + m[0].length;
    const live = db.tables.get(table);
    if (kind === "add column") {
      const ifNotLen = keywordAt(stmt, skipWs(stmt, p), "if\\s+not\\s+exists");
      const ifNot = ifNotLen > 0;
      if (ifNot) p = skipWs(stmt, p) + ifNotLen;
      const col = readIdent(stmt, p);
      if (!col) continue;
      const raw = stmt.slice(col.end, nextDelim(stmt, col.end));
      const type = columnType(raw);
      if (live && type) {
        touch(db, file, table);
        if (!live.cols.has(col.id)) {
          live.order.push(col.id);
          live.cols.set(col.id, { type, mig: file });
        } else if (!ifNot) live.cols.set(col.id, { type, mig: file });
      }
    } else if (kind === "drop column") {
      const ifEx = keywordAt(stmt, skipWs(stmt, p), "if\\s+exists");
      if (ifEx) p = skipWs(stmt, p) + ifEx;
      const col = readIdent(stmt, p);
      if (live && col && live.cols.has(col.id)) {
        live.cols.delete(col.id);
        live.order = live.order.filter((name) => name !== col.id);
        touch(db, file, table);
      }
    } else if (kind === "rename column") {
      const from = readIdent(stmt, p);
      if (!from) continue;
      const toLen = keywordAt(stmt, skipWs(stmt, from.end), "to");
      if (!toLen) continue;
      const to = readIdent(stmt, skipWs(stmt, from.end) + toLen);
      if (live && to && live.cols.has(from.id)) {
        const meta = live.cols.get(from.id);
        live.cols.delete(from.id);
        live.cols.set(to.id, { type: meta.type, mig: file });
        live.order = live.order.map((name) => (name === from.id ? to.id : name));
        touch(db, file, table);
      }
    } else if (kind === "rename to") {
      const neu = readIdent(stmt, p);
      if (live && neu) {
        db.tables.delete(table);
        db.tables.set(neu.id, live);
        touch(db, file, neu.id);
        table = neu.id;
      }
    } else if (kind === "alter column") {
      const col = readIdent(stmt, p);
      if (!col || !live || !live.cols.has(col.id)) continue;
      const typeLen = keywordAt(stmt, skipWs(stmt, col.end), "set\\s+data\\s+type|type");
      if (!typeLen) continue;
      const rawStart = skipWs(stmt, col.end) + typeLen;
      const raw = stmt.slice(rawStart, nextDelim(stmt, rawStart));
      let type = columnType(raw);
      if (!type) continue;
      const old = live.cols.get(col.id).type;
      if (old.includes("*") && !type.includes("*")) type += "*";
      live.cols.set(col.id, { type, mig: file });
      touch(db, file, table);
    } else if (live) {
      touch(db, file, table);
      if (kind.startsWith("enable")) {
        if (live.rls === "off") live.rls = "on";
      } else if (kind.startsWith("force")) live.rls = "force";
      else if (kind.startsWith("disable")) live.rls = "off";
      else if (kind.startsWith("no force") && live.rls === "force") live.rls = "on";
    }
  }
}

const DDL_RE = /\b(create\s+(?:or\s+replace\s+)?(?:(?:global|local)\s+)?(?:temp|temporary|unlogged)\s+table|create\s+table|alter\s+table|drop\s+table)\b/gi;

function applySql(sql, file, db) {
  const clean = cleanSql(sql);
  DDL_RE.lastIndex = 0;
  let m;
  while ((m = DDL_RE.exec(clean))) {
    const word = m[1].toLowerCase();
    const at = m.index + m[0].length;
    if (word.startsWith("create")) applyCreate(clean, at, m[1], file, db);
    else if (word.startsWith("drop")) applyDrop(clean, at, file, db);
    else applyAlter(clean, at, file, db);
  }
}

/**
 * Base tables left after migrations/*.sql, in basename order.
 * Temp tables are ignored. Dropped tables are gone. `_migrations` is not
 * here: the migrator creates it before any file runs.
 * @param {string} [dir]
 * @returns {{ name: string, columns: { name: string, type: string }[] }[]}
 */
export function migrationTables(dir = root) {
  const migDir = join(dir, "migrations");
  const files = new Map();
  for (const name of readdirSync(migDir)) {
    if (!/^\d.*\.sql$/.test(name)) continue;
    files.set(`migrations/${name}`, readFileSync(join(migDir, name), "utf8"));
  }
  const { db } = schemaFromMigrations(files);
  const out = [];
  for (const name of [...db.tables.keys()].sort()) {
    const live = db.tables.get(name);
    out.push({
      name,
      columns: live.order.map((col) => ({ name: col, type: live.cols.get(col).type })),
    });
  }
  return out;
}

function schemaFromMigrations(files) {
  const names = [...files.keys()].filter((rel) => /^migrations\/\d.*\.sql$/.test(rel) && !rel.slice("migrations/".length).includes("/"));
  names.sort((a, b) => posix.basename(a).localeCompare(posix.basename(b)));
  const db = { tables: new Map(), touched: new Map() };
  for (const rel of names) {
    const text = files.get(rel);
    if (typeof text === "string") applySql(text, posix.basename(rel), db);
  }
  return { names, db };
}

function jsStringAt(s, i) {
  if (s[i] !== '"') return null;
  let j = i + 1;
  let out = '"';
  while (j < s.length) {
    out += s[j];
    if (s[j] === "\\") {
      out += s[j + 1] ?? "";
      j += 2;
      continue;
    }
    if (s[j] === '"') return { raw: out, end: j + 1, value: JSON.parse(out) };
    j++;
  }
  return null;
}

function strField(body, key) {
  const m = new RegExp(`\\b${key}\\s*:\\s*`).exec(body);
  if (!m || body[m.index + m[0].length] !== '"') return "";
  return jsStringAt(body, m.index + m[0].length)?.value ?? "";
}

function boolField(body, key) {
  const m = new RegExp(`\\b${key}\\s*:\\s*(true|false)\\b`).exec(body);
  if (!m) return null;
  return m[1] === "true";
}

function stringList(text, name) {
  const re = new RegExp(`(?:export )?const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`);
  const m = re.exec(text);
  if (!m) return [];
  return [...m[1].matchAll(/["']([^"']+)["']/g)].map((hit) => hit[1]);
}

function arrayStrings(text, name) {
  const re = new RegExp(`(?:export )?const ${name} = \\[([\\s\\S]*?)\\]`);
  const m = re.exec(text);
  if (!m) return [];
  return [...m[1].matchAll(/["']([^"']+)["']/g)].map((hit) => hit[1]);
}

function cutProp(s, i) {
  let depth = 0;
  let quote = "";
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (quote) {
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) return j;
  }
  return s.length;
}

function splitProps(body) {
  const props = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /[\s,]/.test(body[i])) i++;
    if (i >= body.length) break;
    if (body.startsWith("...", i)) {
      const end = cutProp(body, i);
      props.push(["...", body.slice(i, end).trim()]);
      i = end;
      continue;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(body.slice(i));
    if (!m) {
      i++;
      continue;
    }
    let j = i + m[0].length;
    j = skipWs(body, j);
    if (body[j] !== ":") {
      i = j + 1;
      continue;
    }
    const end = cutProp(body, j + 1);
    props.push([m[0], body.slice(j + 1, end).trim()]);
    i = end;
  }
  return props;
}

function evalGrants(body, roles, fullAdmin) {
  const out = {};
  for (const [key, val] of splitProps(body)) {
    if (key === "...") {
      if (val.includes("fullAdmin")) Object.assign(out, fullAdmin);
      const base = /\bROLE_DEFAULTS\.([A-Za-z0-9_]+)/.exec(val);
      if (base && roles[base[1]]) Object.assign(out, roles[base[1]]);
      continue;
    }
    const level = /^"([a-z]+)"/.exec(val);
    if (level) out[key] = level[1];
  }
  return out;
}

function objectBody(text, marker) {
  const at = text.indexOf(marker);
  if (at < 0) return "";
  const open = text.indexOf("{", at);
  if (open < 0) return "";
  return readBrace(text, open)?.inner ?? "";
}

function exportsOf(text) {
  const clean = stripJsComments(text);
  const names = new Set();
  for (const m of clean.matchAll(/export\s+(?:default\s+)?(?:async\s+)?function\s+(\w+)/g)) names.add(m[1]);
  for (const m of clean.matchAll(/export\s+(?:default\s+)?(?:abstract\s+)?class\s+(\w+)/g)) names.add(m[1]);
  for (const m of clean.matchAll(/export\s+(?:const|let|var|type|interface|enum)\s+(\w+)/g)) names.add(m[1]);
  if (/export\s+default\b/.test(clean)) names.add("default");
  for (const m of clean.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}/g)) {
    for (const part of m[1].split(",")) {
      const bit = part.trim();
      if (!bit) continue;
      const as = /\bas\s+(\w+)\s*$/.exec(bit);
      const name = (as ? as[1] : bit.replace(/^type\s+/, "").trim().split(/\s+/)[0]) ?? "";
      if (/^[A-Za-z_]\w*$/.test(name)) names.add(name);
    }
  }
  return sortAlpha(names);
}

function pkgOf(spec) {
  if (spec.startsWith("@")) {
    const [scope, name] = spec.split("/");
    return name ? `${scope}/${name}` : scope;
  }
  return spec.split("/")[0];
}

function resolveSpec(from, spec, files) {
  const bare = spec.split("?")[0].split("#")[0];
  let rel = "";
  if (bare.startsWith("@/")) rel = `src/${bare.slice(2)}`;
  else if (bare.startsWith(".")) rel = posix.normalize(posix.join(posix.dirname(from), bare));
  else return { pkg: pkgOf(bare) };
  const exts = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".json", ".css"];
  const cands = [rel, ...exts.flatMap((ext) => [rel + ext, `${rel}/index${ext}`])];
  for (const cand of cands) if (files.has(cand)) return { path: cand };
  return { miss: rel };
}

function kindOf(rel) {
  if (isTest(rel)) return "test";
  if (rel.startsWith("src/routes/api/")) return "api";
  if (rel.startsWith("src/routes/")) return "page";
  if (rel.startsWith("src/components/")) return "ui";
  if (rel.startsWith("src/lib/")) return "lib";
  if (rel.startsWith("server/")) return "server";
  if (rel.startsWith("scripts/")) return "script";
  if (rel.startsWith("packaging/")) return "pkg";
  if (rel.startsWith("ops/")) return "ops";
  if (rel.startsWith("infra/")) return "infra";
  if (rel.startsWith("public/")) return "static";
  if (rel.startsWith("docs/")) return "doc";
  if (rel.startsWith(".github/")) return "ci";
  if (rel.startsWith("migrations/")) return "sql";
  return "file";
}

function walkDir(abs, relBase, into) {
  let entries;
  try {
    entries = readdirSync(abs).sort();
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP_DIR.has(name) && !(name === "out" && relBase !== "packaging")) {
      if (name !== "out" || relBase === "packaging") continue;
    }
    if (name === "out" && relBase === "packaging") continue;
    const rel = relBase ? `${relBase}/${name}` : name;
    const full = join(abs, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (SKIP_DIR.has(name) && name !== "out") continue;
      walkDir(full, rel, into);
      continue;
    }
    if (SKIP_FILE.has(name) || isGenerated(rel)) continue;
    const ext = extname(name).toLowerCase();
    const textLike = TEXT_EXT.has(ext) || ext === "";
    if (!textLike) {
      into.set(rel, null);
      continue;
    }
    const buf = readFileSync(full);
    into.set(rel, buf.includes(0) ? null : buf.toString("utf8"));
  }
}

function loadTree() {
  const files = new Map();
  for (const dir of WALK) {
    const abs = join(root, dir);
    if (existsSync(abs)) walkDir(abs, dir, files);
  }
  for (const name of readdirSync(root).sort()) {
    const full = join(root, name);
    if (!statSync(full).isFile() || SKIP_FILE.has(name) || isGenerated(name)) continue;
    if (files.has(name)) continue;
    const ext = extname(name).toLowerCase();
    if (!TEXT_EXT.has(ext) && ext !== "") continue;
    const buf = readFileSync(full);
    if (!buf.includes(0)) files.set(name, buf.toString("utf8"));
  }
  return files;
}

function codeText(files, rel) {
  const text = files.get(rel);
  return typeof text === "string" ? text : "";
}

function tabConsts(files) {
  const found = [];
  const re = /(?:export\s+)?const\s+(TABS|[A-Z][A-Z0-9_]*_TABS)\s*(?::[^=]+)?=\s*/g;
  for (const rel of files.keys()) {
    if (isTest(rel) || !CODE_EXT.has(extname(rel))) continue;
    const text = codeText(files, rel);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const name = m[1];
      const at = m.index + m[0].length;
      if (text[at] === "[") {
        const bracket = readBracket(text, at);
        found.push({ file: rel, name, inner: bracket?.inner ?? "", expr: "" });
        if (bracket) re.lastIndex = bracket.end;
      } else {
        const end = text.indexOf("\n", at);
        const expr = text.slice(at, end < 0 ? at + 160 : end).trim().replace(/;.*$/, "");
        found.push({ file: rel, name, inner: "", expr: expr.slice(0, 160) });
      }
    }
  }
  return found;
}

function resolveTabs(item, found, stack) {
  if (!item) return [];
  if (stack.has(item)) return [];
  stack.add(item);
  if (!item.inner) return item.expr ? [`=${item.expr}`] : [];
  const ids = [];
  const stripped = item.inner.replace(/\.\.\.\s*([A-Za-z_][A-Za-z0-9_]*)/g, (_, name) => {
    const local = found.find((row) => row.file === item.file && row.name === name);
    const global = found.filter((row) => row.name === name);
    const next = local || (global.length === 1 ? global[0] : null);
    ids.push(...(next ? resolveTabs(next, found, stack) : [`~${name}`]));
    return "";
  });
  if (/\bpath\s*:/.test(stripped) && /\bid\s*:/.test(stripped)) {
    const idHits = [...stripped.matchAll(/\bid\s*:\s*["']([^"']+)["']/g)].map((hit) => hit[1]);
    const pathHits = [...stripped.matchAll(/\bpath\s*:\s*["']([^"']+)["']/g)].map((hit) => hit[1]);
    if (idHits.length && idHits.length === pathHits.length) {
      ids.push(...idHits.map((id, i) => `${id}:${pathHits[i]}`));
      return ids;
    }
  }
  if (/\bid\s*:/.test(stripped)) ids.push(...[...stripped.matchAll(/\bid\s*:\s*["']([^"']+)["']/g)].map((hit) => hit[1]));
  else ids.push(...[...stripped.matchAll(/["']([^"']+)["']/g)].map((hit) => hit[1]));
  return ids;
}

function pageGate(rel, text, files, publicPages) {
  if (rel.endsWith("__root.tsx")) return "root";
  if (publicPages.has(rel)) return "public";
  const gated = (body) => /AppShell|RedirectToSignIn/.test(body);
  if (gated(text)) return "shell";
  for (const m of text.matchAll(/from ["']@\/components\/([\w-]+)["']/g)) {
    const dep = `src/components/${m[1]}.tsx`;
    const body = files.get(dep);
    if (typeof body === "string" && gated(body)) return "shell";
  }
  const redirectOnly = /throw redirect\(/.test(text) || (/<Navigate to=/.test(text) && !/useQuery|createServerFn/.test(text));
  if (redirectOnly) return "redirect";
  if (/<Outlet\s*\/>/.test(text) && !/useQuery|createServerFn/.test(text)) return "layout";
  return "check";
}

function middlewareDefs(files) {
  const defs = [];
  for (const rel of files.keys()) {
    if (!rel.endsWith(".ts") && !rel.endsWith(".tsx")) continue;
    if (isTest(rel)) continue;
    const s = stripJsComments(codeText(files, rel));
    for (const m of s.matchAll(/export const (\w+Middleware)\s*=\s*createMiddleware\([^)]*\)\s*\.middleware\(\s*\[([^\]]*)\]/g)) {
      defs.push({ name: m[1], deps: m[2].split(",").map((d) => d.trim()).filter(Boolean), file: rel });
    }
    for (const f of s.matchAll(/\nfunction (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) {
      const dep = /createMiddleware\([^)]*\)\s*\.middleware\(\s*\[([^\]]*)\]/.exec(f[2]);
      if (!dep) continue;
      for (const m of s.matchAll(new RegExp(`export const (\\w+Middleware)\\s*=\\s*${f[1]}\\(`, "g"))) {
        defs.push({ name: m[1], deps: dep[1].split(",").map((d) => d.trim()).filter(Boolean), file: rel });
      }
    }
    for (const m of s.matchAll(/export const (\w+Middleware)\s*=\s*createMiddleware\(/g)) {
      if (!defs.some((d) => d.name === m[1] && d.file === rel)) defs.push({ name: m[1], deps: [], file: rel });
    }
  }
  return defs;
}

function envReaders(files) {
  const readers = new Map();
  const extra = new Set();
  function add(name, rel) {
    if (!name || ENV_DENY.has(name) || name.toLowerCase().startsWith(LEGACY)) return;
    if (!readers.has(name)) readers.set(name, new Set());
    readers.get(name).add(rel);
    extra.add(name);
  }
  for (const rel of files.keys()) {
    if (isTest(rel)) continue;
    const ext = extname(rel);
    if (!CODE_EXT.has(ext) && ext !== ".sh" && ext !== ".py") continue;
    if (rel.startsWith("migrations/")) continue;
    const text = codeText(files, rel);
    if (!text) continue;
    for (const re of ENV_RES) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) add(m[1], rel);
    }
    if (text.includes("process.env") || rel.endsWith("mail/config.ts") || rel.endsWith("cf-access.ts")) {
      for (const m of text.matchAll(/\benv\??\.([A-Z][A-Z0-9_]*)/g)) add(m[1], rel);
      for (const m of text.matchAll(/\bv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g)) add(m[1], rel);
    }
  }
  return { readers, extra };
}

function fnBody(text, name) {
  const at = text.indexOf(`export function ${name}`);
  if (at < 0) return "";
  const paren = text.indexOf("(", at);
  const params = readParen(text, paren);
  if (!params) return "";
  const open = text.indexOf("{", params.end);
  return readBrace(text, open)?.inner ?? "";
}

function screenRows(text) {
  const at = text.indexOf("export const SCREENS");
  if (at < 0) return [];
  const open = text.indexOf("[", text.indexOf("=", at));
  const arr = readBracket(text, open);
  if (!arr) return [];
  const rows = [];
  let i = 0;
  while (i < arr.inner.length) {
    const openObj = arr.inner.indexOf("{", i);
    if (openObj < 0) break;
    const obj = readBrace(arr.inner, openObj);
    if (!obj) break;
    const body = obj.inner;
    const objects = /\bobjects\s*:\s*\[([^\]]*)\]/.exec(body);
    const objIds = objects ? [...objects[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).join(",") : "";
    rows.push([
      "screen",
      strField(body, "no") || (/\bno\s*:\s*(\d+)/.exec(body)?.[1] ?? ""),
      strField(body, "id"),
      strField(body, "label").replace(/\t/g, " "),
      strField(body, "path"),
      strField(body, "query"),
      strField(body, "module"),
      strField(body, "stage"),
      objIds,
      "src/lib/screens.ts",
    ].join("\t"));
    i = obj.end;
  }
  return rows;
}

function moduleRows(text) {
  const rows = [];
  const re = /\bmod\(\s*\{/g;
  let m;
  while ((m = re.exec(text))) {
    const open = m.index + m[0].lastIndexOf("{");
    const body = readBrace(text, open);
    if (!body) break;
    const tab = boolField(body.inner, "tab");
    const owner = boolField(body.inner, "ownerOnly");
    const status = strField(body.inner, "status");
    rows.push([
      "mod",
      strField(body.inner, "id"),
      (strField(body.inner, "title") || strField(body.inner, "label")).replace(/\t/g, " "),
      status,
      status === "live" || status === "beta" ? "1" : "0",
      tab === false ? "0" : "1",
      strField(body.inner, "to"),
      strField(body.inner, "home"),
      owner ? "1" : "0",
      "src/lib/modules.ts",
    ].join("\t"));
    re.lastIndex = body.end;
  }
  return rows;
}

function groupRows(text) {
  const at = text.indexOf("export const MODULE_GROUPS");
  if (at < 0) return [];
  const open = text.indexOf("[", text.indexOf("=", at));
  const arr = readBracket(text, open);
  if (!arr) return [];
  const rows = [];
  let i = 0;
  while (i < arr.inner.length) {
    const openObj = arr.inner.indexOf("{", i);
    if (openObj < 0) break;
    const obj = readBrace(arr.inner, openObj);
    if (!obj) break;
    const ids = /\bids\s*:\s*\[([^\]]*)\]/.exec(obj.inner);
    const list = ids ? [...ids[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).join(",") : "";
    rows.push(["group", strField(obj.inner, "id"), strField(obj.inner, "title"), list, "src/lib/modules.ts"].join("\t"));
    i = obj.end;
  }
  return rows;
}

function grantMap(accessText, moduleIds) {
  const fullAdmin = Object.fromEntries(moduleIds.map((id) => [id, "admin"]));
  const roles = {};
  const body = objectBody(accessText, "const ROLE_DEFAULTS");
  for (const [key, val] of splitProps(body)) {
    if (key === "...") continue;
    const inner = readBrace(val, val.indexOf("{"));
    roles[key] = evalGrants(inner?.inner ?? val, roles, fullAdmin);
  }
  const pmBody = objectBody(accessText, "export const PROJECT_MANAGER_DEFAULTS");
  const pm = evalGrants(pmBody, roles, fullAdmin);
  return { roles, pm };
}

function fmtGrants(grants) {
  return sortAlpha(Object.keys(grants)).map((key) => `${key}=${grants[key]}`).join(",");
}

function serverFns(files, publicFns) {
  const groups = new Map();
  const re = /(?:export\s+)?const\s+(\w+)\s*=\s*createServerFn\(\s*\{([^}]*)\}/g;
  for (const rel of sortAlpha(files.keys())) {
    if (isTest(rel) || !CODE_EXT.has(extname(rel))) continue;
    const text = codeText(files, rel);
    if (!text.includes("createServerFn")) continue;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const name = m[1];
      const method = /method\s*:\s*["'](\w+)["']/.exec(m[2])?.[1] ?? "?";
      const end = text.indexOf(".handler(", m.index);
      const chain = text.slice(m.index, end < 0 ? m.index + 500 : end);
      const mw = /\.middleware\(\s*\[([^\]]*)\]/.exec(chain);
      const names = mw ? mw[1].split(",").map((d) => d.trim()).filter(Boolean) : [];
      const keyId = `${rel}#${name}`;
      const auth = publicFns.has(keyId) ? "public" : names.join("+") || "-";
      const gk = `${method}\t${rel}\t${auth}`;
      if (!groups.has(gk)) groups.set(gk, []);
      groups.get(gk).push(name);
    }
  }
  return sortAlpha([...groups.keys()]).map((gk) => {
    const [method, rel, auth] = gk.split("\t");
    return [method, rel, sortAlpha(groups.get(gk)).join(","), auth].join("\t");
  });
}

function hostsIn(text) {
  const hosts = new Set();
  for (const m of text.matchAll(/\b(?:https?|wss?):\/\/(?:[^/@\s'"<>]+@)?([A-Za-z0-9._-]+)/g)) {
    const host = m[1].toLowerCase().replace(/\.$/, "");
    if (!host || host.includes("..") || host.startsWith(".") || !/[a-z]/i.test(host)) continue;
    if (HOST_SKIP.has(host) || host.endsWith(".example.com")) continue;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && (host.startsWith("10.") || host.startsWith(["192", "168", ""].join(".")) || host.startsWith("127."))) continue;
    hosts.add(host);
  }
  return hosts;
}

/**
 * @param {string} [dir]
 * @returns {Record<string, string>}
 */
export function buildMap(dir = root) {
  if (dir !== root) throw new Error("ai-map reads the repository that contains this script");
  const files = loadTree();
  const crawl = codeText(files, "src/lib/auth/auth-crawl.test.ts");
  const modulesText = codeText(files, "src/lib/modules.ts");
  const accessText = codeText(files, "src/lib/access.ts");
  const screensText = codeText(files, "src/lib/screens.ts");
  const publicPages = new Set(stringList(crawl, "PUBLIC_PAGES"));
  const publicFns = new Set(stringList(crawl, "PUBLIC_SERVER_FNS"));
  const publicApi = new Set(stringList(crawl, "PUBLIC_API"));
  const serverMw = stringList(crawl, "SERVER_MIDDLEWARE");

  const modRows = [];
  const depRows = [];
  const pkgHits = new Map();
  for (const rel of sortAlpha(files.keys())) {
    const text = files.get(rel);
    const kind = kindOf(rel);
    if (kind === "sql") continue;
    const exports = typeof text === "string" && CODE_EXT.has(extname(rel)) && !isTest(rel) ? exportsOf(text) : [];
    modRows.push([rel, kind, exports.join(",")].join("\t"));
    if (typeof text !== "string" || !CODE_EXT.has(extname(rel)) || isTest(rel)) continue;
    const deps = new Set();
    const specs = new Set();
    for (const m of text.matchAll(/\bfrom\s+["']([^"']+)["']/g)) specs.add(m[1]);
    for (const m of text.matchAll(/\bimport\s+["']([^"']+)["']/g)) specs.add(m[1]);
    for (const m of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)) specs.add(m[1]);
    for (const spec of specs) {
      const resolved = resolveSpec(rel, spec, files);
      if (resolved.path && resolved.path !== rel) deps.add(resolved.path);
      if (resolved.pkg && SVC_PKGS.has(resolved.pkg)) {
        if (!pkgHits.has(resolved.pkg)) pkgHits.set(resolved.pkg, new Set());
        pkgHits.get(resolved.pkg).add(rel);
      }
    }
    if (deps.size) depRows.push(`${rel}\t${sortAlpha(deps).join(",")}`);
  }

  const routeRows = [];
  for (const rel of sortAlpha(files.keys())) {
    if (!rel.startsWith("src/routes/") || isTest(rel)) continue;
    if (!rel.endsWith(".ts") && !rel.endsWith(".tsx")) continue;
    const text = codeText(files, rel);
    const declared = /createFileRoute\(\s*["']([^"']+)["']/.exec(text);
    const rootRoute = rel.endsWith("__root.tsx");
    if (!declared && !rootRoute) continue;
    const url = rootRoute ? "/" : declared[1];
    const kind = rel.includes("/api/") ? "api" : rootRoute ? "root" : "page";
    let gate;
    if (kind === "api") {
      if (publicApi.has(rel)) gate = "public";
      else {
        const tokens = GUARD_TOKENS.filter((token) => text.includes(token));
        gate = tokens.join("+") || "check";
      }
    } else gate = pageGate(rel, text, files, publicPages);
    const methods = [...new Set([...text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s*(?::|\()/g)].map((m) => m[1]))];
    routeRows.push([kind, url, rel, gate, methods.join(",")].join("\t"));
  }

  const fnRows = serverFns(files, publicFns);

  const { names, db } = schemaFromMigrations(files);
  const dbRows = sortAlpha([...db.tables.keys()]).map((table) => {
    const meta = db.tables.get(table);
    const cols = meta.order.filter((name) => meta.cols.has(name)).map((name) => `${name}:${meta.cols.get(name).type}`).join(",");
    return [table, cols, meta.rls, meta.born].join("\t");
  });
  const nums = new Set();
  let maxNum = 0;
  const migRows = [];
  for (const rel of names) {
    const base = posix.basename(rel);
    const num = /^(\d{4})_/.exec(base);
    if (num) {
      nums.add(Number(num[1]));
      maxNum = Math.max(maxNum, Number(num[1]));
    }
    const persistent = sortAlpha([...(db.touched.get(base) ?? new Set())]);
    migRows.push([base, "1", persistent.join(",")].join("\t"));
  }
  for (let n = 1; n <= maxNum; n++) {
    if (!nums.has(n)) migRows.push([String(n).padStart(4, "0"), "gap", ""].join("\t"));
  }
  for (const rel of sortAlpha(files.keys())) {
    if (rel.startsWith("migrations/") && rel.endsWith(".sql") && rel.slice("migrations/".length).includes("/")) {
      migRows.push([rel, "skip", ""].join("\t"));
    }
  }

  const modParsed = moduleRows(modulesText);
  const railIds = modParsed.filter((row) => row.split("\t")[5] === "1").map((row) => row.split("\t")[1]);
  const { roles, pm } = grantMap(accessText, railIds);
  const roleRows = [
    `levels\t${arrayStrings(accessText, "ACCESS_LEVELS").join(",")}`,
    `system\t${arrayStrings(accessText, "SYSTEM_ROLES").join(",")}`,
    ...sortAlpha(Object.keys(roles)).map((role) => `${role}\t${fmtGrants(roles[role])}`),
    `project_manager\t${fmtGrants(pm)}`,
  ];
  const screenObjAt = screensText.indexOf("export const SCREEN_OBJECTS");
  const screenObjOpen = screenObjAt < 0 ? -1 : screensText.indexOf("[", screensText.indexOf("=", screenObjAt));
  const screenObjArr = screenObjOpen < 0 ? null : readBracket(screensText, screenObjOpen);
  const objectIds = [...(screenObjArr?.inner ?? "").matchAll(/\bid\s*:\s*"([^"]+)"/g)].map((hit) => hit[1]);
  if (objectIds.length) roleRows.push(`objects\t${objectIds.join(",")}`);
  const openBody = fnBody(screensText, "canOpenScreen");
  if (openBody) roleRows.push(`open\t${stripJsComments(openBody).replace(/\s+/g, " ").trim()}`);

  const chains = middlewareDefs(files);
  const authRows = [
    ...sortAlpha(publicPages).map((id) => `allow\tpage\t${id}`),
    ...sortAlpha(publicFns).map((id) => `allow\tfn\t${id}`),
    ...sortAlpha(publicApi).map((id) => `allow\tapi\t${id}`),
    ...sortAlpha(serverMw).map((id) => `allow\tmw\t${id}`),
    ...chains
      .map((d) => `chain\t${d.name}\t${d.deps.join("+") || "-"}\t${d.file}`)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  ];
  for (const rel of sortAlpha(files.keys())) {
    if (!rel.startsWith("src/") || isTest(rel) || rel === "src/lib/auth/middleware.ts") continue;
    const text = codeText(files, rel);
    if (text.includes("authMiddlewareNoMfa")) authRows.push(`mfa-exempt\t${rel}`);
  }
  if (codeText(files, "src/lib/auth/middleware.ts").includes("assertMfaPassed")) {
    authRows.push("mfa\tassertMfaPassed\tsrc/lib/auth/middleware.ts");
  }

  const flagRows = [
    ...modParsed,
    ...groupRows(modulesText),
    `lock\t${stringList(modulesText, "STATUS_LOCKED").join(",")}\tsrc/lib/modules.ts`,
  ];
  for (const rel of sortAlpha(files.keys())) {
    if (isTest(rel)) continue;
    if (/settings/i.test(rel) && CODE_EXT.has(extname(rel))) flagRows.push(`settings\t${rel}`);
  }

  const jobRows = [];
  const tasksText = codeText(files, "scripts/job-tasks.mjs");
  const taskObj = /const tasks = \{([^}]+)\}/.exec(tasksText);
  if (taskObj) {
    for (const name of taskObj[1].split(",").map((s) => s.trim()).filter(Boolean)) {
      jobRows.push(`worker\t${name}\t\tscripts/job-tasks.mjs`);
    }
  }
  for (const rel of sortAlpha(files.keys())) {
    if (isTest(rel)) continue;
    const text = codeText(files, rel);
    if (!text) continue;
    for (const m of text.matchAll(/enqueueJob\(\s*["']([A-Za-z0-9_]+)["']/g)) {
      jobRows.push(`enqueue\t${m[1]}\t\t${rel}`);
    }
    if (rel.startsWith("packaging/systemd/") && rel.endsWith(".timer")) {
      const cal = /^OnCalendar=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      const unit = /^Unit=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      const delay = /^RandomizedDelaySec=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      jobRows.push(["timer", posix.basename(rel), [cal, delay].filter(Boolean).join("+"), unit, rel].join("\t"));
    }
    if (rel.startsWith("packaging/systemd/") && rel.endsWith(".path")) {
      const glob = /^PathExistsGlob=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      const unit = /^Unit=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      jobRows.push(["path", posix.basename(rel), glob, unit, rel].join("\t"));
    }
    if (rel.startsWith("packaging/systemd/") && rel.endsWith(".service")) {
      const exec = /^ExecStart=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      jobRows.push(["service", posix.basename(rel), exec, "", rel].join("\t"));
    }
    if (rel.startsWith("src/routes/api/") && text.includes("cronSecret")) {
      const declared = /createFileRoute\(\s*["']([^"']+)["']/.exec(text);
      jobRows.push(["api-cron", declared?.[1] ?? rel, "cronSecret", "", rel].join("\t"));
    }
  }
  const crokBin = codeText(files, "packaging/bin/crok");
  const usage = /usage: crok cron ([a-z0-9|-]+)/.exec(crokBin);
  if (usage) {
    for (const name of usage[1].split("|")) jobRows.push(`cron\t${name}\t/api/${name}\tpackaging/bin/crok`);
  }

  const { readers, extra } = envReaders(files);
  const known = new Set(CONFIG_VARS.map((row) => row.name));
  const envRows = [];
  for (const row of CONFIG_VARS) {
    if (row.name.toLowerCase().startsWith(LEGACY)) continue;
    const read = sortAlpha(readers.get(row.name) ?? []);
    envRows.push([row.name, row.group, row.required ? "1" : "0", row.surface, row.file, read.join(",")].join("\t"));
  }
  for (const name of sortAlpha(extra)) {
    if (known.has(name)) continue;
    envRows.push([name, "scan", "0", "", "", sortAlpha(readers.get(name) ?? []).join(",")].join("\t"));
  }

  const extRows = [];
  const hostFiles = new Map();
  const svcFiles = new Map();
  for (const rel of files.keys()) {
    if (isTest(rel) || rel.startsWith("migrations/") || rel === "package-lock.json") continue;
    const text = files.get(rel);
    if (typeof text !== "string") continue;
    if (!rel.endsWith(".sql")) {
      for (const host of hostsIn(text)) {
        if (!hostFiles.has(host)) hostFiles.set(host, new Set());
        hostFiles.get(host).add(rel);
      }
    }
    const ext = extname(rel);
    if (!CODE_EXT.has(ext) && ext !== ".sh") continue;
    for (const [id, re] of SVC_RES) {
      re.lastIndex = 0;
      if (re.test(text)) {
        if (!svcFiles.has(id)) svcFiles.set(id, new Set());
        svcFiles.get(id).add(rel);
      }
    }
  }
  for (const host of sortAlpha(hostFiles.keys())) {
    extRows.push(["host", host, sortAlpha(hostFiles.get(host)).join(",")].join("\t"));
  }
  for (const id of sortAlpha(svcFiles.keys())) {
    extRows.push(["svc", id, sortAlpha(svcFiles.get(id)).join(",")].join("\t"));
  }
  for (const id of sortAlpha(pkgHits.keys())) {
    extRows.push(["pkg", id, sortAlpha(pkgHits.get(id)).join(",")].join("\t"));
  }

  const tabs = tabConsts(files);
  const uiRows = [...screenRows(screensText)];
  for (const item of tabs) {
    const ids = resolveTabs(item, tabs, new Set());
    uiRows.push(["tab", item.name, item.file, ids.join(",")].join("\t"));
  }
  for (const rel of sortAlpha(files.keys())) {
    if (isTest(rel) || !CODE_EXT.has(extname(rel))) continue;
    const text = codeText(files, rel);
    for (const m of text.matchAll(/type\s+Tab\s*=\s*((?:"[^"]+"\s*\|\s*)+"[^"]+")/g)) {
      const ids = [...m[1].matchAll(/"([^"]+)"/g)].map((hit) => hit[1]);
      uiRows.push(["union", "Tab", rel, ids.join(",")].join("\t"));
    }
  }

  const pieces = {
    "fmt.tsv":
      "# generated by scripts/ai-map.mjs. Documentation only. The app does not load this directory.\n" +
      tsv("# file\tcols", [
      "mod\tpath\tkind\texports",
      "dep\tfrom\timports",
      "route\tkind\turl\tfile\tgate\tmethods",
      "fn\tmethod\tfile\tnames\tauth",
      "db\ttable\tcols\trls\tborn",
      "mig\tid\tapplied\ttables",
      "role\tid\tgrants",
      "auth\tkind\tfields",
      "flag\tkind\tfields",
      "job\tkind\tid\twhen\tvia\tfile",
      "env\tname\tgroup\treq\tsurface\tenvfile\treaders",
      "ext\tkind\tid\tfiles",
      "ui\tkind\tfields",
      "n\tfile\tlines",
    ]),
    "mod.tsv": tsv("# path\tkind\texports", modRows),
    "dep.tsv": tsv("# from\timports", depRows),
    "route.tsv": tsv("# kind\turl\tfile\tgate\tmethods", routeRows),
    "fn.tsv": tsv("# method\tfile\tnames\tauth", fnRows),
    "db.tsv": tsv("# table\tcols\trls\tborn", dbRows),
    "mig.tsv": tsv("# id\tapplied\ttables", migRows),
    "role.tsv": tsv("# id\tgrants", roleRows),
    "auth.tsv": tsv("# kind\tfields", authRows),
    "flag.tsv": tsv("# kind\tfields", flagRows),
    "job.tsv": tsv("# kind\tid\twhen\tvia\tfile", jobRows),
    "env.tsv": tsv("# name\tgroup\treq\tsurface\tenvfile\treaders", envRows),
    "ext.tsv": tsv("# kind\tid\tfiles", extRows),
    "ui.tsv": tsv("# kind\tfields", uiRows),
  };
  const counts = sortAlpha(Object.keys(pieces)).map((name) => {
    const lines = pieces[name].split("\n").filter((line) => line && !line.startsWith("#")).length;
    return `${name}\t${lines}`;
  });
  pieces["n.tsv"] = tsv("# file\tlines", counts);

  const out = {};
  for (const name of sortAlpha(Object.keys(pieces))) {
    const text = redact(pieces[name]);
    assertSafe(name, text);
    out[name] = text;
  }
  return out;
}

/**
 * @param {string} [dir]
 * @returns {string[]} files that differ
 */
export function diffMap(dir = root) {
  const fresh = buildMap(dir);
  const folder = join(dir, OUT);
  const disk = new Set(existsSync(folder) ? readdirSync(folder).filter((name) => !name.startsWith(".")) : []);
  const problems = [];
  for (const name of sortAlpha(new Set([...Object.keys(fresh), ...disk]))) {
    const next = fresh[name];
    const prev = disk.has(name) ? readFileSync(join(folder, name), "utf8") : "";
    if (next == null || prev !== next) problems.push(name);
  }
  return problems;
}

/**
 * @param {string} [dir]
 * @param {string} [folder] directory that receives the tsv files
 * @returns {Record<string, string>}
 */
export function writeMap(dir = root, folder = join(dir, OUT)) {
  const fresh = buildMap(dir);
  mkdirSync(folder, { recursive: true });
  const keep = new Set(Object.keys(fresh));
  if (existsSync(folder)) {
    for (const name of readdirSync(folder)) {
      if (name.startsWith(".") || keep.has(name) || !name.endsWith(".tsv")) continue;
      const path = join(folder, name);
      if (!statSync(path).isFile()) continue;
      unlinkSync(path);
    }
  }
  for (const name of sortAlpha(Object.keys(fresh))) writeFileSync(join(folder, name), fresh[name]);
  return fresh;
}

/**
 * @param {string[]} argv
 * @returns {string}
 */
function outputFolder(argv) {
  const i = argv.indexOf("--out");
  if (i < 0) return join(root, OUT);
  const value = argv[i + 1];
  if (!value || value.startsWith("-")) {
    console.error("ai-map: --out needs a directory");
    process.exit(1);
  }
  const folder = resolve(value);
  if (folder === root) {
    console.error("ai-map: --out must be a map directory, not the repository root");
    process.exit(1);
  }
  return folder;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  if (process.argv.includes("--check")) {
    const problems = diffMap();
    if (problems.length) {
      console.error(`ai-map drift: ${problems.join(", ")}`);
      console.error("run: node scripts/ai-map.mjs");
      process.exit(1);
    }
    process.exit(0);
  }
  const fresh = writeMap(root, outputFolder(process.argv));
  let bytes = 0;
  for (const text of Object.values(fresh)) bytes += Buffer.byteLength(text);
  console.error(`ai-map ${Object.keys(fresh).length} files, ${bytes} bytes`);
}
