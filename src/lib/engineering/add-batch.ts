/**
 * Add drawing batch. One file still uses storeDrawing.
 * More than one file, or a folder, spends drawing.import once.
 * Later files in that batch do not ask again.
 */
import type { Sql } from "../db.ts";
import { requireMajorStepUp } from "../auth/mfa-methods-core.ts";
import { UPLOAD_CHUNK_BYTES } from "../file-b64.ts";
import { getModuleFile, putDropSlice, volumeDropTarget } from "../module-volume.ts";
import { newObjectId } from "../module-volume-core.ts";
import {
  DESK_ADD_KIND,
  isDeskAddMapping,
  planDrawingAdd,
  type AddConflict,
  type AddExisting,
  type AddFolderRef,
  type AddIncoming,
  type AddPlanRow,
} from "./add-batch-core.ts";
import { assertEngineeringOpen, DrawingForbidden, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { canChangeDrawings, canViewDrawings } from "./roles.ts";
import { drawingMaxBytes } from "./settings.ts";
import { addFolder, isUniqueViolation, stampNewDrawing } from "./structure.ts";
import { addDrawingRevision, storeDrawing, vaultBlocklist, type VaultActor } from "./store.ts";

type Env = Record<string, string | undefined>;

const DENIED = "You cannot do that to a drawing.";
const MISSING = "That drawing was not found.";

export type AddChunkResult = {
  done: boolean;
  received: number;
  result: "" | "added" | "revision" | "failed" | "skipped";
  message: string;
  drawingId: string;
};

type FileRow = {
  id: string | number;
  filename: string;
  folder_path: string;
  size_bytes: string | number;
  drawing_number: string;
  title: string;
  description: string;
  properties: string;
  plan: string;
  result: string;
  message: string;
  drawing_id: string | number | null;
};

type Props = {
  plotKey: string;
  plotFilename: string;
  plotSize: number;
  volumeId: number | null;
  volumeKey: string;
  received: number;
  plotVolumeId: number | null;
  plotVolumeKey: string;
  plotReceived: number;
};

function propsOf(raw: string): Props {
  const empty: Props = {
    plotKey: "",
    plotFilename: "",
    plotSize: 0,
    volumeId: null,
    volumeKey: "",
    received: 0,
    plotVolumeId: null,
    plotVolumeKey: "",
    plotReceived: 0,
  };
  try {
    const parsed = JSON.parse(raw) as Partial<Props>;
    return { ...empty, ...parsed, plotSize: Number(parsed.plotSize) || 0, received: Number(parsed.received) || 0, plotReceived: Number(parsed.plotReceived) || 0 };
  } catch {
    return empty;
  }
}

async function opened(sql: Sql): Promise<EngineeringNotFound | null> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  return null;
}

function guard(actor: VaultActor): EngineeringNotFound | null {
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) throw new DrawingForbidden();
  return null;
}

async function maxFile(sql: Sql, shopId: string): Promise<number> {
  const rows = await sql.query<{ max_bytes: string | number | null }>(
    `select max_bytes from drawing_vault_settings where shop_id = $1`,
    [shopId],
  );
  return drawingMaxBytes(rows[0]?.max_bytes == null ? null : Number(rows[0].max_bytes));
}

async function existingDrawings(sql: Sql, shopId: string): Promise<AddExisting[]> {
  const rows = await sql.query<{
    id: string | number;
    drawing_number: string | null;
    folder_id: string | number | null;
    filename: string | null;
  }>(
    `select d.id, d.drawing_number, d.folder_id, r.original_filename as filename
       from drawings d
       left join lateral (
         select original_filename from drawing_revisions
          where drawing_id = d.id and shop_id = d.shop_id and deleted_at is null
          order by created_at desc, id desc
          limit 1
       ) r on true
      where d.shop_id = $1 and d.deleted_at is null and d.drawing_number is not null and btrim(d.drawing_number) <> ''`,
    [shopId],
  );
  return rows.map((row) => ({
    id: String(row.id),
    number: row.drawing_number ?? "",
    folderId: row.folder_id == null ? null : String(row.folder_id),
    filename: row.filename ?? "",
  }));
}

