/**
 * Windows RDP credentials for crok doctor, Diagnostics, and a warning after crok update.
 * Automatic sign-in (GUAC_URL + GUAC_JSON_SECRET) builds the RDP connection from
 * GUAC_RDP_USERNAME and GUAC_RDP_PASSWORD. GUAC_RDP_DOMAIN is optional.
 * Guacamole database connection 1 is not the source.
 * crok doctor exits 1 when SSO is on and a required name is missing.
 * crok update prints the failure and still exits 0.
 * This file returns names and a sentence. It never returns or prints a value.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isConfigured } from "./config-registry.mjs";

export const WINDOWS_SIGNIN_PUBLIC =
  "Windows sign-in isn't configured on this server. An admin needs to set the Windows RDP credentials.";

const USERNAME = "GUAC_RDP_USERNAME";
const PASSWORD = "GUAC_RDP_PASSWORD";
const DOMAIN = "GUAC_RDP_DOMAIN";

/**
 * @param {Record<string, string | undefined> | NodeJS.ProcessEnv} env
 */
export function windowsJsonConfigured(env) {
  const url = String(env?.GUAC_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\//.test(url)) return false;
  const hex = String(env?.GUAC_JSON_SECRET ?? "").trim();
  return /^[0-9a-fA-F]{32}$/.test(hex);
}

/**
 * Which RDP names are set. Booleans only.
 * @param {Record<string, string | undefined> | NodeJS.ProcessEnv} env
 * @returns {{ username: boolean, password: boolean, domain: boolean }}
 */
export function windowsRdpNames(env) {
  return {
    username: isConfigured(env?.GUAC_RDP_USERNAME),
    password: isConfigured(env?.GUAC_RDP_PASSWORD),
    domain: isConfigured(env?.GUAC_RDP_DOMAIN),
  };
}

/**
 * Required names that are missing. Never a value.
 * @param {Record<string, string | undefined> | NodeJS.ProcessEnv} env
 * @returns {string[]}
 */
export function missingRdpCredentialNames(env) {
  const names = windowsRdpNames(env);
  /** @type {string[]} */
  const missing = [];
  if (!names.username) missing.push(USERNAME);
  if (!names.password) missing.push(PASSWORD);
  return missing;
}

/**
 * In-app error. Variable names only when revealNames is true.
 * @param {boolean} revealNames
 * @param {Record<string, string | undefined> | NodeJS.ProcessEnv} env
 */
export function windowsSigninMessage(revealNames, env) {
  if (!revealNames) return WINDOWS_SIGNIN_PUBLIC;
  const missing = missingRdpCredentialNames(env);
  const list = missing.length ? missing.join(" and ") : `${USERNAME} and ${PASSWORD}`;
  return `${WINDOWS_SIGNIN_PUBLIC} Set ${list}. ${DOMAIN} is optional.`;
}

/**
 * @param {Record<string, string | undefined> | NodeJS.ProcessEnv} env
 * @returns {{ ok: boolean, sso: boolean, detail: string }}
 */
export function windowsSigninCheck(env) {
  const sso = windowsJsonConfigured(env);
  if (!sso) {
    return { ok: true, sso: false, detail: "Automatic sign-in is off." };
  }
  const missing = missingRdpCredentialNames(env);
  if (!missing.length) {
    return { ok: true, sso: true, detail: "Windows sign-in is configured." };
  }
  return {
    ok: false,
    sso: true,
    detail: `Windows sign-in isn't configured. Set ${missing.join(" and ")}. SSO does not use the username or password stored on Guacamole database connection 1.`,
  };
}

function runningAsCli() {
  const entry = process.argv[1];
  if (!entry) return false;
  return fileURLToPath(import.meta.url) === resolve(entry);
}

if (runningAsCli()) {
  const result = windowsSigninCheck(process.env);
  if (!result.ok) {
    process.stderr.write(`${result.detail}\n`);
    process.exit(1);
  }
  if (result.sso) process.stdout.write(`${result.detail}\n`);
  process.exit(0);
}
