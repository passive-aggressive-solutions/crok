/**
 * Drawing preview and read-only compare.
 * DWG bytes are converted by the separate dwg2dxf process and cached on the volume.
 * A file over the browser cap is described and not sent.
 * Compare does not merge or write a drawing.
 */
import { createHash } from "node:crypto";
import type { Sql } from "../db.ts";
import { getModuleFile } from "../module-volume.ts";
import { changedOnly, diffDxf, type EntityDiff } from "./dxf-diff.ts";
import { convertDwgToDxf, CONVERT_MAX_INPUT, type ConvertResult } from "./dwg-convert.ts";
import { acceptDwgHeader, dwgVersionSupported, looksLikeDxf, vaultKind, type VaultKind } from "./dwg-header.ts";
import { assertEngineeringOpen, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { logPreviewReason, PREVIEW_BROWSER_MAX, PREVIEW_MESSAGE, type PreviewReason } from "./preview-limits.ts";
import { canViewDrawings } from "./roles.ts";
import { checkedOutByLabel, loadShopPersonNames } from "./shop-person.ts";
import { acceptDrawingBytes, type VaultActor } from "./store.ts";
import { readVolumeShop } from "./volume-shop.ts";

export { PREVIEW_BROWSER_MAX, PREVIEW_MESSAGE, PREVIEW_UNAVAILABLE } from "./preview-limits.ts";
export type { PreviewReason } from "./preview-limits.ts";
export const PREVIEW_CONVERT_MAX = CONVERT_MAX_INPUT;

export type PreviewMeta = {
  drawingId: string;
  revisionId: string;
  filename: string;
  size: number;
  kind: VaultKind;
  drawingNumber: string;
  jobNumber: string;
  checkedOutBy: string | null;
  checkedOutByName?: string | null;
};

export type PreviewResult = PreviewMeta & {
  available: boolean;
  message: string;
  /** `file` is a plain file card (name, type, size, revision, download). There is no body. */
  media?: "dxf" | "pdf" | "image" | "file";
  bodyBase64?: string;
  /** The drawing's current revision label when this is the newest revision. Otherwise empty. */
  revisionLabel?: string;
};

export type CompareResult = {
  available: boolean;
  message: string;
  left: PreviewMeta;
  right: PreviewMeta;
  leftDxfBase64?: string;
  rightDxfBase64?: string;
  changes: { kind: EntityDiff["kind"]; type: string; handle: string; layer: string; geometry: string; previous?: string }[];
  unchanged: number;
};

type ConvertFn = (bytes: Buffer) => Promise<ConvertResult>;

type RevisionRow = {
  id: string | number;
  sha256: string;
  size_bytes: number | string | null;
  original_filename: string;
  volume_id: number | null;
  volume_key: string | null;
  preview_volume_id: number | null;
  preview_volume_key: string | null;
  preview_sha256: string | null;
  drawing_id: string | number;
  drawing_number: string | null;
  job_number: string;
  checked_out_by: string | null;
  revision_label?: string | null;
};

/** Cache identity is the revision, the full file name, and the bytes. A shared stem is not enough. */
export function previewCacheToken(revisionId: string, filename: string, contentSha: string): string {
  return createHash("sha256")
    .update(String(revisionId))
    .update("\0")
    .update(filename)
    .update("\0")
    .update(contentSha)
    .digest("hex");
}

function num(value: number | string | null | undefined): number {
  if (value == null) return 0;
  return typeof value === "number" ? value : Number(value);
}

function metaOf(row: RevisionRow, names?: ReadonlyMap<string, string>): PreviewMeta {
  return {
    drawingId: String(row.drawing_id),
    revisionId: String(row.id),
    filename: row.original_filename,
    size: num(row.size_bytes),
    kind: vaultKind(row.original_filename),
    drawingNumber: row.drawing_number ?? "",
    jobNumber: row.job_number,
    checkedOutBy: row.checked_out_by,
    checkedOutByName: names ? checkedOutByLabel(row.checked_out_by, names) : null,
  };
}

async function personNamesFor(sql: Sql, shopId: string, rows: readonly RevisionRow[]): Promise<Map<string, string>> {
  return loadShopPersonNames(sql, shopId, rows.map((row) => row.checked_out_by));
}

async function opened(sql: Sql, actor: VaultActor): Promise<EngineeringNotFound | null> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  return null;
}

