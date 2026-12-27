// Turn a Postgres URL into a mode-600 pgpass line plus shell assignments.
// The password is written only to the pgpass file, never to stdout or stderr.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function shellQuote(s) {
  return `'${String(s).replaceAll("'", "'\\''")}'`;
}

// pgpass treats \ and : as special in every field.
export function pgpassEscape(s) {
  return String(s).replaceAll("\\", "\\\\").replaceAll(":", "\\:");
}

function decodeOnce(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function pgTarget(raw) {
  let u;
  try {
    u = new URL(String(raw || ""));
  } catch {
    throw new Error("DATABASE_URL is not a URL");
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") {
    throw new Error("DATABASE_URL must be a postgresql URL");
  }
  // Node's URL userinfo is still percent-encoded. Decode once; a broken % stays as written.
  const host = u.hostname;
  const port = u.port || "5432";
  const user = decodeOnce(u.username);
  const database = decodeOnce(u.pathname.replace(/^\//, "")) || "crok";
  const password = decodeOnce(u.password);
  if (!host || !user) throw new Error("DATABASE_URL needs a host and user");
  const sslmode = u.searchParams.get("sslmode") || "require";
  const sslrootcert = u.searchParams.get("sslrootcert") || "";
  const pgpassLine = [host, port, database, user, password].map(pgpassEscape).join(":") + "\n";
  return { host, port, user, database, password, sslmode, sslrootcert, pgpassLine };
}

function isMain() {
  const arg = process.argv[1];
  return Boolean(arg) && import.meta.url === pathToFileURL(arg).href;
}

if (isMain()) {
  const args = process.argv.slice(2);
  let dest = "";
  let urlFile = "";
  let prefix = "";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--url-file") {
      urlFile = args[++i] || "";
      continue;
    }
    if (arg === "--prefix") {
      prefix = args[++i] || "";
      continue;
    }
    if (!dest) {
      dest = arg;
      continue;
    }
    console.error("crok backup: unexpected argument");
    process.exit(1);
  }
  if (!dest) {
    console.error("crok backup: pgpass path missing");
    process.exit(1);
  }
  if (!/^[A-Z_]*$/.test(prefix)) {
    console.error("crok backup: bad pgpass prefix");
    process.exit(1);
  }
  let raw = "";
  if (urlFile) {
    try {
      raw = readFileSync(urlFile, "utf8").trim();
    } catch {
      console.error("crok backup: backup credential file could not be read");
      process.exit(1);
    }
  } else {
    raw = process.env.DATABASE_URL || "";
  }
  let t;
  try {
    t = pgTarget(raw);
  } catch (e) {
    const label = urlFile ? "backup credential" : "DATABASE_URL";
    console.error(`crok backup: ${e instanceof Error ? e.message.replaceAll("DATABASE_URL", label) : `${label} could not be read`}`);
    process.exit(1);
  }
  writeFileSync(dest, t.pgpassLine, { mode: 0o600 });
  process.stdout.write(
    `${prefix}PGHOST=${shellQuote(t.host)}\n` +
      `${prefix}PGPORT=${shellQuote(t.port)}\n` +
      `${prefix}PGUSER=${shellQuote(t.user)}\n` +
      `${prefix}PGDATABASE=${shellQuote(t.database)}\n` +
      `${prefix}PGSSLMODE=${shellQuote(t.sslmode)}\n` +
      `${prefix}PGSSLROOTCERT=${shellQuote(t.sslrootcert)}\n`,
  );
}
