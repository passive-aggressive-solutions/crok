/**
 * Company vault structure: folders, a number scheme, properties, and lifecycle.
 * The default tree is generic. A shop renames it. Nothing here names a company.
 * Moving or renaming a folder that holds drawings, and deleting a structure row
 * from the structure screen, spends the drawing.structure step-up grant.
 * The file browser sends the selected folder, including its own subfolders and
 * drawings, to Trash. An empty folder needs no step-up. A delete that includes
 * a drawing spends drawing.delete for every person, with their default method.
 * A checked-out drawing blocks the delete. Admin restore spends drawing.restore.
 */
import type { Sql } from "../db.ts";
import { isDenialAction, noteDenial } from "./denial-audit.ts";
import { requireMajorStepUp } from "../auth/mfa-methods-core.ts";
import { freeName, restoreParent } from "../folder-trash-core.ts";
import { assertEngineeringOpen, DrawingForbidden, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { FOLDER_HAS_CHILDREN, vaultCheckoutDeleteBlock, vaultDeleteScope } from "./folder-trash.ts";
import { canChangeDrawings, canEditVaultSettings, canImportDrawings, canViewDrawings, engineeringDeskLevel, type EngineeringAccess } from "./roles.ts";
import type { VaultActor } from "./store.ts";

const DENIED = "You cannot do that to a drawing.";
const MISSING = "That drawing was not found.";
const IN_USE = "That item is still in use.";
const EMPTY_NAME = "Folder name is empty or too long.";

type Env = Record<string, string | undefined>;

export function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  if (code === "23505") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint/i.test(message);
}

export function cleanFolderName(raw: string): string {
  const name = raw.trim().replace(/[\\/]/g, "").replace(/\0/g, "");
  if (!name || name === "." || name === ".." || name.length > 80) throw new Error(EMPTY_NAME);
  return name;
}

export function formatDrawingNumber(prefix: string, separator: string, width: number, seq: number): string {
  const body = String(seq).padStart(width, "0");
  const head = prefix.trim();
  if (!head) return body;
  return `${head}${separator}${body}`;
}

/** Admin may use an edit edge. Edit may not use an admin-only edge. */
export function roleMayMove(level: EngineeringAccess, roleKeys: readonly string[]): boolean {
  if (level === "admin") return roleKeys.includes("admin") || roleKeys.includes("edit");
  if (level === "edit") return roleKeys.includes("edit");
  return false;
}

/**
 * One rollup for drawings.status. Issued wins, then approved, then review.
 * Superseded counts only when every live revision is superseded.
 * A state move writes revision_status first, then this same rollup.
 */
export function drawingStatusFromRevisions(statuses: readonly string[]): "draft" | "review" | "approved" | "issued" | "superseded" {
  if (statuses.includes("issued")) return "issued";
  if (statuses.includes("approved")) return "approved";
  if (statuses.includes("review")) return "review";
  if (statuses.length > 0 && statuses.every((item) => item === "superseded")) return "superseded";
  return "draft";
}

export function workflowStatusForState(name: string): "draft" | "review" | "approved" | "issued" | "superseded" {
  const key = name.trim().toLowerCase();
  if (key === "review" || key === "under review") return "review";
  if (key === "approved") return "approved";
  if (key === "released" || key === "issued") return "issued";
  if (key === "obsolete" || key === "superseded") return "superseded";
  return "draft";
}

const STATE_ALIASES: Record<string, string> = {
  wip: "WIP",
  "work in progress": "WIP",
  draft: "WIP",
  review: "Review",
  "under review": "Review",
  released: "Released",
  issued: "Released",
  approved: "Released",
  obsolete: "Obsolete",
  superseded: "Obsolete",
};

export function matchStateName(states: readonly { id: string; name: string }[], raw: string): { id: string; name: string } | null {
  const text = raw.trim();
  if (!text) return null;
  const direct = states.find((state) => state.name.toLowerCase() === text.toLowerCase());
  if (direct) return direct;
  const alias = STATE_ALIASES[text.toLowerCase()];
  if (!alias) return null;
  return states.find((state) => state.name.toLowerCase() === alias.toLowerCase()) ?? null;
}

async function opened(sql: Sql): Promise<EngineeringNotFound | null> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  return null;
}

async function audit(sql: Sql, actor: VaultActor, action: string, detail: string, drawingId: string | number | null = null) {
  await sql.query(
    `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
     values ($1, $2, null, $3, $4, $5)`,
    [actor.shopId, drawingId, action, actor.userId, detail.slice(0, 500)],
  );
  if (isDenialAction(action)) noteDenial(sql, { shopId: actor.shopId, drawingId, revisionId: null, action, actor: actor.userId, detail });
}

