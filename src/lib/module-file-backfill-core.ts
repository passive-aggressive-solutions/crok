import { moduleForDiskKey, moduleSavesFiles } from "./module-files.ts";
import { copyVerified, sha256Hex } from "./module-volume-core.ts";

/**
 * Move bytes that still sit in the database or on the app host disk onto the
 * module volume. Idempotent: a second run skips rows that already verified.
 * The source is deleted only after a read-back checksum matches.
 * Dry run writes nothing and deletes nothing.
 */

export type BackfillItem = {
  source: string;
  sourceKey: string;
  moduleId: string;
  shopId: string;
  /** Bytes still at the source. Null when the source was already cleared. */
  bytes: Buffer | null;
  /** Attachment-dir file name, when a disk copy exists. */
  diskName: string | null;
  /** Object id already recorded on the row, if a previous copy finished. */
  volumeKey: string | null;
  /** When set, the item is reported and left untouched. */
  hold?: string | null;
  /** AI rows are readable only as this user. Other sources leave it blank. */
  userId?: string;
};

export type BackfillDisk = {
  read(name: string): Buffer | null;
  unlink(name: string): void;
};

export type BackfillPut = {
  put(moduleId: string, shopId: string, id: string, bytes: Buffer): Promise<{ volumeId: number }>;
  get(moduleId: string, shopId: string, volumeId: number, id: string): Promise<Buffer | null>;
};

export type BackfillAction = {
  source: string;
  sourceKey: string;
  moduleId: string;
  action: "move" | "skip" | "fail";
  detail: string;
};

export type BackfillCommit = {
  source: string;
  sourceKey: string;
  moduleId: string;
  shopId: string;
  volumeId: number;
  volumeKey: string;
  sha256: string;
  diskName: string | null;
  userId?: string;
};

export type BackfillReport = {
  dryRun: boolean;
  moved: number;
  skipped: number;
  failed: number;
  errors: string[];
  actions: BackfillAction[];
  commits: BackfillCommit[];
};

export function stableObjectId(source: string, sourceKey: string): string {
  const raw = `${source}${sourceKey}`.replace(/[^a-zA-Z0-9]/g, "");
  const padded = (raw + "volumekey").slice(0, 32);
  return padded.length >= 8 ? padded : `${padded}00000000`.slice(0, 8);
}

/** A disk name the app itself wrote, or null when the name is not one of those prefixes. */
export function diskItemModule(name: string): "estimate" | "expense" | null {
  return moduleForDiskKey(name);
}

export function diskBelongsToRow(diskName: string, claimed: ReadonlySet<string>): boolean {
  const base = diskName.split(/[/\\]/).pop() ?? diskName;
  return claimed.has(base);
}

export async function runBackfill(
  items: readonly BackfillItem[],
  opts: { dryRun: boolean; host: BackfillPut; disk?: BackfillDisk; knownVolumeId?: (moduleId: string) => Promise<number> },
): Promise<BackfillReport> {
  const report: BackfillReport = { dryRun: opts.dryRun, moved: 0, skipped: 0, failed: 0, errors: [], actions: [], commits: [] };
  for (const item of items) {
    const label = `${item.source} ${item.sourceKey}`;
    try {
      if (item.hold) {
        report.skipped += 1;
        report.actions.push({ source: item.source, sourceKey: item.sourceKey, moduleId: item.moduleId, action: "skip", detail: item.hold });
        continue;
      }
      if (!moduleSavesFiles(item.moduleId)) {
        report.failed += 1;
        report.errors.push(`${label}: ${item.moduleId} is not a file module`);
        report.actions.push({ source: item.source, sourceKey: item.sourceKey, moduleId: item.moduleId, action: "fail", detail: "not a file module" });
        continue;
      }
      const shopId = item.shopId.trim();
      if (!shopId) {
        report.failed += 1;
        report.errors.push(`${label}: no shop`);
        report.actions.push({ source: item.source, sourceKey: item.sourceKey, moduleId: item.moduleId, action: "fail", detail: "no shop" });
        continue;
      }
      let bytes = item.bytes;
      if ((!bytes || bytes.length === 0) && item.diskName && opts.disk) bytes = opts.disk.read(item.diskName);
      if (!bytes || bytes.length === 0) {
        report.skipped += 1;
        report.actions.push({
          source: item.source,
          sourceKey: item.sourceKey,
          moduleId: item.moduleId,
          action: "skip",
          detail: item.volumeKey ? "already on the volume" : "no bytes",
        });
        continue;
      }
      const id = item.volumeKey || stableObjectId(item.source, item.sourceKey);
      if (opts.dryRun) {
        if (opts.knownVolumeId) await opts.knownVolumeId(item.moduleId);
        report.moved += 1;
        report.actions.push({ source: item.source, sourceKey: item.sourceKey, moduleId: item.moduleId, action: "move", detail: `dry run ${bytes.length} bytes` });
        continue;
      }
      let volumeId = 0;
      const existing = item.volumeKey ? await opts.host.get(item.moduleId, shopId, 0, id) : null;
      if (existing && copyVerified(bytes, existing)) {
        volumeId = (await opts.knownVolumeId?.(item.moduleId)) ?? 0;
      } else {
        const put = await opts.host.put(item.moduleId, shopId, id, bytes);
        volumeId = put.volumeId;
        const back = await opts.host.get(item.moduleId, shopId, volumeId, id);
        if (!copyVerified(bytes, back)) {
          throw new Error("Read-back did not match. The source was left in place.");
        }
      }
      const sha = sha256Hex(bytes);
      report.commits.push({
        source: item.source,
        sourceKey: item.sourceKey,
        moduleId: item.moduleId,
        shopId,
        volumeId,
        volumeKey: id,
        sha256: sha,
        diskName: item.diskName,
        userId: item.userId,
      });
      report.moved += 1;
      report.actions.push({ source: item.source, sourceKey: item.sourceKey, moduleId: item.moduleId, action: "move", detail: sha });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      report.failed += 1;
      report.errors.push(`${label}: ${message}`.slice(0, 400));
      report.actions.push({ source: item.source, sourceKey: item.sourceKey, moduleId: item.moduleId, action: "fail", detail: message.slice(0, 300) });
    }
  }
  return report;
}

