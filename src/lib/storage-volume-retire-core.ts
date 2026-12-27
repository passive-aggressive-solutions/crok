/**
 * Retire a volume record. Status only: no zfs destroy, no file delete.
 * `storage_volume.status` is plain text and already includes `retired`.
 */

export const RETIRED_STATUS = "retired";

/** Live statuses a retire log can restore. `retired` is not one of them. */
export const RESTORABLE_STATUSES = ["planned", "adopted", "provisioning", "ready", "error"] as const;
export type RestorableStatus = (typeof RESTORABLE_STATUSES)[number];

/** Job files copied onto the files host live on this dataset until a row names a volume_id. */
export const JOBS_FILES_DATASET = "knox/crok/jobs-files";

export type VolumeHold = { detail: string };

export function isRetiredStatus(status: string): boolean {
  return status === RETIRED_STATUS;
}

/** Assign pickers and the live volume list. A retired record is not offered. */
export function withoutRetired<T extends { status: string }>(volumes: readonly T[]): T[] {
  return volumes.filter((v) => !isRetiredStatus(v.status));
}

export function retireRefusal(holds: readonly VolumeHold[]): string | null {
  if (!holds.length) return null;
  return `Cannot retire this volume. ${holds.map((h) => h.detail).join(" ")} Nothing was changed.`;
}

export function datasetStaysWarning(dataset: string): string {
  const name = dataset.trim() || "the dataset";
  return `This only retires the CROK record. ${name} is not destroyed. If that dataset is still on the host, infra has to remove it.`;
}

export function pluralCount(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

function cleanReason(reason: string): string {
  return reason.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);
}

export function retireSentence(name: string, dataset: string, was: string, reason: string): string {
  const why = cleanReason(reason);
  if (!why) throw new Error("Say why this record is being retired.");
  if (!RESTORABLE_STATUSES.includes(was as RestorableStatus)) throw new Error("That volume is already retired.");
  return `Retired volume ${name} (${dataset}). It was ${was}. Reason: ${why}.`;
}

export function restoreSentence(name: string, dataset: string, status: string): string {
  return `Restored volume ${name} (${dataset}) to ${status}.`;
}

/** Previous status from the newest retire sentence for this volume, or null. */
export function statusBeforeRetire(sentence: string, name: string, dataset: string): RestorableStatus | null {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = sentence.match(
    new RegExp(
      `^Retired volume ${esc(name)} \\(${esc(dataset)}\\)\\. It was (${RESTORABLE_STATUSES.join("|")})\\.`,
    ),
  );
  return match ? (match[1] as RestorableStatus) : null;
}