async function folderHoldsDrawings(sql: Sql, shopId: string, folderId: string): Promise<boolean> {
  const rows = await sql.query<{ n: number }>(
    `with recursive tree as (
       select id from drawing_folders where id = $1 and shop_id = $2 and deleted_at is null
       union all
       select f.id from drawing_folders f
         join tree t on f.parent_id = t.id
        where f.shop_id = $2 and f.deleted_at is null
     )
     select count(*)::int as n from drawings d
      where d.shop_id = $2 and d.deleted_at is null and d.folder_id in (select id from tree)`,
    [folderId, shopId],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

const DEFAULT_TEMPLATE = JSON.stringify([
  { name: "General" },
  { name: "Electrical" },
  { name: "Mechanical" },
  { name: "Civil" },
]);

/** Seed a generic tree the first time a shop opens the vault. A second call does nothing. */
export async function ensureVaultStructure(sql: Sql, shopId: string, userId: string): Promise<void> {
  const have = await sql.query<{ id: number }>(`select id from drawing_states where shop_id = $1 limit 1`, [shopId]);
  if (have[0]) return;
  const roots = ["Customers", "Product lines", "Disciplines"];
  for (let i = 0; i < roots.length; i += 1) {
    try {
      await sql.query(
        `insert into drawing_folders (shop_id, name, sort_order, created_by) values ($1, $2, $3, $4)`,
        [shopId, roots[i], i, userId],
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  try {
    await sql.query(
      `insert into drawing_folder_templates (shop_id, name, tree, created_by) values ($1, 'Discipline set', $2, $3)`,
      [shopId, DEFAULT_TEMPLATE, userId],
    );
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  await sql.query(
    `insert into drawing_number_schemes (shop_id, prefix, separator, sequence_width, next_seq)
     values ($1, 'DWG', '-', 4, 1)
     on conflict (shop_id) do nothing`,
    [shopId],
  );
  const props: [string, string, boolean, string][] = [
    ["Description", "text", false, ""],
    ["Category", "pick", false, "General\nElectrical\nMechanical\nCivil"],
    ["Customer", "text", false, ""],
  ];
  for (let i = 0; i < props.length; i += 1) {
    const [name, valueType, required, pick] = props[i]!;
    try {
      await sql.query(
        `insert into drawing_property_defs (shop_id, name, value_type, required, pick_list, sort_order)
         values ($1, $2, $3, $4, $5, $6)`,
        [shopId, name, valueType, required, pick, i],
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  const stateNames = ["WIP", "Review", "Released", "Obsolete"];
  for (let i = 0; i < stateNames.length; i += 1) {
    try {
      await sql.query(`insert into drawing_states (shop_id, name, sort_order) values ($1, $2, $3)`, [
        shopId,
        stateNames[i],
        i,
      ]);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  const states = await sql.query<{ id: string | number; name: string }>(
    `select id, name from drawing_states where shop_id = $1 and deleted_at is null`,
    [shopId],
  );
  const idOf = (name: string) => states.find((state) => state.name === name)?.id;
  const edges: [string, string, string][] = [
    ["WIP", "Review", "edit"],
    ["WIP", "Review", "admin"],
    ["Review", "WIP", "edit"],
    ["Review", "WIP", "admin"],
    ["Review", "Released", "admin"],
    ["Released", "Obsolete", "admin"],
    ["Obsolete", "WIP", "admin"],
  ];
  for (const [from, to, role] of edges) {
    const fromId = idOf(from);
    const toId = idOf(to);
    if (fromId == null || toId == null) continue;
    await sql.query(
      `insert into drawing_state_moves (shop_id, from_state_id, to_state_id, role_key)
       values ($1, $2, $3, $4)
       on conflict do nothing`,
      [shopId, fromId, toId, role],
    );
  }
}

export type StructureFolder = { id: string; parentId: string | null; name: string; holdsDrawings: boolean };
export type VaultStructure = {
  folders: StructureFolder[];
  templates: { id: string; name: string; tree: string }[];
  scheme: { prefix: string; separator: string; width: number; nextSeq: string };
  properties: { id: string; name: string; valueType: string; required: boolean; pickList: string }[];
  states: { id: string; name: string; sort: number }[];
  moves: { fromId: string; toId: string; role: string }[];
};

export async function readVaultStructure(sql: Sql, actor: VaultActor): Promise<EngineeringNotFound | VaultStructure> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canImportDrawings(actor)) throw new Error(DENIED);
  await ensureVaultStructure(sql, actor.shopId, actor.userId);
  const folders = await sql.query<{ id: string | number; parent_id: string | number | null; name: string }>(
    `select id, parent_id, name from drawing_folders
      where shop_id = $1 and deleted_at is null
      order by sort_order, name, id`,
    [actor.shopId],
  );
  const held = await sql.query<{ folder_id: string | number }>(
    `select distinct folder_id from drawings where shop_id = $1 and deleted_at is null and folder_id is not null`,
    [actor.shopId],
  );
  const heldIds = new Set(held.map((row) => String(row.folder_id)));
  const templates = await sql.query<{ id: string | number; name: string; tree: string }>(
    `select id, name, tree from drawing_folder_templates where shop_id = $1 and deleted_at is null order by name`,
    [actor.shopId],
  );
  const scheme = await sql.query<{ prefix: string; separator: string; sequence_width: number; next_seq: string | number }>(
    `select prefix, separator, sequence_width, next_seq from drawing_number_schemes where shop_id = $1`,
    [actor.shopId],
  );
  const properties = await sql.query<{
    id: string | number;
    name: string;
    value_type: string;
    required: boolean;
    pick_list: string;
  }>(
    `select id, name, value_type, required, pick_list from drawing_property_defs
      where shop_id = $1 and deleted_at is null order by sort_order, id`,
    [actor.shopId],
  );
  const states = await sql.query<{ id: string | number; name: string; sort_order: number }>(
    `select id, name, sort_order from drawing_states where shop_id = $1 and deleted_at is null order by sort_order, id`,
    [actor.shopId],
  );
  const moves = await sql.query<{ from_state_id: string | number; to_state_id: string | number; role_key: string }>(
    `select from_state_id, to_state_id, role_key from drawing_state_moves where shop_id = $1 order by id`,
    [actor.shopId],
  );
  const schemeRow = scheme[0];
  return {
    folders: folders.map((row) => ({
      id: String(row.id),
      parentId: row.parent_id == null ? null : String(row.parent_id),
      name: row.name,
      holdsDrawings: heldIds.has(String(row.id)),
    })),
    templates: templates.map((row) => ({ id: String(row.id), name: row.name, tree: row.tree })),
    scheme: {
      prefix: schemeRow?.prefix ?? "DWG",
      separator: schemeRow?.separator ?? "-",
      width: schemeRow?.sequence_width ?? 4,
      nextSeq: String(schemeRow?.next_seq ?? 1),
    },
    properties: properties.map((row) => ({
      id: String(row.id),
      name: row.name,
      valueType: row.value_type,
      required: Boolean(row.required),
      pickList: row.pick_list,
    })),
    states: states.map((row) => ({ id: String(row.id), name: row.name, sort: row.sort_order })),
    moves: moves.map((row) => ({
      fromId: String(row.from_state_id),
      toId: String(row.to_state_id),
      role: row.role_key,
    })),
  };
}

export async function allocateDrawingNumber(sql: Sql, shopId: string, userId: string): Promise<string> {
  await ensureVaultStructure(sql, shopId, userId);
  const rows = await sql.query<{ prefix: string; separator: string; sequence_width: number; next_seq: string | number }>(
    `update drawing_number_schemes
        set next_seq = next_seq + 1, updated_at = now()
      where shop_id = $1
      returning prefix, separator, sequence_width, next_seq`,
    [shopId],
  );
  const row = rows[0];
  if (!row) throw new Error("The number scheme is missing.");
  const issued = Number(row.next_seq) - 1;
  return formatDrawingNumber(row.prefix, row.separator, row.sequence_width, issued);
}

/** Point a new drawing at the first lifecycle state when the shop has one. */
export async function stampNewDrawing(sql: Sql, actor: VaultActor, drawingId: string | number): Promise<void> {
  await ensureVaultStructure(sql, actor.shopId, actor.userId);
  const states = await sql.query<{ id: string | number; name: string }>(
    `select id, name from drawing_states where shop_id = $1 and deleted_at is null order by sort_order, id limit 1`,
    [actor.shopId],
  );
  if (!states[0]) return;
  await sql.query(
    `update drawings set state_id = $3, updated_at = now()
      where id = $1 and shop_id = $2 and state_id is null`,
    [drawingId, actor.shopId, states[0].id],
  );
}

function guard(actor: VaultActor) {
  if (!canImportDrawings(actor)) throw new Error(DENIED);
}

/** New folder, rename, and move. Edit can arrange. View is 403. No Engineering access is 404. */
function arrangeGate(actor: VaultActor): EngineeringNotFound | undefined {
  if (!canViewDrawings(actor) && !canImportDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor) && !canImportDrawings(actor)) throw new DrawingForbidden();
  return undefined;
}

export async function saveNumberScheme(
  sql: Sql,
  actor: VaultActor,
  input: { prefix: string; separator: string; width: number; nextSeq: number },
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const prefix = input.prefix.trim();
  const separator = input.separator;
  if (prefix.length > 20 || /[\\/]/.test(prefix)) throw new Error("Prefix is too long.");
  if (separator.length > 3 || /[\\/]/.test(separator)) throw new Error("Separator is too long.");
  if (!Number.isInteger(input.width) || input.width < 1 || input.width > 10) throw new Error("Sequence width is from 1 to 10.");
  if (!Number.isInteger(input.nextSeq) || input.nextSeq < 1) throw new Error("The next number has to be 1 or more.");
  await ensureVaultStructure(sql, actor.shopId, actor.userId);
  const current = await sql.query<{ next_seq: string | number }>(
    `select next_seq from drawing_number_schemes where shop_id = $1`,
    [actor.shopId],
  );
  if (current[0] && input.nextSeq < Number(current[0].next_seq)) throw new Error("The next number cannot go backwards.");
  await sql.query(
    `insert into drawing_number_schemes (shop_id, prefix, separator, sequence_width, next_seq)
     values ($1, $2, $3, $4, $5)
     on conflict (shop_id) do update set
       prefix = excluded.prefix,
       separator = excluded.separator,
       sequence_width = excluded.sequence_width,
       next_seq = excluded.next_seq,
       updated_at = now()`,
    [actor.shopId, prefix, separator, input.width, input.nextSeq],
  );
  await audit(sql, actor, "structure.scheme", `${prefix}${separator}${input.nextSeq}`);
  return { ok: true };
}

async function folderInShop(sql: Sql, shopId: string, folderId: string): Promise<boolean> {
  const rows = await sql.query<{ id: number }>(
    `select id from drawing_folders where id = $1 and shop_id = $2 and deleted_at is null`,
    [folderId, shopId],
  );
  return Boolean(rows[0]);
}

export async function addFolder(
  sql: Sql,
  actor: VaultActor,
  input: { parentId: string | null; name: string },
): Promise<EngineeringNotFound | { id: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  const denied = arrangeGate(actor);
  if (denied) return denied;
  const name = cleanFolderName(input.name);
  if (input.parentId && !(await folderInShop(sql, actor.shopId, input.parentId))) throw new Error(MISSING);
  try {
    const rows = await sql.query<{ id: string | number }>(
      `insert into drawing_folders (shop_id, parent_id, name, created_by) values ($1, $2::bigint, $3, $4) returning id`,
      [actor.shopId, input.parentId, name, actor.userId],
    );
    await audit(sql, actor, "structure.folder", `add ${name}`);
    return { id: String(rows[0]!.id) };
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("A folder with that name is already there.");
    throw err;
  }
}

export async function renameFolder(
  sql: Sql,
  actor: VaultActor,
  input: { folderId: string; name: string },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  const denied = arrangeGate(actor);
  if (denied) return denied;
  const name = cleanFolderName(input.name);
  if (!(await folderInShop(sql, actor.shopId, input.folderId))) throw new Error(MISSING);
  if (await folderHoldsDrawings(sql, actor.shopId, input.folderId)) {
    await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.structure", grantId, env, `folder:${input.folderId}`);
  }
  try {
    await sql.query(
      `update drawing_folders set name = $3, updated_at = now() where id = $1 and shop_id = $2 and deleted_at is null`,
      [input.folderId, actor.shopId, name],
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("A folder with that name is already there.");
    throw err;
  }
  await audit(sql, actor, "structure.folder", `rename ${name}`);
  return { ok: true };
}

export async function moveFolder(
  sql: Sql,
  actor: VaultActor,
  input: { folderId: string; parentId: string | null },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  const denied = arrangeGate(actor);
  if (denied) return denied;
  if (!(await folderInShop(sql, actor.shopId, input.folderId))) throw new Error(MISSING);
  if (input.parentId) {
    if (input.parentId === input.folderId) throw new Error("A folder cannot sit inside itself.");
    if (!(await folderInShop(sql, actor.shopId, input.parentId))) throw new Error(MISSING);
    const chain = await sql.query<{ id: string | number }>(
      `with recursive up as (
         select id, parent_id from drawing_folders where id = $1 and shop_id = $2 and deleted_at is null
         union all
         select f.id, f.parent_id from drawing_folders f
           join up u on f.id = u.parent_id
          where f.shop_id = $2 and f.deleted_at is null
       )
       select id from up`,
      [input.parentId, actor.shopId],
    );
    if (chain.some((row) => String(row.id) === input.folderId)) throw new Error("A folder cannot sit inside itself.");
  }
  if (await folderHoldsDrawings(sql, actor.shopId, input.folderId)) {
    await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.structure", grantId, env, `folder:${input.folderId}`);
  }
  await sql.query(
    `update drawing_folders set parent_id = $3::bigint, updated_at = now() where id = $1 and shop_id = $2 and deleted_at is null`,
    [input.folderId, actor.shopId, input.parentId],
  );
  await audit(sql, actor, "structure.move", input.parentId ? `to ${input.parentId}` : "to root");
  return { ok: true };
}

export async function removeFolder(
  sql: Sql,
  actor: VaultActor,
  folderId: string,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor) && !canImportDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canImportDrawings(actor)) throw new DrawingForbidden();
  if (!(await folderInShop(sql, actor.shopId, folderId))) throw new Error(MISSING);
  const kids = await sql.query<{ n: number }>(
    `select count(*)::int as n from drawing_folders where shop_id = $1 and parent_id = $2 and deleted_at is null`,
    [actor.shopId, folderId],
  );
  if (Number(kids[0]?.n ?? 0) > 0) throw new Error(FOLDER_HAS_CHILDREN);
  if (await folderHoldsDrawings(sql, actor.shopId, folderId)) throw new Error(IN_USE);
  await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.structure", grantId, env, `folder:${folderId}`);
  await sql.query(
    `update drawing_folders set deleted_at = now(), updated_at = now() where id = $1 and shop_id = $2 and deleted_at is null`,
    [folderId, actor.shopId],
  );
  await audit(sql, actor, "structure.delete", `folder ${folderId}`);
  return { ok: true };
}

function liveCheckout(by: string | null, exp: string | Date | null): boolean {
  const holder = (by ?? "").trim();
  if (!holder) return false;
  if (exp == null) return true;
  const at = new Date(exp).getTime();
  if (!Number.isFinite(at)) return true;
  return at > Date.now();
}

/**
 * Soft-delete the selected folders and drawings.
 * A folder id expands to that folder's own subfolders and the drawings in them.
 * A drawing id that is not inside one of those folders is deleted on its own.
 * Nothing else is touched. A checked-out drawing stops the whole delete.
 */
export async function trashVaultSelection(
  sql: Sql,
  actor: VaultActor,
  input: { folderIds: readonly string[]; fileIds: readonly string[] },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  const settings = canEditVaultSettings(actor);
  if (!canViewDrawings(actor) && !settings) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor) && !settings) throw new DrawingForbidden();
  const folderIds = [...new Set(input.folderIds.map((id) => id.trim()).filter(Boolean))];
  const fileIds = [...new Set(input.fileIds.map((id) => id.trim()).filter(Boolean))];
  if (!folderIds.length && !fileIds.length) throw new Error("Select a folder or a drawing to delete.");
  if (folderIds.length) {
    const found = await sql.query<{ id: string | number }>(
      `select id from drawing_folders
        where shop_id = $1 and deleted_at is null and id::text = any($2::text[])`,
      [actor.shopId, folderIds],
    );
    if (found.length !== folderIds.length) throw new Error(MISSING);
  }
  if (fileIds.length) {
    const found = await sql.query<{ id: string | number }>(
      `select id from drawings
        where shop_id = $1 and deleted_at is null and id::text = any($2::text[])`,
      [actor.shopId, fileIds],
    );
    if (found.length !== fileIds.length) throw new Error(MISSING);
  }
  const drawings = await sql.query<{
    id: string | number;
    name: string;
    checked_out_by: string | null;
    checkout_expires_at: string | Date | null;
  }>(
    `with recursive tree as (
       select id from drawing_folders
        where shop_id = $1 and deleted_at is null and id::text = any($2::text[])
       union
       select f.id from drawing_folders f
         join tree t on f.parent_id = t.id
        where f.shop_id = $1 and f.deleted_at is null
     )
     select d.id,
            coalesce(nullif(d.drawing_number, ''), nullif(d.title, ''), 'Drawing') as name,
            d.checked_out_by, d.checkout_expires_at
       from drawings d
      where d.shop_id = $1 and d.deleted_at is null
        and (
          d.folder_id in (select id from tree)
          or d.id::text = any($3::text[])
        )`,
    [actor.shopId, folderIds, fileIds],
  );
  const held = drawings.filter((row) => liveCheckout(row.checked_out_by, row.checkout_expires_at)).map((row) => row.name);
  const block = vaultCheckoutDeleteBlock(held);
  if (block) throw new Error(block);
  await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.delete", grantId, env, vaultDeleteScope(folderIds, fileIds));
  if (drawings.length) {
    await sql.query(
      `update drawings set deleted_at = now(), deleted_by = $3, updated_at = now()
        where shop_id = $1 and deleted_at is null and id::text = any($2::text[])`,
      [actor.shopId, drawings.map((row) => String(row.id)), actor.userId],
    );
  }
  const folders = folderIds.length
    ? await sql.query<{ id: string | number; name: string }>(
        `with recursive tree as (
           select id, name from drawing_folders
            where shop_id = $1 and deleted_at is null and id::text = any($2::text[])
           union
           select f.id, f.name from drawing_folders f
             join tree t on f.parent_id = t.id
            where f.shop_id = $1 and f.deleted_at is null
         )
         update drawing_folders set deleted_at = now(), updated_at = now()
          where shop_id = $1 and deleted_at is null and id in (select id from tree)
          returning id, name`,
        [actor.shopId, folderIds],
      )
    : [];
  if (folderIds.length && !folders.length) throw new Error(MISSING);
  const detail = [...folders.map((row) => row.name), ...drawings.map((row) => row.name)].join(", ").slice(0, 500);
  await audit(sql, actor, "folder.trash", detail || "selection");
  return { ok: true };
}

/** Edit (and admin) soft-delete a folder and what is inside it. An empty folder still asks for step-up. */
export async function trashFolder(
  sql: Sql,
  actor: VaultActor,
  folderId: string,
  grantId = "",
  env: Env = {},
): Promise<EngineeringNotFound | { ok: true }> {
  return trashVaultSelection(sql, actor, { folderIds: [folderId], fileIds: [] }, grantId, env);
}

/** Admin puts a trashed folder back. A missing parent lands it at the vault root. */
export async function restoreFolder(
  sql: Sql,
  actor: VaultActor,
  folderId: string,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor) && !canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canEditVaultSettings(actor)) throw new DrawingForbidden();
  await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.restore", grantId, env, `folder:${folderId}`);
  const found = await sql.query<{ parent_id: string | number | null; name: string }>(
    `select parent_id, name from drawing_folders
      where id = $1 and shop_id = $2 and deleted_at is not null`,
    [folderId, actor.shopId],
  );
  if (!found[0]) throw new Error(MISSING);
  const rawParent = found[0].parent_id == null ? null : String(found[0].parent_id);
  const parentLive = rawParent ? await folderInShop(sql, actor.shopId, rawParent) : false;
  const parentId = restoreParent(rawParent, parentLive);
  const siblings = await sql.query<{ name: string }>(
    `select name from drawing_folders
      where shop_id = $1 and deleted_at is null and parent_id is not distinct from $2::bigint`,
    [actor.shopId, parentId],
  );
  const name = freeName(found[0].name, siblings.map((row) => row.name), "move");
  if (name.length > 80) throw new Error(EMPTY_NAME);
  try {
    await sql.query(
      `update drawing_folders
          set deleted_at = null, parent_id = $3::bigint, name = $4, updated_at = now()
        where id = $1 and shop_id = $2 and deleted_at is not null`,
      [folderId, actor.shopId, parentId, name],
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("A folder with that name is already there.");
    throw err;
  }
  await audit(sql, actor, "folder.restore", name);
  return { ok: true };
}

type TreeNode = { name: string; children?: TreeNode[] };

function asTree(value: unknown, depth: number): TreeNode[] {
  if (!Array.isArray(value) || depth > 6) throw new Error("That template is not a folder list.");
  if (value.length > 40) throw new Error("That template has too many folders.");
  return value.map((node) => {
    if (!node || typeof node !== "object") throw new Error("That template is not a folder list.");
    const name = cleanFolderName(String((node as { name?: unknown }).name ?? ""));
    const children = (node as { children?: unknown }).children;
    return { name, children: children == null ? [] : asTree(children, depth + 1) };
  });
}

export async function addTemplate(
  sql: Sql,
  actor: VaultActor,
  input: { name: string; tree: string },
): Promise<EngineeringNotFound | { id: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const name = input.name.trim();
  if (!name || name.length > 80) throw new Error(EMPTY_NAME);
  const tree = JSON.stringify(asTree(JSON.parse(input.tree) as unknown, 0));
  try {
    const rows = await sql.query<{ id: string | number }>(
      `insert into drawing_folder_templates (shop_id, name, tree, created_by) values ($1, $2, $3, $4) returning id`,
      [actor.shopId, name, tree, actor.userId],
    );
    await audit(sql, actor, "structure.template", `add ${name}`);
    return { id: String(rows[0]!.id) };
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("A template with that name is already there.");
    if (err instanceof SyntaxError) throw new Error("That template is not a folder list.");
    throw err;
  }
}

export async function removeTemplate(
  sql: Sql,
  actor: VaultActor,
  templateId: string,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.structure", grantId, env, `template:${templateId}`);
  const rows = await sql.query<{ id: number }>(
    `update drawing_folder_templates set deleted_at = now()
      where id = $1 and shop_id = $2 and deleted_at is null returning id`,
    [templateId, actor.shopId],
  );
  if (!rows[0]) throw new Error(MISSING);
  await audit(sql, actor, "structure.delete", `template ${templateId}`);
  return { ok: true };
}

export async function applyTemplate(
  sql: Sql,
  actor: VaultActor,
  input: { templateId: string; parentId: string | null },
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  if (input.parentId && !(await folderInShop(sql, actor.shopId, input.parentId))) throw new Error(MISSING);
  const rows = await sql.query<{ tree: string; name: string }>(
    `select tree, name from drawing_folder_templates where id = $1 and shop_id = $2 and deleted_at is null`,
    [input.templateId, actor.shopId],
  );
  if (!rows[0]) throw new Error(MISSING);
  const nodes = asTree(JSON.parse(rows[0].tree) as unknown, 0);
  async function place(parent: string | null, list: TreeNode[]): Promise<void> {
    for (const node of list) {
      let id: string;
      const existing = await sql.query<{ id: string | number }>(
        `select id from drawing_folders
          where shop_id = $1 and deleted_at is null and lower(name) = lower($2)
            and parent_id is not distinct from $3::bigint`,
        [actor.shopId, node.name, parent],
      );
      if (existing[0]) id = String(existing[0].id);
      else {
        const created = await addFolder(sql, actor, { parentId: parent, name: node.name });
        if (!created || !("id" in created)) return;
        id = created.id;
      }
      if (node.children?.length) await place(id, node.children);
    }
  }
  await place(input.parentId, nodes);
  await audit(sql, actor, "structure.template", `apply ${rows[0].name}`);
  return { ok: true };
}

export async function addProperty(
  sql: Sql,
  actor: VaultActor,
  input: { name: string; valueType: "text" | "number" | "date" | "pick"; required: boolean; pickList: string },
): Promise<EngineeringNotFound | { id: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const name = input.name.trim();
  if (!name || name.length > 60) throw new Error("Property name is empty or too long.");
  try {
    const rows = await sql.query<{ id: string | number }>(
      `insert into drawing_property_defs (shop_id, name, value_type, required, pick_list)
       values ($1, $2, $3, $4, $5) returning id`,
      [actor.shopId, name, input.valueType, input.required, input.pickList.slice(0, 1000)],
    );
    await audit(sql, actor, "structure.property", `add ${name}`);
    return { id: String(rows[0]!.id) };
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("A property with that name is already there.");
    throw err;
  }
}

export async function removeProperty(
  sql: Sql,
  actor: VaultActor,
  propertyId: string,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.structure", grantId, env, `property:${propertyId}`);
  const rows = await sql.query<{ id: number }>(
    `update drawing_property_defs set deleted_at = now()
      where id = $1 and shop_id = $2 and deleted_at is null returning id`,
    [propertyId, actor.shopId],
  );
  if (!rows[0]) throw new Error(MISSING);
  await audit(sql, actor, "structure.delete", `property ${propertyId}`);
  return { ok: true };
}

export async function addState(
  sql: Sql,
  actor: VaultActor,
  name: string,
): Promise<EngineeringNotFound | { id: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const clean = name.trim();
  if (!clean || clean.length > 40) throw new Error("State name is empty or too long.");
  try {
    const rows = await sql.query<{ id: string | number }>(
      `insert into drawing_states (shop_id, name, sort_order)
       values ($1, $2, (select coalesce(max(sort_order), 0) + 1 from drawing_states where shop_id = $1))
       returning id`,
      [actor.shopId, clean],
    );
    await audit(sql, actor, "structure.state", `add ${clean}`);
    return { id: String(rows[0]!.id) };
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("A state with that name is already there.");
    throw err;
  }
}

export async function removeState(
  sql: Sql,
  actor: VaultActor,
  stateId: string,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const used = await sql.query<{ n: number }>(
    `select count(*)::int as n from drawings where shop_id = $1 and state_id = $2 and deleted_at is null`,
    [actor.shopId, stateId],
  );
  if (Number(used[0]?.n ?? 0) > 0) throw new Error(IN_USE);
  await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.structure", grantId, env, `state:${stateId}`);
  const rows = await sql.query<{ id: number }>(
    `update drawing_states set deleted_at = now() where id = $1 and shop_id = $2 and deleted_at is null returning id`,
    [stateId, actor.shopId],
  );
  if (!rows[0]) throw new Error(MISSING);
  await audit(sql, actor, "structure.delete", `state ${stateId}`);
  return { ok: true };
}

export async function saveStateMoves(
  sql: Sql,
  actor: VaultActor,
  moves: { fromId: string; toId: string; role: "edit" | "admin" }[],
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const states = await sql.query<{ id: string | number }>(
    `select id from drawing_states where shop_id = $1 and deleted_at is null`,
    [actor.shopId],
  );
  const ids = new Set(states.map((row) => String(row.id)));
  for (const move of moves) {
    if (!ids.has(move.fromId) || !ids.has(move.toId) || move.fromId === move.toId) throw new Error(MISSING);
    if (move.role !== "edit" && move.role !== "admin") throw new Error(MISSING);
  }
  await sql.query(`delete from drawing_state_moves where shop_id = $1`, [actor.shopId]);
  for (const move of moves) {
    await sql.query(
      `insert into drawing_state_moves (shop_id, from_state_id, to_state_id, role_key) values ($1, $2, $3, $4)`,
      [actor.shopId, move.fromId, move.toId, move.role],
    );
  }
  await audit(sql, actor, "structure.moves", `${moves.length} edges`);
  return { ok: true };
}

export async function moveDrawingState(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId: string; stateId: string },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (engineeringDeskLevel(actor) === "none") return ENGINEERING_NOT_FOUND;
  const level = engineeringDeskLevel(actor);
  const drawings = await sql.query<{ state_id: string | number | null }>(
    `select state_id from drawings where id = $1 and shop_id = $2 and deleted_at is null`,
    [input.drawingId, actor.shopId],
  );
  if (!drawings[0]) throw new Error(MISSING);
  const fromId = drawings[0].state_id == null ? "" : String(drawings[0].state_id);
  if (fromId === input.stateId) return { ok: true };
  const roles = await sql.query<{ role_key: string }>(
    `select role_key from drawing_state_moves
      where shop_id = $1 and from_state_id = $2 and to_state_id = $3`,
    [actor.shopId, fromId || null, input.stateId],
  );
  if (!fromId || !roleMayMove(level, roles.map((row) => row.role_key))) throw new Error(DENIED);
  await requireMajorStepUp(sql.query.bind(sql), actor.userId, "drawing.structure", grantId, env, String(input.drawingId));
  const states = await sql.query<{ name: string }>(
    `select name from drawing_states where id = $1 and shop_id = $2 and deleted_at is null`,
    [input.stateId, actor.shopId],
  );
  if (!states[0]) throw new Error(MISSING);
  const mapped = workflowStatusForState(states[0].name);
  await sql.query(
    `update drawing_revisions set revision_status = $3
      where drawing_id = $1 and shop_id = $2 and deleted_at is null`,
    [input.drawingId, actor.shopId, mapped],
  );
  const live = await sql.query<{ revision_status: string }>(
    `select revision_status from drawing_revisions
      where drawing_id = $1 and shop_id = $2 and deleted_at is null`,
    [input.drawingId, actor.shopId],
  );
  const status = live.length ? drawingStatusFromRevisions(live.map((row) => row.revision_status)) : mapped;
  await sql.query(
    `update drawings set state_id = $3, status = $4, updated_at = now() where id = $1 and shop_id = $2`,
    [input.drawingId, actor.shopId, input.stateId, status],
  );
  await audit(sql, actor, "structure.state", states[0].name, input.drawingId);
  return { ok: true };
}
