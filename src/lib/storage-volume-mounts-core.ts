/**
 * Host-namespace mount checks for the volume agent.
 * A dataset create is not done until `zfs get mounted` is yes and findmnt sees the mountpoint.
 * knox/crok/*-files datasets that are canmount=on and not mounted are flagged for an owner-requested `zfs mount`.
 */

export const FILES_DATASET_RE = /^knox\/crok\/[a-z0-9][a-z0-9-]{0,40}-files$/;

export function isFilesDataset(dataset: string): boolean {
  // `$` in JavaScript matches before a trailing newline. Require the whole string.
  const match = FILES_DATASET_RE.exec(dataset);
  return match !== null && match[0].length === dataset.length;
}

/** What the doctor should do with one dataset's canmount and mounted properties. */
export function mountAction(canmount: string, mounted: string): "ok" | "skip" | "mount" {
  if (canmount !== "on") return "skip";
  if (mounted === "yes") return "ok";
  return "mount";
}

/** Null when the dataset is a real host mount. Otherwise the job error CROKPIT should show. */
export function mountFailureMessage(dataset: string, mounted: string, mountpoint: string, findmntOk: boolean): string | null {
  if (mounted !== "yes") {
    const shown = mounted || "unknown";
    return `${dataset} is not mounted on the host (zfs mounted=${shown}). Refusing to mark the job done.`;
  }
  if (!findmntOk) {
    const where = mountpoint || "its mountpoint";
    return `${dataset} is not a mount at ${where} (findmnt). Refusing to mark the job done.`;
  }
  return null;
}

export function mountRequestSentence(dataset: string): string {
  return `Mount request for ${dataset}.`;
}

export function mountedSentence(dataset: string): string {
  return `Mounted ${dataset} on the host.`;
}

export function unmountedSentence(dataset: string): string {
  return `Not mounted ${dataset} on the host.`;
}

export function mountFailedSentence(dataset: string, reason: string): string {
  const clean = reason.replace(/[\u0000-\u001f]/g, " ").slice(0, 240);
  return `Mount failed ${dataset} on the host: ${clean}.`;
}

export type MountNote = { userId: string; sentence: string };

export type MountSentenceKind = "request" | "mounted" | "unmounted" | "failed";

export function parseMountSentence(sentence: string): { dataset: string; kind: MountSentenceKind } | null {
  const request = sentence.match(/^Mount request for (knox\/crok\/[a-z0-9][a-z0-9-]{0,40}-files)\.$/);
  if (request) return { dataset: request[1], kind: "request" };
  const mounted = sentence.match(/^Mounted (knox\/crok\/[a-z0-9][a-z0-9-]{0,40}-files) on the host\.$/);
  if (mounted) return { dataset: mounted[1], kind: "mounted" };
  const unmounted = sentence.match(/^Not mounted (knox\/crok\/[a-z0-9][a-z0-9-]{0,40}-files) on the host\.$/);
  if (unmounted) return { dataset: unmounted[1], kind: "unmounted" };
  const failed = sentence.match(/^Mount failed (knox\/crok\/[a-z0-9][a-z0-9-]{0,40}-files) on the host: /);
  if (failed) return { dataset: failed[1], kind: "failed" };
  return null;
}

/**
 * Newest line per dataset wins. A request counts only when its user id is an owner.
 * The same sentence from anyone else is not a request. A newer mounted or failed line clears it.
 */
export function pendingMounts(notesNewestFirst: readonly MountNote[], ownerIds: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const note of notesNewestFirst) {
    const parsed = parseMountSentence(note.sentence);
    if (!parsed || parsed.kind === "unmounted" || seen.has(parsed.dataset)) continue;
    if (parsed.kind === "request" && !ownerIds.has(note.userId)) continue;
    seen.add(parsed.dataset);
    if (parsed.kind === "request") out.push(parsed.dataset);
  }
  return out;
}

/** Datasets whose newest health line says they are not mounted, or a mount attempt failed. */
export function unmountedDatasets(notesNewestFirst: readonly MountNote[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const note of notesNewestFirst) {
    const parsed = parseMountSentence(note.sentence);
    if (!parsed || parsed.kind === "request" || seen.has(parsed.dataset)) continue;
    seen.add(parsed.dataset);
    if (parsed.kind === "unmounted" || parsed.kind === "failed") out.push(parsed.dataset);
  }
  return out;
}

/** Newest health line for one dataset, ignoring mount requests. */
export function newestHealthSentence(notesNewestFirst: readonly MountNote[], dataset: string): string | null {
  for (const note of notesNewestFirst) {
    const parsed = parseMountSentence(note.sentence);
    if (!parsed || parsed.dataset !== dataset || parsed.kind === "request") continue;
    return note.sentence;
  }
  return null;
}

/** Newest line for one dataset, including a mount request. */
export function newestMountSentence(notesNewestFirst: readonly MountNote[], dataset: string): string | null {
  for (const note of notesNewestFirst) {
    const parsed = parseMountSentence(note.sentence);
    if (!parsed || parsed.dataset !== dataset) continue;
    return note.sentence;
  }
  return null;
}

export function mountSentenceFor(row: MountReportRow): string {
  if (row.ok) return mountedSentence(row.dataset);
  if (row.attempted) return mountFailedSentence(row.dataset, row.message);
  return unmountedSentence(row.dataset);
}

/**
 * False when this poll would repeat the line already at the top.
 * A real attempt (attempted) is compared with the newest line, including a Mount request,
 * so a click after "Mounted" or after the same failure still writes a row and the request clears.
 * The agent is only asked again when a request is still pending, so one identical failure stops the retries
 * until the owner clicks again. An unattempted "not mounted" poll still ignores requests and does not log twice.
 */
export function mountReportIsNew(notesNewestFirst: readonly MountNote[], row: MountReportRow): boolean {
  const sentence = mountSentenceFor(row);
  if (row.attempted) return newestMountSentence(notesNewestFirst, row.dataset) !== sentence;
  return newestHealthSentence(notesNewestFirst, row.dataset) !== sentence;
}

export type MountReportRow = { dataset: string; ok: boolean; attempted: boolean; message: string };

export function parseMountReport(body: unknown): MountReportRow[] {
  if (!body || typeof body !== "object" || !("mounts" in body)) throw new Error("invalid report");
  const rows = (body as { mounts?: unknown }).mounts;
  if (!Array.isArray(rows) || rows.length > 100) throw new Error("invalid report");
  return rows.map((row) => {
    if (!row || typeof row !== "object") throw new Error("invalid report");
    const dataset = String((row as { dataset?: unknown }).dataset ?? "");
    if (!isFilesDataset(dataset)) throw new Error("invalid report");
    const ok = (row as { ok?: unknown }).ok;
    const attempted = (row as { attempted?: unknown }).attempted;
    if (typeof ok !== "boolean" || typeof attempted !== "boolean") throw new Error("invalid report");
    const message = String((row as { message?: unknown }).message ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, 400);
    return { dataset, ok, attempted, message };
  });
}
