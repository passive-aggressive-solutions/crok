/**
 * A draft estimate can be edited. Publish submits that revision and holds it.
 * Create revision opens the next draft on the same estimate, or copies a won
 * record into a new estimate. Accept copies the estimate onto its job, then
 * the won copy is the documentation record and takes no further edit.
 * An active or closed job does not use this guard.
 */

import { copyCostBlocks } from "./cost-blocks-db.ts";
import { copyEstimateSections } from "./estimate-sections-db.ts";
import { copyProjectSchedule } from "./section-schedule-core.ts";

export const PUBLISHED_REVISION_LOCK =
  "This revision was submitted. Create a revision to change it.";

export const ACCEPTED_ESTIMATE_LOCK =
  "This estimate was accepted. Create a revision to change it.";

/** The won copy is the documentation record. Later changes belong on the job. */
export const WON_ESTIMATE_LOCK =
  "This estimate was won and is locked. Changes belong on the job.";

/** The notes checkbox sends this code when the proposal or its section is locked. */
export const PROPOSAL_LOCKED_CODE = "proposal_locked";

export const PROPOSAL_LOCKED_HINT = "Proposal is locked. Unlock the proposal to change this.";

export function proposalLockedError(): Error {
  const err = new Error(PROPOSAL_LOCKED_HINT);
  err.name = "ProposalLockedError";
  return Object.assign(err, { code: PROPOSAL_LOCKED_CODE, status: 409, statusCode: 409 });
}

export function isProposalLockedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const row = err as { code?: unknown; message?: unknown };
  if (row.code === PROPOSAL_LOCKED_CODE) return true;
  const message = typeof row.message === "string" ? row.message : "";
  return message.includes(PROPOSAL_LOCKED_HINT);
}

/** Screen-reader name for the lock icon. Not the visible sentence. */
export const PUBLISHED_LOCK_LABEL = "Submitted revision is locked";
export const ACCEPTED_LOCK_LABEL = "Accepted estimate is locked";

/** Conflict: the won documentation copy refuses the write. */
export class EstimateLockError extends Error {
  readonly status = 409;
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "EstimateLockError";
  }
}

export type BidState = "draft" | "published" | "accepted";

export type LockQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export function bidStateOf(value: string | null | undefined): BidState {
  if (value === "published" || value === "accepted") return value;
  return "draft";
}

export function estimateIsOpen(status: string | null | undefined): boolean {
  return (status ?? "") === "estimate";
}

/** A draft estimate. A job is not a draft, and a submitted or accepted bid is not a draft. */
export function proposalIsEditable(status: string | null | undefined, bidState?: string | null): boolean {
  return estimateIsOpen(status) && bidStateOf(bidState) === "draft";
}

/** True on a submitted or accepted estimate. A job is never held by the bid. */
export function bidIsHeld(status: string | null | undefined, bidState?: string | null): boolean {
  return estimateIsOpen(status) && bidStateOf(bidState) !== "draft";
}

/** Proposal layout can change until the estimate is accepted. It does not change numbers. */
export function proposalDisplayEditable(status: string | null | undefined, bidState?: string | null): boolean {
  if (wonCopyIsLocked(status)) return false;
  if (!estimateIsOpen(status)) return false;
  return bidStateOf(bidState) !== "accepted";
}

/** The projects row created when an estimate is marked won. Active and closed jobs are not this copy. */
export function wonCopyIsLocked(status: string | null | undefined): boolean {
  return (status ?? "") === "won";
}

/** Submitted, accepted, or the won documentation copy. */
export function proposalRecordLocked(status: string | null | undefined, bidState?: string | null): boolean {
  return bidIsHeld(status, bidState) || wonCopyIsLocked(status);
}

export function lockLabel(bidState?: string | null): string {
  return bidStateOf(bidState) === "published" ? PUBLISHED_LOCK_LABEL : ACCEPTED_LOCK_LABEL;
}

export function lockNote(bidState?: string | null): string {
  return bidStateOf(bidState) === "published" ? PUBLISHED_REVISION_LOCK : ACCEPTED_ESTIMATE_LOCK;
}

/**
 * Refuses a proposal write on a won copy, a submitted revision, or an accepted estimate.
 * An active or closed job is not the estimate, so this returns.
 * Winning still copies onto the job first; this guard runs on later edits.
 */
