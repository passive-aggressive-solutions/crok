// @ts-check
/**
 * Migrations use the owner login. The app and the worker use DATABASE_URL.
 * The owner URL is DATABASE_OWNER_URL when that is set in the migrate process,
 * otherwise the single line in /etc/crok/migrate.url (mode 600, root, not loaded
 * by env.d). When neither is set, migrate keeps using DATABASE_URL so an
 * install that has not cut over still migrates. That fallback is a doctor warning.
 * This module does not print a URL.
 */

import { existsSync, readFileSync, statSync } from "node:fs";

export const MIGRATE_URL_FILE = "/etc/crok/migrate.url";

/**
 * @param {string | undefined} url
 */
export function usableDatabaseUrl(url) {
  if (!url) return false;
  const value = String(url).trim();
  if (!value || value.includes("[SENSITIVE]")) return false;
  return /^(postgres|postgresql):\/\//i.test(value);
}

/**
 * @param {string} text
 */
export function urlFromMigrateFile(text) {
  const line = String(text)
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part && !part.startsWith("#"));
  return line ?? "";
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {{
 *   exists?: (path: string) => boolean,
 *   readFile?: (path: string) => string,
 *   stat?: (path: string) => { mode: number, uid?: number },
 * }} [io]
 */
export function ownerDatabaseUrl(env, io = {}) {
  const exists = io.exists ?? existsSync;
  const readFile = io.readFile ?? ((path) => readFileSync(path, "utf8"));
  const explicit = String(env.DATABASE_OWNER_URL ?? "").trim();
  if (usableDatabaseUrl(explicit)) {
    return { url: explicit, source: "env", fallback: false, mode: null, unreadable: false };
  }
  let mode = null;
  let unreadable = false;
  let fileUrl = "";
  if (exists(MIGRATE_URL_FILE)) {
    try {
      if (io.stat) mode = io.stat(MIGRATE_URL_FILE).mode & 0o777;
      else mode = statSync(MIGRATE_URL_FILE).mode & 0o777;
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (code === "EACCES" || code === "EPERM") unreadable = true;
      else if (code !== "ENOENT") throw err;
    }
    if (!unreadable && mode != null) {
      try {
        fileUrl = urlFromMigrateFile(readFile(MIGRATE_URL_FILE));
      } catch (err) {
        const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
        if (code === "EACCES" || code === "EPERM") unreadable = true;
        else throw err;
      }
    }
  }
  if (usableDatabaseUrl(fileUrl)) {
    return { url: fileUrl, source: "file", fallback: false, mode, unreadable: false };
  }
  if (unreadable) {
    const runtime = String(env.DATABASE_URL ?? "").trim();
    return {
      url: usableDatabaseUrl(runtime) ? runtime : "",
      source: "unreadable",
      fallback: true,
      mode,
      unreadable: true,
    };
  }
  const runtime = String(env.DATABASE_URL ?? "").trim();
  if (usableDatabaseUrl(runtime)) {
    return { url: runtime, source: "runtime", fallback: true, mode: null, unreadable: false };
  }
  return { url: "", source: "unset", fallback: true, mode: null, unreadable: false };
}