async function folderRefs(sql: Sql, shopId: string): Promise<AddFolderRef[]> {
  const rows = await sql.query<{ id: string | number; parent_id: string | number | null; name: string }>(
    `select id, parent_id, name from drawing_folders where shop_id = $1 and deleted_at is null`,
    [shopId],
  );
  return rows.map((row) => ({
    id: String(row.id),
    parentId: row.parent_id == null ? null : String(row.parent_id),
    name: row.name,
  }));
}

async function ensureFolderPath(
  sql: Sql,
  actor: VaultActor,
  parentId: string | null,
  folderPath: string,
): Promise<string | null> {
  if (!folderPath) return parentId;
  let parent = parentId;
  for (const part of folderPath.split("/")) {
    const existing = await sql.query<{ id: string | number }>(
      `select id from drawing_folders
        where shop_id = $1 and deleted_at is null and lower(name) = lower($2)
          and parent_id is not distinct from $3::bigint`,
      [actor.shopId, part, parent],
    );
    if (existing[0]) {
      parent = String(existing[0].id);
      continue;
    }
    try {
      const created = await addFolder(sql, actor, { parentId: parent, name: part });
      if (!created || !("id" in created)) throw new Error(DENIED);
      parent = created.id;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const again = await sql.query<{ id: string | number }>(
        `select id from drawing_folders
          where shop_id = $1 and deleted_at is null and lower(name) = lower($2)
            and parent_id is not distinct from $3::bigint`,
        [actor.shopId, part, parent],
      );
      if (!again[0]) throw err;
      parent = String(again[0].id);
    }
  }
  return parent;
}