export function assertProposalEditable(status: string | null | undefined, bidState?: string | null): void {
  if (wonCopyIsLocked(status)) throw new EstimateLockError(WON_ESTIMATE_LOCK);
  if (!estimateIsOpen(status)) return;
  const state = bidStateOf(bidState);
  if (state === "draft") return;
  if (state === "published") throw new Error(PUBLISHED_REVISION_LOCK);
  throw new Error(ACCEPTED_ESTIMATE_LOCK);
}

/** @deprecated Use assertProposalEditable. Kept so older call sites still name the guard. */
export function assertEstimateOpen(status: string | null | undefined, bidState?: string | null): void {
  assertProposalEditable(status, bidState);
}

export type CopiedEstimate = { id: number; number: string };

/**
 * Copy an accepted estimate, or a won documentation copy, into a new open
 * estimate. The source row is not updated. Returns null when the new number
 * is already taken.
 */
export async function copyAcceptedEstimate(
  query: LockQuery,
  input: { sourceId: number; year: number; seq: number; number: string; actorUserId: string },
): Promise<CopiedEstimate | null> {
  const locked = await query<{ id: number; status: string; bid_state: string | null }>(
    `select id, status, bid_state from projects where id = $1 for update`,
    [input.sourceId],
  );
  const source = locked[0];
  if (!source) throw new Error("Estimate not found");
  if (source.status !== "won" && source.bid_state !== "accepted") {
    throw new Error("This estimate is still open. Publish a revision.");
  }

  const miscCols = await query<{ column_name: string }>(
    `select table_name, column_name from information_schema.columns
      where table_schema = 'public'
        and ((table_name = 'projects' and column_name in ('misc_pct', 'bid_due'))
          or (table_name = 'line_items' and column_name in ('misc_applies', 'misc_base', 'misc_resolved')))`,
  );
  const projectExtra = [
    miscCols.some((col) => col.column_name === "misc_pct") ? "misc_pct" : "",
    miscCols.some((col) => col.column_name === "bid_due") ? "bid_due" : "",
  ].filter(Boolean);
  const projectMisc = projectExtra.length ? `, ${projectExtra.join(", ")}` : "";
  const lineMisc = miscCols.some((col) => col.column_name === "misc_applies");
  const lineMiscBase = miscCols.some((col) => col.column_name === "misc_base");
  const lineResolved = miscCols.some((col) => col.column_name === "misc_resolved");
  const made = await query<{ id: number }>(
    `insert into projects (
       user_id, year, seq, number, name, client, crm_account_id, description,
       overhead_pct, profit_pct, tax_pct, tax_exempt,
       business_pct, business_tabs,
       print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
       terms_id, print_logo_id, pm_owner, pm_notes,
       accred_logo_ids, accred_placement, is_test, created_by, status, revised_from, proposal_show
       ${projectMisc}
     )
     select user_id, $2, $3, $4, name, client, crm_account_id, description,
            overhead_pct, profit_pct, tax_pct, tax_exempt,
            business_pct, business_tabs,
            print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
            terms_id, print_logo_id, pm_owner, pm_notes,
            accred_logo_ids, accred_placement, is_test, $5, 'estimate', id, proposal_show
            ${projectMisc}
       from projects
      where id = $1
     on conflict (user_id, number) do nothing
     returning id`,
    [input.sourceId, input.year, input.seq, input.number, input.actorUserId],
  );
  const id = Number(made[0]?.id ?? 0);
  if (!id) return null;

  const lists = await query<{ id: number; user_id: string; name: string; sort_order: number; created_by: string }>(
    `select id, user_id, name, sort_order, created_by from part_lists where project_id = $1 order by id`,
    [input.sourceId],
  );
  const listIds = new Map<number, number>();
  for (const list of lists) {
    const next = await query<{ id: number }>(
      `insert into part_lists (user_id, project_id, name, sort_order, created_by)
       values ($1, $2, $3, $4, $5)
       returning id`,
      [list.user_id, id, list.name, list.sort_order, list.created_by],
    );
    if (next[0]) listIds.set(Number(list.id), Number(next[0].id));
  }

  const sectionIds = await copyEstimateSections(query, input.sourceId, id);

  const lines = await query<{
    user_id: string;
    section: string;
    part_number: string;
    description: string;
    qty: number;
    unit: string;
    unit_cost: number;
    sort_order: number;
    part_list_id: number | null;
    line_notes: string | null;
    source_format: string | null;
    estimate_section_id: number | null;
    price_list: string | null;
    eng_hours: number;
    eng_ot_hours: number;
    shop_hours: number;
    su_db_hours: number;
    su_db_ot_hours: number;
    sb_hours: number;
    sb_ot_hours: number;
    shop_wire_hours: number;
    misc_applies?: boolean | null;
    misc_base?: number | null;
    misc_resolved?: boolean | null;
  }>(
    `select user_id, section, part_number, description, qty, unit, unit_cost, sort_order,
            part_list_id, line_notes, source_format, estimate_section_id, price_list,
            eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours
            ${lineMisc ? ", misc_applies" : ""}
            ${lineMiscBase ? ", misc_base" : ""}
            ${lineResolved ? ", misc_resolved" : ""}
       from line_items where project_id = $1 order by sort_order, id`,
    [input.sourceId],
  );
  for (const line of lines) {
    const partListId = line.part_list_id == null ? null : (listIds.get(Number(line.part_list_id)) ?? null);
    const sectionId = line.estimate_section_id == null ? null : (sectionIds.get(Number(line.estimate_section_id)) ?? null);
    await query(
      `insert into line_items (
         user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
         part_list_id, line_notes, purchased, source_format, estimate_section_id, price_list,
         eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours
         ${lineMisc ? ", misc_applies" : ""}
         ${lineMiscBase ? ", misc_base" : ""}
         ${lineResolved ? ", misc_resolved" : ""}
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22${
         [lineMisc, lineMiscBase, lineResolved].filter(Boolean).length
           ? `, ${[lineMisc, lineMiscBase, lineResolved]
               .map((on, index, all) => (on ? `$${23 + all.slice(0, index).filter(Boolean).length}` : ""))
               .filter(Boolean)
               .join(", ")}`
           : ""
       })`,
      [
        line.user_id,
        id,
        line.section,
        line.part_number,
        line.description,
        line.qty,
        line.unit,
        line.unit_cost,
        line.sort_order,
        partListId,
        line.line_notes ?? "",
        line.source_format,
        sectionId,
        line.price_list,
        Number(line.eng_hours) || 0,
        Number(line.eng_ot_hours) || 0,
        Number(line.shop_hours) || 0,
        Number(line.su_db_hours) || 0,
        Number(line.su_db_ot_hours) || 0,
        Number(line.sb_hours) || 0,
        Number(line.sb_ot_hours) || 0,
        Number(line.shop_wire_hours) || 0,
        ...(lineMisc ? [line.misc_applies === true] : []),
        ...(lineMiscBase ? [line.misc_base == null ? null : Number(line.misc_base)] : []),
        ...(lineResolved ? [line.misc_resolved === true] : []),
      ],
    );
  }

  await query(
    `insert into attachments (
       user_id, project_id, filename, content_type, size, is_text, data, volume_id, volume_key, file_sha256
     )
     select user_id, $2, filename, content_type, size, is_text, data, volume_id, volume_key, file_sha256
       from attachments where project_id = $1`,
    [input.sourceId, id],
  );

  await query(
    `insert into shop_files (
       user_id, filename, content_type, size, data, doc_class, rev, status,
       pocket_id, project_id, created_by, shop_id, host_id, sha256, volume_id, volume_shop
     )
     select user_id, filename, content_type, size, data, doc_class, rev, status,
            pocket_id, $2, created_by, shop_id, host_id, sha256, volume_id, volume_shop
       from shop_files where project_id = $1`,
    [input.sourceId, id],
  );

  await copyProjectSchedule(query, input.sourceId, id, sectionIds);
  await copyManagementSettings(query, input.sourceId, id);
  await copyCostBlocks(query, input.sourceId, id, false);

  return { id, number: input.number };
}

/**
 * The copy keeps the job's management method and percentage.
 * It does not copy held Lists rates, so a draft prices from the live links.
 * The source row is not updated.
 */
export async function copyManagementSettings(
  query: LockQuery,
  sourceId: number,
  destId: number,
): Promise<void> {
  const cols = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'projects' and column_name = 'inhouse_method'`,
  );
  if (!cols[0]) return;
  await query(
    `update projects dest
        set inhouse_method = src.inhouse_method,
            inhouse_pct = src.inhouse_pct,
            field_method = src.field_method,
            field_pct = src.field_pct
       from projects src
      where dest.id = $1 and src.id = $2`,
    [destId, sourceId],
  );
}
