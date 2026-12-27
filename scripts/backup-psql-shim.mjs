#!/usr/bin/env node
// Stand-in for psql, dropdb, and createdb in the backup row-security test.
// The real pg_dump and pg_restore binaries are used beside it. Not installed.
import pg from "pg";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const tool = process.argv[2] || basename(process.argv[1]);
const args = process.argv.slice(3);

function take(flag) {
  const eq = args.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
  if (eq < 0) return "";
  const hit = args[eq];
  if (hit.startsWith(`${flag}=`)) {
    args.splice(eq, 1);
    return hit.slice(flag.length + 1);
  }
  const value = args[eq + 1] || "";
  args.splice(eq, 2);
  return value;
}

function has(flag) {
  const i = args.indexOf(flag);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

let onErrorStop = false;
let singleTransaction = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "-v" && String(args[i + 1] || "").includes("ON_ERROR_STOP")) {
    onErrorStop = /on|1/.test(String(args[i + 1]));
    args.splice(i, 2);
    i--;
  } else if (arg.startsWith("-v") && arg.includes("ON_ERROR_STOP")) {
    onErrorStop = /on|1/.test(arg);
    args.splice(i, 1);
    i--;
  }
}

function libpq(name) {
  return process.env[name] || "";
}

const host = take("-h") || libpq("PGHOST") || "127.0.0.1";
const port = take("-p") || libpq("PGPORT") || "5432";
const user = take("-U") || libpq("PGUSER") || "";
const databaseFlag = take("-d");
has("-X");
has("-q");
has("-w");
has("-tA");
if (has("-1") || has("--single-transaction")) singleTransaction = true;
has("--if-exists");
has("--force");
const owner = take("-O");
const encoding = take("-E");
const locale = take("--locale") || take("-l");
const template = take("-T");
const sql = take("-c");
const positional = args.filter((a) => !a.startsWith("-"));
const database = databaseFlag || (tool === "psql" ? positional[0] || "postgres" : "postgres");

function pgpassPassword() {
  const fromEnv = libpq("PGPASSWORD");
  if (fromEnv) return fromEnv;
  const file = libpq("PGPASSFILE");
  if (!file) return "";
  const text = readFileSync(file, "utf8");
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const fields = [];
    let cur = "";
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "\\" && i + 1 < line.length) {
        cur += line[i + 1];
        i++;
        continue;
      }
      if (line[i] === ":") {
        fields.push(cur);
        cur = "";
        continue;
      }
      cur += line[i];
    }
    fields.push(cur);
    const [h, p, d, u, pw] = fields;
    const dbName = databaseFlag || positional[0] || database;
    if ((h === "*" || h === host) && (p === "*" || p === String(port)) && (d === "*" || d === dbName || d === database) && (u === "*" || u === user)) {
      return pw || "";
    }
  }
  return "";
}

const client = new pg.Client({
  host,
  port: Number(port),
  user,
  database,
  password: pgpassPassword(),
  ssl: false,
});
client.on("error", () => {});

try {
  await client.connect();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
}

function isCopyFromStdin(statement) {
  const body = statement.replace(/^(?:\s|--[^\n]*\n)+/, "");
  return /^COPY\b[\s\S]*\bFROM\s+stdin\s*$/i.test(body.trim());
}

function takeCopyData(text, i) {
  while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\r")) i++;
  if (text[i] === "\n") i++;
  const dataStart = i;
  if (text.startsWith("\\.\n", i) || text.startsWith("\\.\r\n", i)) {
    return { data: "", next: i + (text.startsWith("\\.\r\n", i) ? 4 : 3) };
  }
  const endLf = text.indexOf("\n\\.\n", dataStart);
  const endCrlf = text.indexOf("\n\\.\r\n", dataStart);
  let end = endLf;
  let mark = 3;
  if (end < 0 || (endCrlf >= 0 && endCrlf < end)) {
    end = endCrlf;
    mark = 4;
  }
  if (end < 0) throw new Error("COPY FROM stdin is missing the terminator");
  return { data: text.slice(dataStart, end + 1), next: end + 1 + mark };
}

