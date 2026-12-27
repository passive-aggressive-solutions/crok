/**
 * Every file-saving module needs an adopted or ready volume.
 * Knox drops and Vault share the Sandbox module.
 * Pure: no database and no secrets.
 */

export const FILE_VOLUME_MODULES = [
  { moduleId: "job", label: "Job", datasetName: "jobs-files" },
  { moduleId: "estimate", label: "Estimate", datasetName: "estimate-files" },
  { moduleId: "expense", label: "Expense", datasetName: "expense-files" },
  { moduleId: "local-ai", label: "Local AI", datasetName: "ai-files" },
  { moduleId: "recruit", label: "Recruit", datasetName: "recruit-files" },
  {
    moduleId: "storage",
    label: "Sandbox",
    datasetName: "storage-files",
    features: ["Knox drops", "Vault"],
  },
  { moduleId: "software", label: "Software", datasetName: "software-files" },
  { moduleId: "chat", label: "Chat", datasetName: "chat-files" },
  { moduleId: "engineering", label: "CROK Vault", datasetName: "engineering-files" },
];

const WRITABLE = new Set(["adopted", "ready"]);
const PROD_PREFIX = "knox/crok";
const STAGING_PREFIX = "knox/crok-staging";

/**
 * @param {Record<string, string | undefined>} [env]
 */
function installPrefix(env = {}) {
  const name = String(env.CROK_ENVIRONMENT ?? "").trim().toLowerCase();
  return name === "staging" ? STAGING_PREFIX : PROD_PREFIX;
}

/**
 * knox/crok does not include knox/crok-staging.
 * @param {string} dataset
 * @param {string} prefix
 */
function datasetUnderInstall(dataset, prefix) {
  const ds = dataset.trim().replace(/\/+$/, "");
  const p = prefix.trim().replace(/\/+$/, "");
  if (!ds || !p) return false;
  if (ds.split("/").some((part) => part === "" || part === "." || part === "..")) return false;
  if (ds !== p && !ds.startsWith(`${p}/`)) return false;
  if (p === PROD_PREFIX && (ds === STAGING_PREFIX || ds.startsWith(`${STAGING_PREFIX}/`))) return false;
  return true;
}

/**
 * @param {{ datasetName: string }} mod
 * @param {Record<string, string | undefined>} [env]
 */
export function datasetForModule(mod, env = {}) {
  return `${installPrefix(env)}/${mod.datasetName}`;
}

/**
 * Rows are module mappings. An unmapped volume is not a row. Planned and retired do not count.
 * A knox dataset outside this install's prefix does not cover the module.
 * A row with no dataset still counts, so a status-only mapping stays covered.
 * @param {readonly { moduleId?: string | null, module_id?: string | null, status?: string, dataset?: string | null }[]} [rows]
 * @param {Record<string, string | undefined>} [env]
 */
export function missingFileVolumes(rows = [], env = {}) {
  const prefix = installPrefix(env);
  const covered = new Set();
  for (const row of rows ?? []) {
    const id = String(row.moduleId ?? row.module_id ?? "");
    const status = String(row.status ?? "");
    const dataset = String(row.dataset ?? "").trim();
    if (dataset.startsWith("knox/") && !datasetUnderInstall(dataset, prefix)) continue;
    if (id && WRITABLE.has(status)) covered.add(id);
  }
  return FILE_VOLUME_MODULES.filter((mod) => !covered.has(mod.moduleId)).map((mod) => ({
    ...mod,
    dataset: datasetForModule(mod, env),
  }));
}

/**
 * @param {readonly { label: string, dataset: string, features?: readonly string[] }[]} missing
 */
export function volumeCoverageWarning(missing) {
  if (!missing.length) return "";
  const lines = [
    "WARN  These file modules have no adopted or ready volume. Uploads are refused until an owner assigns one under Company Modules → Volumes.",
  ];
  for (const mod of missing) {
    const who = mod.features?.length ? `${mod.label} (${mod.features.join(", ")})` : mod.label;
    lines.push(`  ${who}  ${mod.dataset}`);
  }
  return lines.join("\n");
}
