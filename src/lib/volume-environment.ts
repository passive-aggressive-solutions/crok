/**
 * Prod and staging file datasets do not share a prefix.
 * Prod stays knox/crok/<module>-files. Staging is knox/crok-staging/<module>-files.
 * CROK_ENVIRONMENT and CROK_DATASET_PREFIX are read from the environment, not from a request.
 */

export const PROD_DATASET_PREFIX = "knox/crok";
export const STAGING_DATASET_PREFIX = "knox/crok-staging";

const LEAF_RE = /^[a-z0-9][a-z0-9-]{0,40}-files$/;

export type VolumeEnvironment = {
  environment: "prod" | "staging";
  prefix: string;
  /** False when the name and prefix disagree, or the name is not prod or staging. */
  ok: boolean;
  detail: string;
};

function clean(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function expectedPrefix(environment: "prod" | "staging"): string {
  return environment === "staging" ? STAGING_DATASET_PREFIX : PROD_DATASET_PREFIX;
}

/** What this install may use. Unset names mean production and knox/crok. */
export function readVolumeEnvironment(env: Record<string, string | undefined> = process.env): VolumeEnvironment {
  const nameRaw = (env.CROK_ENVIRONMENT ?? "").trim().toLowerCase();
  const prefixRaw = clean(env.CROK_DATASET_PREFIX ?? "");
  if (nameRaw && nameRaw !== "prod" && nameRaw !== "staging") {
    return {
      environment: "prod",
      prefix: prefixRaw || PROD_DATASET_PREFIX,
      ok: false,
      detail: "CROK_ENVIRONMENT must be prod or staging. Volume writes are refused.",
    };
  }
  const environment = (nameRaw || "prod") as "prod" | "staging";
  const expected = expectedPrefix(environment);
  const prefix = prefixRaw || expected;
  if (prefix !== expected) {
    return {
      environment,
      prefix,
      ok: false,
      detail: "This install's environment and dataset prefix do not match. Volume writes are refused.",
    };
  }
  return { environment, prefix, ok: true, detail: "" };
}

/**
 * True when dataset is the prefix or a child of it.
 * knox/crok does not include knox/crok-staging.
 */
export function datasetUnderPrefix(dataset: string, prefix: string): boolean {
  const ds = clean(dataset);
  const p = clean(prefix);
  if (!ds || !p) return false;
  if (ds.split("/").some((part) => part === "" || part === "." || part === "..")) return false;
  if (p.split("/").some((part) => part === "" || part === "." || part === "..")) return false;
  if (ds !== p && !ds.startsWith(`${p}/`)) return false;
  if (p === PROD_DATASET_PREFIX && (ds === STAGING_DATASET_PREFIX || ds.startsWith(`${STAGING_DATASET_PREFIX}/`))) return false;
  return true;
}

/** A module file dataset is exactly one `<leaf>-files` under this install's prefix. */
export function moduleDatasetAllowed(dataset: string, env: VolumeEnvironment): boolean {
  if (!env.ok) return false;
  const ds = clean(dataset);
  if (!datasetUnderPrefix(ds, env.prefix)) return false;
  const rest = ds.slice(env.prefix.length + 1);
  return LEAF_RE.test(rest);
}

/** Knox file datasets must match the install. Other pools (tank databases) stay as they are. */
export function datasetFitsInstall(dataset: string, env: VolumeEnvironment): boolean {
  const ds = clean(dataset);
  if (!ds.startsWith("knox/")) return env.ok;
  return moduleDatasetAllowed(ds, env);
}

export function environmentLabel(env: VolumeEnvironment): string {
  return env.environment === "staging" ? "Staging" : "Production";
}

export function environmentLine(env: VolumeEnvironment): string {
  const label = environmentLabel(env);
  return `${label} · file datasets use ${env.prefix}/<module>-files`;
}

/** Doctor text. Null when the install and its knox datasets agree. */
export function prefixDoctorMessage(
  env: VolumeEnvironment,
  volumes: readonly { dataset: string }[],
): string | null {
  if (!env.ok) return env.detail;
  const bad = volumes.map((v) => clean(v.dataset)).filter((ds) => ds.startsWith("knox/") && !moduleDatasetAllowed(ds, env));
  if (!bad.length) return null;
  const shown = bad.slice(0, 6).join(", ");
  const more = bad.length > 6 ? ` and ${bad.length - 6} more` : "";
  return `These volume records are outside ${env.prefix}: ${shown}${more}. They are hidden from Assign volume and cannot take a new file.`;
}

export function prefixRefusal(dataset: string, env: VolumeEnvironment): string {
  if (!env.ok) return env.detail;
  return `${dataset} is outside ${env.prefix}. This ${environmentLabel(env).toLowerCase()} install only records ${env.prefix}/<module>-files. Nothing was saved.`;
}
