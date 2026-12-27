// @ts-check
/**
 * Pure decisions for scripts/deploy-record.mjs.
 * No database and no process.env, so tests can load it directly.
 */

const STEP_NAME = /^[a-z][a-z0-9_-]{0,32}$/;
const RESULTS = new Set(["running", "ok", "failed", "rolled_back"]);
const STEP_STATUS = new Set(["running", "ok", "failed", "skipped"]);
const LOG_CAP = 200_000;

/**
 * `YYYY-MM-DD HH:mm:ss` with an optional fraction and an optional Z or numeric
 * offset. A trailing zone name (EDT) does not match: that string is left alone
 * rather than guessed.
 */
const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:(Z)|([+-])(\d{2})(?::?(\d{2}))?)?$/i;

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function dateMs(value) {
  if (Object.prototype.toString.call(value) !== "[object Date]") return null;
  const ms = /** @type {Date} */ (value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * @param {number} ms
 * @returns {string}
 */
function formatUtcOffset(ms) {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString().replace(/Z$/, "+00:00");
}

/**
 * UTC timestamp with an explicit `+00:00` offset.
 *
 * A zone-less value is UTC. Postgres reads a zone-less timestamptz literal in
 * the session TimeZone, so `2026-10-22T16:24:00` on an America/New_York
 * session is stored four hours ahead of the instant it names (EDT is UTC-4).
 * `Z` is already UTC, and is rewritten to `+00:00` so the offset is visible.
 * An empty or unparseable value is `""` (the caller stores null).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function utcTimestamp(value) {
  const fromDate = dateMs(value);
  if (fromDate != null) return formatUtcOffset(fromDate);
  const text = String(value ?? "").trim();
  if (!text) return "";
  const match = TIMESTAMP_RE.exec(text);
  if (!match) return "";
  const fraction = match[7] ? (match[7] + "000").slice(0, 3) : "000";
  let utc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    Number(fraction),
  );
  if (!Number.isFinite(utc)) return "";
  if (match[9]) {
    const sign = match[9] === "-" ? -1 : 1;
    const minutes = Number(match[10]) * 60 + Number(match[11] || 0);
    utc -= sign * minutes * 60_000;
  }
  return formatUtcOffset(utc);
}

/**
 * Absolute instant as `YYYY-MM-DDTHH:mm:ss.sssZ`.
 * Zone-less text is UTC, same rule as {@link utcTimestamp}. A Date is already
 * an absolute instant. null when the value is empty or not a timestamp.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
export function instantIso(value) {
  const fromDate = dateMs(value);
  if (fromDate != null) return new Date(fromDate).toISOString();
  const text = utcTimestamp(value);
  return text ? text.replace("+00:00", "Z") : null;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeActor(raw) {
  const text = String(raw ?? "")
    .trim()
    .replace(/[^A-Za-z0-9._@+-]/g, "");
  return text.slice(0, 64);
}

/**
 * @param {unknown} explicit
 * @param {unknown} hostname
 * @returns {string}
 */
export function environmentName(explicit, hostname) {
  const named = String(explicit ?? "")
    .trim()
    .toLowerCase();
  if (named === "prod" || named === "production") return "production";
  if (named === "stage" || named === "staging") return "staging";
  if (named) return named.slice(0, 32).replace(/[^a-z0-9_-]/g, "") || "unknown";
  const host = String(hostname ?? "")
    .trim()
    .toLowerCase();
  if (host.includes("staging")) return "staging";
  if (host === "crok-app" || host.includes("prod")) return "production";
  return (host || "unknown").slice(0, 64);
}

/**
 * Who the history row should name, and whether this was the SSH gate or a person at the keyboard.
 * The gate path trusts the actor baked into the signed package. A manual update trusts the sudo user.
 * @param {{ via?: unknown, sudoUser?: unknown, builtBy?: unknown }} input
 * @returns {{ startedBy: string, source: string }}
 */
export function resolveStarter(input) {
  const built = sanitizeActor(input.builtBy);
  const sudo = sanitizeActor(input.sudoUser);
  if (String(input.via ?? "") === "gate") {
    return { startedBy: built || sudo || "crokdeploy", source: "github" };
  }
  return { startedBy: sudo || built || "manual", source: "manual" };
}

/**
 * @param {unknown} text
 * @returns {{
 *   sha: string,
 *   shortSha: string,
 *   buildTime: string,
 *   version: string,
 *   builtBy: string,
 *   source: string,
 *   ref: string,
 *   commits: { sha: string, subject: string, at: string, author: string }[],
 * }}
 */
export function parseBuildInfo(text) {
  const empty = {
    sha: "",
    shortSha: "",
    buildTime: "",
    version: "",
    builtBy: "",
    source: "",
    ref: "",
    commits: /** @type {{ sha: string, subject: string, at: string, author: string }[]} */ ([]),
  };
  if (!text || typeof text !== "string") return empty;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return empty;
  }
  if (!raw || typeof raw !== "object") return empty;
  const sha =
    typeof raw.sha === "string" && /^[0-9a-f]{7,40}$/i.test(raw.sha) ? raw.sha.toLowerCase() : "";
  const commits = [];
  if (Array.isArray(raw.commits)) {
    for (const item of raw.commits) {
      if (!item || typeof item !== "object") continue;
      const csha =
        typeof item.sha === "string" && /^[0-9a-f]{7,40}$/i.test(item.sha)
          ? item.sha.toLowerCase()
          : "";
      if (!csha) continue;
      commits.push({
        sha: csha,
        subject: String(item.subject ?? "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 200),
        at: utcTimestamp(item.at),
        author: sanitizeActor(item.author).slice(0, 80),
      });
      if (commits.length >= 40) break;
    }
  }
  return {
    sha,
    shortSha: sha ? sha.slice(0, 7) : "",
    buildTime: utcTimestamp(raw.buildTime),
    version: typeof raw.version === "string" ? raw.version.slice(0, 120) : "",
    builtBy: sanitizeActor(raw.builtBy),
    source: typeof raw.source === "string" ? raw.source.slice(0, 32) : "",
    ref:
      typeof raw.ref === "string" && /^https:\/\/github\.com\/passive-aggressive-solutions\/crok\//.test(raw.ref)
        ? raw.ref.slice(0, 300)
        : "",
    commits,
  };
}

/**
 * @param {unknown} name
 * @returns {string}
 */
export function stepName(name) {
  const text = String(name ?? "")
    .trim()
    .toLowerCase();
  return STEP_NAME.test(text) ? text : "";
}

/**
 * @param {unknown} result
 * @returns {string}
 */
export function deployResult(result) {
  const text = String(result ?? "")
    .trim()
    .toLowerCase();
  return RESULTS.has(text) ? text : "";
}

/**
 * A real start or end time for a step recorded after the fact (--started-at, --finished-at).
 * Same reading as {@link utcTimestamp}: zone-less is UTC. Empty, unparseable, and a time more than a
 * minute ahead of nowMs are "", and the caller then stores now().
 * @param {unknown} value
 * @param {number} [nowMs]
 * @returns {string}
 */
export function stepInstant(value, nowMs = Date.now()) {
  const text = utcTimestamp(value);
  if (!text) return "";
  const ms = Date.parse(text);
  if (!Number.isFinite(ms) || ms > nowMs + 60_000) return "";
  return text;
}

/**
 * @param {unknown} status
 * @returns {string}
 */
export function stepStatus(status) {
  const text = String(status ?? "")
    .trim()
    .toLowerCase();
  // crok update says "start" when a step begins. The row stores "running".
  if (text === "start") return "running";
  return STEP_STATUS.has(text) ? text : "";
}

/**
 * @param {unknown} id
 * @returns {string}
 */
export function deployId(id) {
  const text = String(id ?? "").trim();
  return /^[1-9][0-9]{0,17}$/.test(text) ? text : "";
}

/**
 * @param {string} existing
 * @param {string} addition
 * @returns {string}
 */
export function appendLog(existing, addition) {
  const next = `${existing || ""}${addition || ""}`;
  if (next.length <= LOG_CAP) return next;
  return next.slice(next.length - LOG_CAP);
}

/**
 * A package-install note must not duplicate a deploy crok update is already writing.
 * @param {boolean} runningForSha
 * @param {string} sha
 * @returns {boolean}
 */
export function shouldSkipNote(runningForSha, sha) {
  if (!sha) return true;
  return runningForSha;
}