async function revisions(sql: Sql, actor: VaultActor, drawingId: string): Promise<RevisionRow[]> {
  return sql.query<RevisionRow>(
    `select r.id, r.sha256, r.size_bytes, r.original_filename, r.volume_id, r.volume_key,
            r.preview_volume_id, r.preview_volume_key, r.preview_sha256,
            d.id as drawing_id, d.drawing_number, coalesce(j.number, '') as job_number, d.checked_out_by,
            d.revision_label
       from drawing_revisions r
       join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
       left join field_jobs j on j.id = d.field_job_id and j.shop_id = d.shop_id
      where d.id = $1 and d.shop_id = $2 and d.deleted_at is null and r.deleted_at is null
      order by r.created_at desc, r.id desc`,
    [drawingId, actor.shopId],
  );
}

function refuse(reason: PreviewReason): { ok: false; message: string } {
  logPreviewReason(reason);
  return { ok: false, message: PREVIEW_MESSAGE[reason] };
}

async function readVolume(
  sql: Sql,
  actor: VaultActor,
  volumeId: number,
  key: string,
  revisionId: string,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; reason: "missing_file" | "unavailable" }> {
  const storageShopId = await readVolumeShop(sql, actor.shopId, revisionId);
  try {
    const bytes = await getModuleFile(sql, {
      moduleId: "engineering",
      volumeId,
      shopId: actor.shopId,
      storageShopId,
      callerShopId: actor.shopId,
      id: key,
    });
    return { ok: true, bytes };
  } catch (err) {
    const missing = err instanceof Error && err.message === "That file is not on the volume.";
    return { ok: false, reason: missing ? "missing_file" : "unavailable" };
  }
}

async function dxfFor(
  sql: Sql,
  actor: VaultActor,
  row: RevisionRow,
  convert: ConvertFn,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const kind = vaultKind(row.original_filename);
  const size = num(row.size_bytes);
  if (kind === "pdf" || kind === "image" || kind === "other") {
    if (size > PREVIEW_BROWSER_MAX) return refuse("too_large");
    if (row.volume_id == null || !row.volume_key) return refuse("missing_file");
    return refuse("unavailable");
  }
  if (kind === "dxf") {
    if (size > PREVIEW_BROWSER_MAX) return refuse("too_large");
    if (row.volume_id == null || !row.volume_key) return refuse("missing_file");
    const read = await readVolume(sql, actor, Number(row.volume_id), row.volume_key, String(row.id));
    if (!read.ok) return refuse(read.reason);
    if (read.bytes.length > PREVIEW_BROWSER_MAX) return refuse("too_large");
    if (!looksLikeDxf(read.bytes)) return refuse("unavailable");
    return { ok: true, text: read.bytes.toString("utf8") };
  }
  if (size > PREVIEW_CONVERT_MAX) return refuse("too_large");
  const cacheToken = previewCacheToken(String(row.id), row.original_filename, row.sha256);
  if (row.preview_sha256 && row.preview_sha256 === cacheToken && row.preview_volume_id != null && row.preview_volume_key) {
    const cached = await readVolume(sql, actor, Number(row.preview_volume_id), row.preview_volume_key, String(row.id));
    if (cached.ok && cached.bytes.length > 0 && cached.bytes.length <= PREVIEW_BROWSER_MAX && looksLikeDxf(cached.bytes)) {
      return { ok: true, text: cached.bytes.toString("utf8") };
    }
  }
  if (row.volume_id == null || !row.volume_key) return refuse("missing_file");
  const read = await readVolume(sql, actor, Number(row.volume_id), row.volume_key, String(row.id));
  if (!read.ok) return refuse(read.reason);
  const bytes = read.bytes;
  if (bytes.length > PREVIEW_CONVERT_MAX) return refuse("too_large");
  if (!acceptDwgHeader(bytes)) return refuse("invalid_dwg");
  if (!dwgVersionSupported(bytes)) return refuse("unsupported_version");
  const converted = await convert(bytes);
  if (!converted.ok) {
    if (converted.missing) return refuse("converter_missing");
    if (converted.timedOut) return refuse("convert_timeout");
    if (converted.detail === "too_large") return refuse("too_large");
    return refuse("invalid_dwg");
  }
  if (converted.dxf.length > PREVIEW_BROWSER_MAX) return refuse("too_large");
  try {
    const storedAt = await readVolumeShop(sql, actor.shopId, String(row.id));
    const stored = await acceptDrawingBytes(sql, {
      shopId: storedAt,
      bytes: converted.dxf,
      filename: "preview.dxf",
    });
    await sql.query(
      `update drawing_revisions
          set preview_volume_id = $1, preview_volume_key = $2, preview_sha256 = $3
        where id = $4 and shop_id = $5`,
      [stored.volumeId, stored.volumeKey, previewCacheToken(String(row.id), row.original_filename, row.sha256), row.id, actor.shopId],
    );
  } catch {
    /* The preview can still be shown when the cache write does not land. */
  }
  return { ok: true, text: converted.dxf.toString("utf8") };
}