function splitSqlScript(text) {
  const statements = [];
  let buf = "";
  let i = 0;
  let dollar = null;
  let inSingle = false;
  let inDouble = false;
  while (i < text.length) {
    if (!inSingle && !inDouble && !dollar && (i === 0 || text[i - 1] === "\n") && text[i] === "\\") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    const c = text[i];
    if (dollar) {
      if (text.startsWith(dollar, i)) {
        buf += dollar;
        i += dollar.length;
        dollar = null;
        continue;
      }
      buf += c;
      i++;
      continue;
    }
    if (inSingle) {
      buf += c;
      if (c === "'") {
        if (text[i + 1] === "'") {
          buf += "'";
          i += 2;
          continue;
        }
        inSingle = false;
      }
      i++;
      continue;
    }
    // pg_restore quotes odd names. A semicolon or -- inside "..." is not a
    // statement boundary. "" is one escaped quote and stays inside the name.
    if (inDouble) {
      buf += c;
      if (c === '"') {
        if (text[i + 1] === '"') {
          buf += '"';
          i += 2;
          continue;
        }
        inDouble = false;
      }
      i++;
      continue;
    }
    if (c === "-" && text[i + 1] === "-") {
      const nl = text.indexOf("\n", i);
      buf += nl < 0 ? text.slice(i) : text.slice(i, nl + 1);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      buf += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      buf += c;
      i++;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      buf += c;
      i++;
      continue;
    }
    if (c === "$") {
      const match = /^\$[A-Za-z0-9_]*\$/.exec(text.slice(i));
      if (match) {
        dollar = match[0];
        buf += dollar;
        i += dollar.length;
        continue;
      }
    }
    if (c === ";") {
      const statement = buf.trim();
      buf = "";
      i++;
      if (!statement) continue;
      if (isCopyFromStdin(statement)) {
        const copied = takeCopyData(text, i);
        statements.push({ copy: statement, data: copied.data });
        i = copied.next;
      } else {
        statements.push({ sql: statement });
      }
      continue;
    }
    buf += c;
    i++;
  }
  const tail = buf.trim();
  if (tail) statements.push({ sql: tail });
  return statements;
}

class CopyInQuery extends pg.Query {
  constructor(text, data) {
    super({ text });
    this.copyPayload = Buffer.from(data);
  }

  handleCopyInResponse(connection) {
    if (this.copyPayload.length) connection.sendCopyFromChunk(this.copyPayload);
    connection.endCopyFrom();
  }
}

function printRows(result) {
  const results = Array.isArray(result) ? result : [result];
  for (const rowset of results) {
    if (!rowset?.rows) continue;
    for (const row of rowset.rows) {
      console.log(Object.values(row).map((v) => (v == null ? "" : String(v))).join("|"));
    }
  }
}

try {
  if (tool === "dropdb") {
    const name = positional[0];
    if (!name) throw new Error("dropdb: missing database name");
    await client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`);
  } else if (tool === "createdb") {
    const name = positional[0];
    if (!name) throw new Error("createdb: missing database name");
    const opts = [];
    if (owner) opts.push(`OWNER ${client.escapeIdentifier(owner)}`);
    if (encoding) opts.push(`ENCODING ${client.escapeLiteral(encoding)}`);
    if (locale) opts.push(`LOCALE ${client.escapeLiteral(locale)}`);
    if (template) opts.push(`TEMPLATE ${client.escapeIdentifier(template)}`);
    const statement = `CREATE DATABASE ${client.escapeIdentifier(name)}${opts.length ? ` WITH ${opts.join(" ")}` : ""}`;
    await client.query(statement);
  } else if (sql) {
    const result = await client.query(sql);
    printRows(result);
  } else {
    const script = readFileSync(0, "utf8");
    if (!script.trim()) throw new Error("psql: missing -c");
    if (singleTransaction) await client.query("BEGIN");
    try {
      for (const statement of splitSqlScript(script)) {
        if (statement.copy) {
          await new Promise((resolve, reject) => {
            const query = new CopyInQuery(`${statement.copy};`, statement.data);
            query.callback = (err) => (err ? reject(err) : resolve());
            client.query(query);
          });
        } else {
          const result = await client.query(statement.sql);
          printRows(result);
        }
      }
      if (singleTransaction) await client.query("COMMIT");
    } catch (err) {
      if (singleTransaction) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // The connection may already be aborted.
        }
      }
      throw err;
    }
  }
  await client.end();
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`ERROR:  ${msg}`);
  try {
    await client.end();
  } catch {
    // The server already closed the connection.
  }
  process.exit(onErrorStop ? 3 : 1);
}
