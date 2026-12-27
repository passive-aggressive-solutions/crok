/**
 * Office signer reachability for crok doctor, Diagnostics, and a warning after crok update.
 * crok doctor exits 1 when this fails. crok update prints the failure and still exits 0.
 * GET {origin}/healthcheck must be 200.
 * GET {origin}/crok/session must answer. 401, 403, and 405 count as up.
 * 502, 503, 504, and a connection failure mean the office container is down, which happens
 * when tank/crok-cubby on node2 is still locked after a reboot.
 * The origin is VITE_ONLYOFFICE_URL from the config registry, or the same
 * public default the browser uses when that name is unset. No credentials.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_VARS, isConfigured } from "./config-registry.mjs";

export const OFFICE_URL_NAME = "VITE_ONLYOFFICE_URL";
export const OFFICE_PUBLIC_DEFAULT = "https://office.crok.us.com";
const GATEWAY_DOWN = new Set([502, 503, 504]);

/**
 * @typedef {{ ok: boolean, detail: string }} OfficeHealth
 * @typedef {{ ok: true, origin: string } | { ok: false, origin: "", detail: string }} OfficeOrigin
 * @typedef {{ status?: number, body?: { cancel?: () => Promise<void> | void } | null }} OfficeProbeResponse
 * @typedef {(url: string, init?: RequestInit) => Promise<OfficeProbeResponse>} OfficeProbeFetch
 */

/**
 * @param {number | null | undefined} status
 * @returns {number | null}
 */
export function normalizeHttpStatus(status) {
  if (typeof status !== "number" || !Number.isInteger(status)) return null;
  if (status < 100 || status > 599) return null;
  return status;
}

/**
 * The signer answered. Auth required (401/403) and method not allowed (405) are up.
 * 502, 503, 504 and a missing status are not.
 * @param {number | null | undefined} status
 */
export function officeSessionReachable(status) {
  const code = normalizeHttpStatus(status);
  if (code == null) return false;
  return !GATEWAY_DOWN.has(code);
}

/**
 * @param {{ health: number | null | undefined, session: number | null | undefined }} probe
 * @returns {OfficeHealth}
 */
export function classifyOfficeHealth(probe) {
  const health = normalizeHttpStatus(probe.health);
  const session = normalizeHttpStatus(probe.session);
  const healthOk = health === 200;
  const sessionOk = officeSessionReachable(probe.session);
  if (healthOk && sessionOk) {
    return {
      ok: true,
      detail: `Office signer on the office container is reachable (healthcheck ${health}, session ${session}).`,
    };
  }
  const parts = [];
  if (!healthOk) parts.push(health == null ? "healthcheck connection failed" : `healthcheck returned ${health}`);
  if (!sessionOk) parts.push(session == null ? "session connection failed" : `session returned ${session}`);
  return {
    ok: false,
    detail: `Office signer on the office container is unreachable (${parts.join("; ")}). Unlock and mount tank/crok-cubby on node2, then restart the office container.`,
  };
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {OfficeOrigin}
 */
export function officePublicOrigin(env) {
  const row = CONFIG_VARS.find((v) => v.name === OFFICE_URL_NAME);
  if (!row) {
    return {
      ok: false,
      origin: "",
      detail:
        "Office signer on the office container was not checked (VITE_ONLYOFFICE_URL is not in the config registry). Unlock and mount tank/crok-cubby on node2, then restart the office container.",
    };
  }
  const raw = isConfigured(env?.[OFFICE_URL_NAME]) ? String(env[OFFICE_URL_NAME]).trim() : OFFICE_PUBLIC_DEFAULT;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return {
      ok: false,
      origin: "",
      detail:
        "Office signer on the office container was not checked (VITE_ONLYOFFICE_URL is not a usable URL). Unlock and mount tank/crok-cubby on node2, then restart the office container.",
    };
  }
  const badProtocol = url.protocol !== "https:" && url.protocol !== "http:";
  if (url.username || url.password || badProtocol || !url.hostname) {
    return {
      ok: false,
      origin: "",
      detail:
        "Office signer on the office container was not checked (VITE_ONLYOFFICE_URL must be http or https with no username or password). Unlock and mount tank/crok-cubby on node2, then restart the office container.",
    };
  }
  return { ok: true, origin: url.origin };
}

/**
 * @param {string} origin
 */
export function officeProbeUrls(origin) {
  const base = String(origin).replace(/\/$/, "");
  return { health: `${base}/healthcheck`, session: `${base}/crok/session` };
}

/**
 * @param {string} url
 * @param {OfficeProbeFetch} fetchImpl
 * @param {number} timeoutMs
 * @returns {Promise<number | null>}
 */
export async function readOfficeStatus(url, fetchImpl, timeoutMs) {
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: { accept: "*/*" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    try {
      await res.body?.cancel?.();
    } catch {
      /* status is enough */
    }
    return normalizeHttpStatus(res?.status);
  } catch {
    return null;
  }
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {OfficeProbeFetch} [fetchImpl]
 * @param {number} [timeoutMs]
 * @returns {Promise<OfficeHealth>}
 */
export async function probeOfficeHealth(env, fetchImpl = globalThis.fetch, timeoutMs = 5000) {
  const origin = officePublicOrigin(env);
  if (!origin.ok) return { ok: false, detail: origin.detail };
  const urls = officeProbeUrls(origin.origin);
  const [health, session] = await Promise.all([
    readOfficeStatus(urls.health, fetchImpl, timeoutMs),
    readOfficeStatus(urls.session, fetchImpl, timeoutMs),
  ]);
  return classifyOfficeHealth({ health, session });
}

function runningAsCli() {
  const entry = process.argv[1];
  if (!entry) return false;
  return fileURLToPath(import.meta.url) === resolve(entry);
}

if (runningAsCli()) {
  probeOfficeHealth(process.env)
    .then((result) => {
      const stream = result.ok ? process.stdout : process.stderr;
      stream.write(`${result.detail}\n`);
      process.exit(result.ok ? 0 : 1);
    })
    .catch(() => {
      process.stderr.write(
        "Office signer on the office container is unreachable (healthcheck connection failed). Unlock and mount tank/crok-cubby on node2, then restart the office container.\n",
      );
      process.exit(1);
    });
}