async function mediaFor(sql: Sql, actor: VaultActor, row: RevisionRow, convert: ConvertFn): Promise<PreviewResult> {
  const meta = metaOf(row, await personNamesFor(sql, actor.shopId, [row]));
  const kind = meta.kind;
  if (kind === "other") {
    if (row.volume_id == null || !row.volume_key) return { ...meta, available: false, message: refuse("missing_file").message };
    return { ...meta, available: true, message: "", media: "file" };
  }
  if (kind === "pdf" || kind === "image") {
    if (meta.size > PREVIEW_BROWSER_MAX) return { ...meta, available: false, message: refuse("too_large").message };
    if (row.volume_id == null || !row.volume_key) return { ...meta, available: false, message: refuse("missing_file").message };
    const read = await readVolume(sql, actor, Number(row.volume_id), row.volume_key, String(row.id));
    if (!read.ok) return { ...meta, available: false, message: refuse(read.reason).message };
    if (read.bytes.length > PREVIEW_BROWSER_MAX) return { ...meta, available: false, message: refuse("too_large").message };
    return {
      ...meta,
      size: read.bytes.length,
      available: true,
      message: "",
      media: kind,
      bodyBase64: read.bytes.toString("base64"),
    };
  }
  const dxf = await dxfFor(sql, actor, row, convert);
  if (!dxf.ok) return { ...meta, available: false, message: dxf.message };
  return {
    ...meta,
    available: true,
    message: "",
    media: "dxf",
    bodyBase64: Buffer.from(dxf.text, "utf8").toString("base64"),
  };
}

export async function previewDrawing(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId: string; revisionId?: string | null },
  opts?: { convert?: ConvertFn },
): Promise<EngineeringNotFound | PreviewResult> {
  const closed = await opened(sql, actor);
  if (closed) return closed;
  const rows = await revisions(sql, actor, input.drawingId);
  const row = input.revisionId ? rows.find((item) => String(item.id) === input.revisionId) : rows[0];
  if (!row) return ENGINEERING_NOT_FOUND;
  const convert = opts?.convert ?? ((bytes) => convertDwgToDxf(bytes));
  const result = await mediaFor(sql, actor, row, convert);
  return row === rows[0] ? { ...result, revisionLabel: row.revision_label ?? "" } : { ...result, revisionLabel: "" };
}

