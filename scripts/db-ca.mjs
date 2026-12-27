// Attach the Postgres CA to a DATABASE_URL, and build the node-pg client
// options. sslrootcert already in the URL wins. Otherwise CROK_DB_CA, otherwise
// /etc/crok/postgres-ca.crt when that file is present.
//
// node-pg sets TLS servername only when the host is a DNS name. Against an IP
// (verify-full to 192.0.2.33) the check runs as Host: localhost and fails
// with ERR_TLS_CERT_ALTNAME_INVALID. ssl.servername and checkServerIdentity
// both use the host from the URL, so an IP SAN and a DNS SAN both verify.
// verify-full stays strict: rejectUnauthorized is never turned off.
// Loaded on demand. A static `node:fs` import crashes the browser bundle: the
// client route tree still evaluates src/lib/db.ts, which imports this file.
/**
 * @param {string} id
 * @returns {any}
 */
function serverBuiltin(id) {
  if (typeof window !== "undefined") {
    throw new Error(`${id} is only available on the server.`);
  }
  const load = process.getBuiltinModule;
  if (typeof load !== "function") throw new Error(`${id} is not available in this process.`);
  return load(id);
}

/** @param {string} path */
function defaultExists(path) {
  if (typeof window !== "undefined") return false;
  return serverBuiltin("node:fs").existsSync(path);
}

/**
 * @param {string} path
 * @returns {string | Buffer}
 */
function defaultRead(path) {
  return serverBuiltin("node:fs").readFileSync(path);
}

export const POSTGRES_CA = "/etc/crok/postgres-ca.crt";

/**
 * @param {Record<string, string | undefined>} env
 * @param {(path: string) => boolean} [exists]
 */
export function caFileFor(env, exists = defaultExists) {
  const named = String(env.CROK_DB_CA ?? "").trim();
  if (named) return named;
  if (exists(POSTGRES_CA)) return POSTGRES_CA;
  return "";
}

/**
 * @param {string | undefined} url
 * @param {string} caFile
 */
export function applyDbCa(url, caFile) {
  const raw = String(url ?? "").trim();
  if (!raw || !caFile) return raw;
  if (/[?&]sslrootcert=/.test(raw)) return raw;
  const join = raw.includes("?") ? "&" : "?";
  return `${raw}${join}sslrootcert=${encodeURIComponent(caFile)}`;
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {(path: string) => boolean} [exists]
 */
export function databaseUrlForClient(env, exists = defaultExists) {
  return applyDbCa(env.DATABASE_URL, caFileFor(env, exists));
}

const VERIFY_MODES = new Set(["verify-full", "verify-ca", "require"]);

/**
 * TLS options for a URL that asks node-pg to verify the server.
 * Undefined when the URL has no verify/require sslmode (a loopback setup-db URL).
 * @param {string | undefined} connectionString
 * @param {(path: string) => string | Buffer} [readFile]
 */
export function sslForDatabaseUrl(connectionString, readFile = defaultRead) {
  const raw = String(connectionString ?? "").trim();
  if (!/^(postgres|postgresql):\/\//i.test(raw)) return undefined;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const mode = (url.searchParams.get("sslmode") || "").toLowerCase();
  if (!VERIFY_MODES.has(mode)) return undefined;
  const host = url.hostname;
  if (!host) throw new Error("DATABASE_URL has no host to check the certificate against.");
  /** @type {{ rejectUnauthorized: true, servername: string, ca?: string | Buffer, checkServerIdentity: (presented: string, cert: import("tls").PeerCertificate) => Error | undefined }} */
  const ssl = {
    rejectUnauthorized: true,
    servername: host,
    checkServerIdentity(_presented, cert) {
      return serverBuiltin("node:tls").checkServerIdentity(host, cert);
    },
  };
  const caPath = url.searchParams.get("sslrootcert");
  if (caPath) {
    try {
      ssl.ca = readFile(caPath);
    } catch {
      throw new Error(`Can't read the database CA file (${caPath}).`);
    }
  }
  return ssl;
}

/**
 * Options for `new pg.Pool` / `new pg.Client`. Extra keys (timeouts, max) are kept.
 * When the URL is verify-full, require, or verify-ca, ssl.servername is the URL host.
 * @param {string | undefined} connectionString
 * @param {Record<string, unknown>} [extra]
 * @param {(path: string) => string | Buffer} [readFile]
 */
export function pgClientOptions(connectionString, extra = {}, readFile = defaultRead) {
  const ssl = sslForDatabaseUrl(connectionString, readFile);
  return ssl ? { ...extra, connectionString, ssl } : { ...extra, connectionString };
}
