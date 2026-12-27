/**
 * Sample and demo shop seeders stay off unless a development database asks.
 * Production and staging refuse even when the flag is set.
 * The industry-demo wipe is a different path and does not use this gate.
 */

const PROD_MARKS = new Set(["prod", "production"]);
const STAGING_MARKS = new Set(["staging"]);
const CLOSED_HOSTS = new Set(["crok.us.com", "estimate.crok.us.com", "staging.crok.us.com"]);

/** Passed by development tests that still exercise the loader. */
export const SAMPLE_SEED_DEV_ENV = { CROK_ALLOW_SAMPLE_SEED: "1" };

function mark(value) {
  return String(value ?? "").trim().toLowerCase();
}

function hostOf(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Empty string means the seeder may run. Any other string is the refusal.
 * @param {Record<string, string | undefined>} env
 */
export function sampleSeedRefusal(env) {
  const environment = mark(env.CROK_ENVIRONMENT);
  const deploy = mark(env.CROK_DEPLOY_ENV);
  const hosts = [hostOf(env.CROK_PUBLIC_URL), hostOf(env.BETTER_AUTH_URL)];
  const closed =
    PROD_MARKS.has(environment) ||
    PROD_MARKS.has(deploy) ||
    STAGING_MARKS.has(environment) ||
    STAGING_MARKS.has(deploy) ||
    hosts.some((host) => CLOSED_HOSTS.has(host));
  if (closed) {
    return "Sample shops are not loaded on production or staging.";
  }
  if (String(env.CROK_ALLOW_SAMPLE_SEED ?? "").trim() !== "1") {
    return "Sample seed is off. Set CROK_ALLOW_SAMPLE_SEED=1 on a development database only.";
  }
  return "";
}