function pickPair(rows: RevisionRow[], revisionId?: string | null): { left: RevisionRow; right: RevisionRow | null } | null {
  // rows are newest first. A (left) is the older revision. B (right) is the newer one.
  if (!rows.length) return null;
  if (revisionId) {
    const index = rows.findIndex((item) => String(item.id) === revisionId);
    if (index < 0) return null;
    const newer = rows[index]!;
    const older = rows[index + 1] ?? null;
    if (!older) return { left: newer, right: null };
    return { left: older, right: newer };
  }
  if (!rows[1]) return { left: rows[0]!, right: null };
  return { left: rows[1]!, right: rows[0]! };
}

export async function compareDrawings(
  sql: Sql,
  actor: VaultActor,
  input: {
    leftDrawingId: string;
    leftRevisionId?: string | null;
    rightDrawingId?: string | null;
    rightRevisionId?: string | null;
  },
  opts?: { convert?: ConvertFn },
): Promise<EngineeringNotFound | CompareResult | { message: string }> {
  const closed = await opened(sql, actor);
  if (closed) return closed;
  const convert = opts?.convert ?? ((bytes) => convertDwgToDxf(bytes));
  const leftRows = await revisions(sql, actor, input.leftDrawingId);
  const same = !input.rightDrawingId || input.rightDrawingId === input.leftDrawingId;
  let left: RevisionRow | null = null;
  let right: RevisionRow | null = null;
  if (same && !input.rightRevisionId) {
    const pair = pickPair(leftRows, input.leftRevisionId);
    if (!pair) return ENGINEERING_NOT_FOUND;
    left = pair.left;
    right = pair.right;
  } else {
    left = input.leftRevisionId ? leftRows.find((item) => String(item.id) === input.leftRevisionId) ?? null : leftRows[0] ?? null;
    const rightRows = same ? leftRows : await revisions(sql, actor, input.rightDrawingId!);
    right = input.rightRevisionId
      ? rightRows.find((item) => String(item.id) === input.rightRevisionId) ?? null
      : rightRows[0] ?? null;
    if (right && left && String(right.id) === String(left.id) && rightRows[1]) right = rightRows[1];
  }
  if (!left || !right) {
    return { message: "Pick two revisions to compare." };
  }
  if (String(left.id) === String(right.id)) return { message: "Pick two different revisions." };
  const names = await personNamesFor(sql, actor.shopId, [left, right]);
  const leftMeta = metaOf(left, names);
  const rightMeta = metaOf(right, names);
  const drawn = (row: RevisionRow) => {
    const kind = vaultKind(row.original_filename);
    return kind === "dwg" || kind === "dxf";
  };
  if (!drawn(left) || !drawn(right)) {
    const sameBytes = Boolean(left.sha256) && left.sha256 === right.sha256;
    return {
      left: leftMeta,
      right: rightMeta,
      changes: [],
      unchanged: 0,
      available: false,
      message: sameBytes
        ? "A and B have the same contents."
        : "A and B have different contents. The drawn compare is for DWG and DXF files. Download both to compare.",
    };
  }
  const [leftDxf, rightDxf] = await Promise.all([
    dxfFor(sql, actor, left, convert),
    dxfFor(sql, actor, right, convert),
  ]);
  const base = { left: leftMeta, right: rightMeta, changes: [] as CompareResult["changes"], unchanged: 0 };
  if (!leftDxf.ok) return { ...base, available: false, message: leftDxf.message };
  if (!rightDxf.ok) return { ...base, available: false, message: rightDxf.message };
  const diff = diffDxf(leftDxf.text, rightDxf.text);
  return {
    ...base,
    available: true,
    message: "",
    leftDxfBase64: Buffer.from(leftDxf.text, "utf8").toString("base64"),
    rightDxfBase64: Buffer.from(rightDxf.text, "utf8").toString("base64"),
    changes: changedOnly(diff).map((row) => ({
      kind: row.kind,
      type: row.type,
      handle: row.handle,
      layer: row.layer,
      geometry: row.geometry,
      previous: row.previous,
    })),
    unchanged: diff.filter((row) => row.kind === "unchanged").length,
  };
}