export async function openDrawingAdd(
  sql: Sql,
  actor: VaultActor,
  input: {
    folderId?: string | null;
    folderPick: boolean;
    preserveFolders: boolean;
    conflict: AddConflict;
    comment?: string | null;
    files: readonly AddIncoming[];
  },
): Promise<EngineeringNotFound | { batchId: string; needsStepUp: boolean; rows: AddPlanRow[] }> {
  const closed = await opened(sql);
  if (closed) return closed;
  const denied = guard(actor);
  if (denied) return denied;
  const folderId = input.folderId?.trim() || null;
  if (folderId) {
    const folders = await sql.query<{ id: string | number }>(
      `select id from drawing_folders where id = $1 and shop_id = $2 and deleted_at is null`,
      [folderId, actor.shopId],
    );
    if (!folders[0]) throw new Error("That folder was not found.");
  }
  const cap = await maxFile(sql, actor.shopId);
  const planned = planDrawingAdd({
    files: input.files,
    folderPick: input.folderPick,
    preserveFolders: input.preserveFolders,
    conflict: input.conflict,
    maxBytes: cap,
    existing: await existingDrawings(sql, actor.shopId),
    folders: await folderRefs(sql, actor.shopId),
    targetFolderId: folderId,
    blocked: await vaultBlocklist(sql, actor.shopId),
  });
  if ("error" in planned) throw new Error(planned.error);
  // A blocked type is refused here, before any bytes. The refusal is audited like a refused upload.
  for (const row of planned.rows) {
    if (row.status !== "unsupported") continue;
    await sql.query(
      `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
       values ($1, null, null, 'upload.refused', $2, $3)`,
      [actor.shopId, actor.userId, `${row.filename}: ${row.message}`.slice(0, 500)],
    );
  }
  const comment = input.comment?.slice(0, 2000) ?? "";
  const total = input.files.reduce((sum, file) => sum + Math.max(0, file.size), 0);
  const mapping = JSON.stringify({ kind: DESK_ADD_KIND });
  const summary = JSON.stringify({
    kind: DESK_ADD_KIND,
    folderPick: input.folderPick,
    fileCount: input.files.length,
    needsStepUp: planned.needsStepUp,
  });
  const batches = await sql.query<{ id: string | number }>(
    `insert into drawing_import_batches (
       shop_id, created_by, source, status, conflict, target_folder_id, source_path, mapping, summary, total_bytes
     ) values ($1, $2, 'vault', 'staged', $3, $4::bigint, '', $5, $6, $7)
     returning id`,
    [actor.shopId, actor.userId, input.conflict, folderId, mapping, summary, total],
  );
  const batchId = String(batches[0]!.id);
  for (let i = 0; i < planned.rows.length; i += 1) {
    const row = planned.rows[i]!;
    const done = row.status === "add" || row.status === "revision" ? "" : "skipped";
    const properties = JSON.stringify({
      plotKey: row.plotKey,
      plotFilename: row.plotFilename,
      plotSize: row.plotSize,
      volumeId: null,
      volumeKey: "",
      received: 0,
      plotVolumeId: null,
      plotVolumeKey: "",
      plotReceived: 0,
    } satisfies Props);
    await sql.query(
      `insert into drawing_import_files (
         shop_id, batch_id, ordinal, relative_path, filename, folder_path, size_bytes,
         drawing_number, title, description, version_label, properties, plan, result, message
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        actor.shopId,
        batchId,
        i,
        row.relativePath,
        row.filename,
        row.folderPath,
        row.size,
        row.number,
        row.title,
        comment,
        row.key,
        properties,
        row.status,
        done,
        row.message,
      ],
    );
  }
  const waiting = planned.rows.some((row) => row.status === "add" || row.status === "revision");
  if (!waiting) {
    await sql.query(
      `update drawing_import_batches set status = 'done', updated_at = now() where id = $1 and shop_id = $2`,
      [batchId, actor.shopId],
    );
  }
  return { batchId, needsStepUp: planned.needsStepUp && waiting, rows: planned.rows };
}

async function loadBatch(sql: Sql, actor: VaultActor, batchId: string) {
  const rows = await sql.query<{
    id: string | number;
    mapping: string;
    summary: string;
    step_up_at: string | Date | null;
    target_folder_id: string | number | null;
    status: string;
  }>(
    `select id, mapping, summary, step_up_at, target_folder_id, status
       from drawing_import_batches where id = $1 and shop_id = $2`,
    [batchId, actor.shopId],
  );
  const batch = rows[0];
  if (!batch || !isDeskAddMapping(batch.mapping)) throw new Error("That add was not found.");
  return batch;
}

function batchNeedsStepUp(summary: string): boolean {
  try {
    const parsed = JSON.parse(summary) as { needsStepUp?: boolean; folderPick?: boolean; fileCount?: number };
    if (parsed.needsStepUp) return true;
    return Boolean(parsed.folderPick) || Number(parsed.fileCount) > 1;
  } catch {
    return true;
  }
}

async function loadFile(sql: Sql, actor: VaultActor, batchId: string | number, key: string): Promise<FileRow> {
  const rows = await sql.query<FileRow>(
    `select id, filename, folder_path, size_bytes, drawing_number, title, description, properties, plan, result, message, drawing_id
       from drawing_import_files
      where batch_id = $1 and shop_id = $2 and version_label = $3`,
    [batchId, actor.shopId, key],
  );
  if (!rows[0]) throw new Error("That file is not in this add.");
  return rows[0];
}

async function saveProps(sql: Sql, actor: VaultActor, fileId: string | number, props: Props): Promise<void> {
  await sql.query(`update drawing_import_files set properties = $3 where id = $1 and shop_id = $2`, [
    fileId,
    actor.shopId,
    JSON.stringify(props),
  ]);
}

async function markFile(
  sql: Sql,
  actor: VaultActor,
  file: FileRow,
  result: string,
  message: string,
  drawingId: string | null,
  revisionId: string | null,
): Promise<void> {
  await sql.query(
    `update drawing_import_files
        set result = $3, message = $4, drawing_id = $5::bigint, revision_id = $6::bigint
      where id = $1 and shop_id = $2`,
    [file.id, actor.shopId, result, message.slice(0, 300), drawingId, revisionId],
  );
}

async function finishIfDone(sql: Sql, actor: VaultActor, batchId: string | number): Promise<void> {
  const left = await sql.query<{ n: number }>(
    `select count(*)::int as n from drawing_import_files
      where batch_id = $1 and shop_id = $2 and plan in ('add', 'revision') and result = ''`,
    [batchId, actor.shopId],
  );
  if (Number(left[0]?.n ?? 0) === 0) {
    await sql.query(
      `update drawing_import_batches set status = 'done', updated_at = now() where id = $1 and shop_id = $2`,
      [batchId, actor.shopId],
    );
  }
}

async function commitAddedDrawing(
  sql: Sql,
  actor: VaultActor,
  batch: { id: string | number; target_folder_id: string | number | null },
  file: FileRow,
  props: Props,
): Promise<AddChunkResult> {
  const size = Number(file.size_bytes);
  const target = await volumeDropTarget(sql, "engineering", actor.shopId);
  if (props.volumeId == null || !props.volumeKey) throw new Error("That file was not uploaded.");
  if (props.volumeId !== target.volumeId) throw new Error("The drawing volume changed. Start the add again.");
  const bytes = await getModuleFile(sql, {
    moduleId: "engineering",
    volumeId: props.volumeId,
    shopId: actor.shopId,
    callerShopId: actor.shopId,
    id: props.volumeKey,
  });
  if (bytes.length !== size) throw new Error("Upload is incomplete.");
  let plot: { filename: string; bytes: Buffer; staged: { volumeId: number; volumeKey: string } } | null = null;
  if (props.plotSize > 0) {
    if (props.plotVolumeId == null || !props.plotVolumeKey) throw new Error("That plot was not uploaded.");
    const plotBytes = await getModuleFile(sql, {
      moduleId: "engineering",
      volumeId: props.plotVolumeId,
      shopId: actor.shopId,
      callerShopId: actor.shopId,
      id: props.plotVolumeKey,
    });
    if (plotBytes.length !== props.plotSize) throw new Error("Upload is incomplete.");
    plot = {
      filename: props.plotFilename,
      bytes: plotBytes,
      staged: { volumeId: props.plotVolumeId, volumeKey: props.plotVolumeKey },
    };
  }
  const staged = { volumeId: props.volumeId, volumeKey: props.volumeKey };
  const drawingFile = { filename: file.filename, bytes, staged };
  try {
    if (file.plan === "revision") {
      let drawingId = "";
      const named = file.drawing_number.trim();
      const parent = batch.target_folder_id == null ? null : String(batch.target_folder_id);
      const folder = await ensureFolderPath(sql, actor, parent, file.folder_path);
      const found = named
        ? await sql.query<{ id: string | number }>(
            `select id from drawings
              where shop_id = $1 and deleted_at is null and lower(drawing_number) = lower($2)
                and folder_id is not distinct from $3::bigint
              order by id limit 1`,
            [actor.shopId, named, folder],
          )
        : [];
      drawingId = found[0] ? String(found[0].id) : "";
      if (!drawingId) {
        const stored = await storeDrawing(sql, actor, {
          fieldJobId: null,
          folderId: folder,
          file: drawingFile,
          plot,
          drawingNumber: file.drawing_number,
          title: file.title,
          comment: file.description,
        });
        if (!stored || !("drawingId" in stored)) return { done: true, received: size, result: "failed", message: "Not found", drawingId: "" };
        await stampNewDrawing(sql, actor, stored.drawingId);
        await markFile(sql, actor, file, "added", "Added.", stored.drawingId, stored.revisionId);
        await finishIfDone(sql, actor, batch.id);
        return { done: true, received: size, result: "added", message: "Added.", drawingId: stored.drawingId };
      }
      const stored = await addDrawingRevision(sql, actor, {
        drawingId,
        file: drawingFile,
        plot,
        comment: file.description,
      });
      if (!stored || !("revisionId" in stored)) return { done: true, received: size, result: "failed", message: "Not found", drawingId: "" };
      await markFile(sql, actor, file, "revision", "Added as a new revision.", stored.drawingId, stored.revisionId);
      await finishIfDone(sql, actor, batch.id);
      return { done: true, received: size, result: "revision", message: "Added as a new revision.", drawingId: stored.drawingId };
    }
    const parent = batch.target_folder_id == null ? null : String(batch.target_folder_id);
    const folder = await ensureFolderPath(sql, actor, parent, file.folder_path);
    const stored = await storeDrawing(sql, actor, {
      fieldJobId: null,
      folderId: folder,
      file: drawingFile,
      plot,
      drawingNumber: file.drawing_number,
      title: file.title,
      comment: file.description,
    });
    if (!stored || !("drawingId" in stored)) return { done: true, received: size, result: "failed", message: "Not found", drawingId: "" };
    await stampNewDrawing(sql, actor, stored.drawingId);
    await markFile(sql, actor, file, "added", "Added.", stored.drawingId, stored.revisionId);
    await finishIfDone(sql, actor, batch.id);
    return { done: true, received: size, result: "added", message: "Added.", drawingId: stored.drawingId };
  } catch (err) {
    const message = isUniqueViolation(err)
      ? "That drawing number is already in the vault."
      : err instanceof Error
        ? err.message
        : "That file was not added.";
    await markFile(sql, actor, file, "failed", message, null, null);
    await finishIfDone(sql, actor, batch.id);
    return { done: true, received: size, result: "failed", message, drawingId: "" };
  }
}

export async function putDrawingAddChunk(
  sql: Sql,
  actor: VaultActor,
  input: { batchId: string; key: string; grantId: string; part: "file" | "plot"; offset: number; bytes: Buffer },
  env: Env,
): Promise<EngineeringNotFound | AddChunkResult> {
  const closed = await opened(sql);
  if (closed) return closed;
  const denied = guard(actor);
  if (denied) return denied;
  const batch = await loadBatch(sql, actor, input.batchId);
  const file = await loadFile(sql, actor, batch.id, input.key);
  if (file.result === "added" || file.result === "revision" || file.result === "failed" || file.result === "skipped") {
    return {
      done: true,
      received: Number(file.size_bytes),
      result: file.result,
      message: file.message,
      drawingId: file.drawing_id == null ? "" : String(file.drawing_id),
    };
  }
  if (batch.status === "done") throw new Error("That add is already finished.");
  if (file.plan !== "add" && file.plan !== "revision") throw new Error(file.message || "That file was skipped.");
  if (batchNeedsStepUp(batch.summary) && batch.step_up_at == null) {
    await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.import", input.grantId, env, String(batch.id));
    await sql.query(
      `update drawing_import_batches set step_up_at = now(), status = 'running', updated_at = now() where id = $1 and shop_id = $2`,
      [batch.id, actor.shopId],
    );
  } else if (batch.status === "staged") {
    await sql.query(
      `update drawing_import_batches set status = 'running', updated_at = now() where id = $1 and shop_id = $2`,
      [batch.id, actor.shopId],
    );
  }
  const props = propsOf(file.properties);
  const plotPart = input.part === "plot";
  if (plotPart && props.plotSize < 1) throw new Error("That drawing has no plot.");
  const declared = plotPart ? props.plotSize : Number(file.size_bytes);
  const have = plotPart ? props.plotReceived : props.received;
  if (!input.bytes.length || input.bytes.length > UPLOAD_CHUNK_BYTES) throw new Error("Chunk is the wrong size.");
  if (input.offset > have) throw new Error("Upload pieces arrived out of order.");
  if (input.offset + input.bytes.length > declared) throw new Error("Chunk is past the end of the file.");
  if (input.offset < have) {
    return { done: false, received: have, result: "", message: "", drawingId: "" };
  }
  const target = await volumeDropTarget(sql, "engineering", actor.shopId);
  const currentId = plotPart ? props.plotVolumeId : props.volumeId;
  const currentKey = plotPart ? props.plotVolumeKey : props.volumeKey;
  if (currentId != null && currentId !== target.volumeId) throw new Error("The drawing volume changed. Start the add again.");
  const volumeKey = currentKey || newObjectId("draw");
  // No time limit while pieces arrive. commitAddedDrawing stores through acceptDrawingBytes,
  // which clears any sidecar before the revision row is written.
  await putDropSlice(target, volumeKey, input.bytes, input.offset);
  const received = input.offset + input.bytes.length;
  if (plotPart) {
    props.plotVolumeId = target.volumeId;
    props.plotVolumeKey = volumeKey;
    props.plotReceived = received;
  } else {
    props.volumeId = target.volumeId;
    props.volumeKey = volumeKey;
    props.received = received;
  }
  await saveProps(sql, actor, file.id, props);
  const fileDone = props.received === Number(file.size_bytes);
  const plotDone = props.plotSize < 1 || props.plotReceived === props.plotSize;
  if (!fileDone || !plotDone) return { done: false, received, result: "", message: "", drawingId: "" };
  return commitAddedDrawing(sql, actor, batch, file, props);
}
