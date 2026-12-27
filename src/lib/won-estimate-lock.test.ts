/**
 * A won estimate is the documentation copy. Every mutation that would change
 * it, or a row under it, is refused. A draft estimate stays editable. Copying
 * the won record creates a separate estimate. Acceptance still writes the job
 * copy itself; that copy is not a later edit.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  EstimateLockError,
  WON_ESTIMATE_LOCK,
  assertProposalEditable,
  copyAcceptedEstimate,
  proposalIsEditable,
  proposalRecordLocked,
  wonCopyIsLocked,
  type LockQuery,
} from "./accepted-estimate-lock.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

function slice(src: string, start: string): string {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `missing ${start}`);
  const rest = src.slice(at + start.length);
  const next = rest.search(/\nexport (const|async function|function|type|class) /);
  return src.slice(at, next < 0 ? src.length : at + start.length + next);
}

const GUARD = "assertProposalEditable";

describe("won estimate lock", () => {
  it("refuses a won copy with 409 and leaves a draft estimate editable", () => {
    assert.equal(wonCopyIsLocked("won"), true);
    assert.equal(wonCopyIsLocked("estimate"), false);
    assert.equal(wonCopyIsLocked("active"), false);
    assert.equal(wonCopyIsLocked("closed"), false);
    assert.equal(proposalIsEditable("estimate", "draft"), true);
    assert.equal(proposalIsEditable("estimate", null), true);
    assert.equal(proposalRecordLocked("estimate", "draft"), false);
    assert.equal(proposalRecordLocked("estimate", "published"), true);
    assert.equal(proposalRecordLocked("won", "draft"), true);
    assert.equal(proposalRecordLocked("active", "draft"), false);
    assert.doesNotThrow(() => assertProposalEditable("estimate", "draft"));
    assert.doesNotThrow(() => assertProposalEditable("estimate", null));
    assert.doesNotThrow(() => assertProposalEditable("active", "draft"));
    assert.doesNotThrow(() => assertProposalEditable("closed", "accepted"));
    for (const bid of ["draft", "published", "accepted", null]) {
      assert.throws(() => assertProposalEditable("won", bid), (err: unknown) => {
        assert.ok(err instanceof EstimateLockError);
        assert.equal(err.statusCode, 409);
        assert.equal(err.status, 409);
        assert.equal(err.message, WON_ESTIMATE_LOCK);
        return true;
      });
    }
  });

  it("walks every estimate mutation path and refuses a won estimate before the write", () => {
    const jobs = read("src/lib/jobs.ts");
    const paths: { file: string; symbol: string; before: string }[] = [
      { file: "src/lib/jobs.ts", symbol: "export const patchJob", before: "update projects set" },
      { file: "src/lib/jobs.ts", symbol: "export const addLine", before: "insert into line_items" },
      { file: "src/lib/jobs.ts", symbol: "export const updateLine", before: "update line_items set" },
      { file: "src/lib/jobs.ts", symbol: "export const deleteLine", before: "delete from line_items" },
      { file: "src/lib/jobs.ts", symbol: "export const addAttachment", before: "storeShopFile" },
      { file: "src/lib/jobs.ts", symbol: "export const finishShelfUpload", before: "storeShopFile" },
      { file: "src/lib/jobs.ts", symbol: "export const deleteAttachment", before: "removeShopFile" },
      { file: "src/lib/jobs.ts", symbol: "export const addSchedule", before: "insertScheduleItem" },
      { file: "src/lib/jobs.ts", symbol: "export const deleteSchedule", before: "removeScheduleItem" },
      { file: "src/lib/accreditation.ts", symbol: "export const setEstimateAccreditation", before: "update projects set" },
      { file: "src/lib/part-lists.ts", symbol: "export const createPartList", before: "insert into part_lists" },
      { file: "src/lib/part-lists.ts", symbol: "export const renamePartList", before: "update part_lists set" },
      { file: "src/lib/part-lists.ts", symbol: "export const deletePartList", before: "delete from part_lists" },
      { file: "src/lib/part-lists.ts", symbol: "export const addPartListLine", before: "insert into line_items" },
      { file: "src/lib/part-lists.ts", symbol: "export const updatePartListLine", before: "update line_items set" },
      { file: "src/lib/part-lists.ts", symbol: "export const deletePartListLine", before: "delete from line_items" },
      { file: "src/lib/part-lists.ts", symbol: "export const setPartLinePurchased", before: "update line_items set" },
      { file: "src/lib/shelf.ts", symbol: "export async function storeShopFile", before: "insert into shop_files" },
      { file: "src/lib/shelf.ts", symbol: "export async function removeShopFile", before: "delete from shop_files" },
      { file: "src/lib/revisions.ts", symbol: "export const publishRevision", before: "insert into estimate_revisions" },
      { file: "src/lib/contract-review-store.ts", symbol: "export async function openContractReview", before: "insert into contract_reviews" },
    ];
    for (const path of paths) {
      const body = slice(read(path.file), path.symbol);
      const guardAt = body.indexOf(GUARD);
      const writeAt = body.indexOf(path.before);
      assert.ok(guardAt >= 0, `${path.symbol} must call ${GUARD}`);
      assert.ok(writeAt > guardAt, `${path.symbol} must refuse a won estimate before ${path.before}`);
    }

    const sections = read("src/lib/estimate-sections.ts");
    const openDraft = slice(sections, "async function openDraft");
    assert.ok(openDraft.indexOf(GUARD) < openDraft.indexOf("return job"));
    for (const symbol of [
      "export const addEstimateSection",
      "export const addEstimateSections",
      "export const renameEstimateSection",
      "export const reorderEstimateSections",
      "export const reorderEstimateLines",
      "export const setAllSectionLocks",
      "export const removeEstimateSection",
    ]) {
      const body = slice(sections, symbol);
      assert.ok(body.indexOf("openDraft(") >= 0, symbol);
      if (
        symbol === "export const reorderEstimateSections" ||
        symbol === "export const reorderEstimateLines" ||
        symbol === "export const setAllSectionLocks"
      ) {
        const call = body.search(/applySectionReorder\(|applyLineReorder\(|applySectionLocks\(/);
        assert.ok(call > body.indexOf("openDraft("), symbol);
        continue;
      }
      if (symbol === "export const removeEstimateSection") {
        const call = body.indexOf("applyEstimateSectionRemove(");
        assert.ok(body.indexOf("openDraft(") < call, symbol);
        const helper = read("src/lib/estimate-section-remove.ts");
        assert.ok(helper.indexOf("commitMajorStep(") < helper.indexOf("update line_items"));
        assert.match(body, /inShopTransaction/);
        assert.ok(helper.indexOf("update line_items") < helper.indexOf("delete from estimate_sections"));
        continue;
      }
      assert.ok(body.indexOf("openDraft(") < body.search(/insert into|update |delete from|insertEstimateSections/), symbol);
    }

    const imported = slice(read("src/lib/import-estimates.ts"), "export async function importLinesForProject");
    assert.ok(imported.indexOf("WON_ESTIMATE_LOCK") < imported.indexOf("proposalIsEditable"));
    assert.ok(imported.indexOf("proposalIsEditable") < imported.indexOf("insert into line_items"));

    const shared = read("src/lib/shared-import-modules.ts");
    const branch = shared.slice(shared.indexOf('kind === "estimate_lines"'), shared.indexOf("const codeId = await timeCodeId"));
    assert.ok(branch.includes("takeoff_lines"));
    assert.ok(branch.indexOf(GUARD) < branch.indexOf("insert into line_items"));

    const undo = slice(read("src/lib/shared-import-core.ts"), "async function undoBody");
    assert.ok(undo.indexOf("WON_ESTIMATE_LOCK") < undo.indexOf("await q(sql"));
    assert.ok(undo.indexOf("ACCEPTED_ESTIMATE_LOCK") < undo.indexOf("await q(sql"));

    const terms = slice(read("src/lib/terms.ts"), "export const deleteTerms");
    assert.ok(terms.indexOf("WON_ESTIMATE_LOCK") < terms.indexOf("ACCEPTED_ESTIMATE_LOCK"));
    assert.ok(terms.indexOf("ACCEPTED_ESTIMATE_LOCK") < terms.indexOf("delete from terms_docs"));

    const receipt = slice(jobs, "export async function attachToJob");
    assert.match(receipt, /keepOnAcceptedJob: true/);
    assert.doesNotMatch(receipt, /assertProposalEditable/);

    const created = slice(read("src/lib/revisions.ts"), "export const createRevision");
    assert.match(created, /job\.status !== "won"/);
    assert.doesNotMatch(created, /assertProposalEditable/);
    assert.ok(created.indexOf("copyAcceptedEstimate") > created.indexOf('status === "estimate"'));

    const accept = read("src/lib/accept-estimate-core.ts");
    const copy = accept.slice(accept.indexOf("async function copyBidOntoJob"), accept.indexOf("export async function acceptInside"));
    assert.doesNotMatch(copy, /assertProposalEditable/);
    assert.ok(copy.indexOf("insert into line_items") > 0);
    const win = accept.slice(accept.indexOf("export async function acceptInside"));
    assert.ok(win.indexOf("await copyBidOntoJob") < win.indexOf("bid_state = 'accepted'"));
    assert.match(win, /'won', 'draft'/);
  });

  it("renders a won estimate read-only and still offers view, print, and a separate copy", () => {
    const page = read("src/routes/jobs.$ref.tsx");
    const lines = read("src/components/line-items.tsx");
    const detail = read("src/components/estimate-detail.tsx");
    const board = read("src/components/schedule-board.tsx");
    const panel = read("src/components/revisions-panel.tsx");
    const print = read("src/routes/print.$ref.tsx");
    assert.match(page, /function bidIsHeld\(status: string \| null \| undefined, bidState\?: string \| null\): boolean \{/);
    assert.match(page, /proposalHeld\(status, bidState\) \|\| status === "won"/);
    assert.match(page, /data-testid="won-locked-badge"/);
    assert.match(page, /Won – locked/);
    assert.doesNotMatch(page, /Won – locked[\s\S]{0,80}UTC/);
    assert.match(page, /locked=\{bidIsHeld\(job\.status, job\.bidState\)\}/);
    assert.match(page, /disabled=\{bidIsHeld\(job\.status, job\.bidState\)\}/);
    assert.match(lines, /\{pane === "summary" \|\| locked \? null : \(/);
    assert.match(lines, /aria-label="Delete line"/);
    const del = lines.slice(lines.indexOf('aria-label="Delete line"') - 240, lines.indexOf('aria-label="Delete line"'));
    assert.match(del, /\{locked \|\| readOnly \?/);
    const sectionLine = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    assert.match(sectionLine, /\{locked \?/);
    assert.match(sectionLine, /data-testid="section-line-qty"/);
    assert.match(sectionLine, /data-testid="section-line-delete"/);
    assert.doesNotMatch(sectionLine, /rowLocked/);
    const jobs = read("src/lib/jobs.ts");
    const update = slice(jobs, "export const updateLine");
    const remove = jobs.slice(jobs.indexOf("export const deleteLine"), jobs.indexOf("export const addChange"));
    assert.ok(update.indexOf("assertProposalEditable") < update.indexOf("qty ="));
    assert.ok(remove.indexOf("assertProposalEditable") < remove.indexOf("delete from line_items"));
    assert.match(detail, /wonCopyIsLocked\(job\.status\)/);
    assert.match(detail, /block\.sectionId > 0 && !locked/);
    const addForm = lines.slice(lines.indexOf('{pane === "summary" || locked ? null : ('));
    assert.match(addForm, /<SectionTabs/);
    assert.match(detail, /locked=\{locked\}/);
    assert.match(board, /won && row\.estimateSectionId != null/);
    assert.match(board, /data-testid="section-schedule-add"/);
    const sectionAdd = board.slice(board.indexOf("data-testid=\"section-schedule\""), board.indexOf('data-testid="section-schedule-add"'));
    assert.match(sectionAdd, /locked \? null :/);
    assert.match(panel, /data-testid="copy-won-estimate"/);
    assert.match(panel, /Copy to new estimate/);
    assert.match(panel, /createRevision\(\{ data: \{ ref: job\.number \} \}\)/);
    assert.match(panel, /data-testid="view-revision"/);
    assert.match(panel, /View \/ Print/);
    assert.doesNotMatch(print, /patchJob|addLine|deleteLine/);
    assert.match(print, /ProposalDoc|proposal/i);
  });
});

describe("won copy stays put and a draft estimate still changes", () => {
  it("copies a won record into an editable estimate and leaves the won lines alone", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    const q: LockQuery = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;

    const draftId = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, status, bid_state)
       values ('shop', 2026, 1, 'E-1', 'Open panel', 'Acme', 'estimate', 'draft') returning id`,
    ))[0].id;
    const draftLine = (await q<{ id: number }>(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
       values ('shop', $1, 'Labor', 'Rough', 1, 'hr', 80) returning id`,
      [draftId],
    ))[0].id;
    await q(`update line_items set qty = 3, unit_cost = 90 where id = $1`, [draftLine]);
    await q(`insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost) values ('shop', $1, 'Material', 'PN', 'Breaker', 2, 'ea', 12)`, [draftId]);
    await q(`delete from line_items where id = $1`, [draftLine]);
    const left = await q<{ description: string }>(`select description from line_items where project_id = $1`, [draftId]);
    assert.deepEqual(left.map((row) => row.description), ["Breaker"]);
    await q(`update projects set name = 'Open panel revised', overhead_pct = 0.2, pm_notes = 'Call Monday' where id = $1`, [draftId]);
    const draft = (await q<{ name: string; status: string; overhead_pct: number }>(
      `select name, status, overhead_pct from projects where id = $1`,
      [draftId],
    ))[0];
    assert.equal(draft.name, "Open panel revised");
    assert.equal(draft.status, "estimate");
    assert.equal(Number(draft.overhead_pct), 0.2);

    const wonId = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, estimate_number, name, client, description, pm_notes, status, bid_state, overhead_pct)
       values ('shop', 2026, 2, '000002-2026', 'E-2', 'Won panel', 'Acme', 'Scope', 'As bid', 'won', 'draft', 0.1)
       returning id`,
    ))[0].id;
    await q(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
       values ('shop', $1, 'Material', 'Won gear', 4, 'ea', 25)`,
      [wonId],
    );
    const copied = await copyAcceptedEstimate(q, {
      sourceId: wonId,
      year: 2026,
      seq: 3,
      number: "E-3",
      actorUserId: "ada",
    });
    assert.ok(copied);
    assert.equal(copied.number, "E-3");
    const copy = (await q<{ status: string; bid_state: string; name: string }>(
      `select status, bid_state, name from projects where id = $1`,
      [copied.id],
    ))[0];
    assert.equal(copy.status, "estimate");
    assert.equal(copy.bid_state, "draft");
    assert.equal(copy.name, "Won panel");
    await q(`update line_items set qty = 9 where project_id = $1`, [copied.id]);
    await q(`insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost) values ('shop', $1, 'Labor', 'Added on the copy', 1, 'hr', 40)`, [copied.id]);
    const wonLines = await q<{ description: string; qty: number }>(
      `select description, qty from line_items where project_id = $1`,
      [wonId],
    );
    assert.equal(wonLines.length, 1);
    assert.equal(wonLines[0].description, "Won gear");
    assert.equal(Number(wonLines[0].qty), 4);
    const wonRow = (await q<{ status: string; name: string; pm_notes: string }>(
      `select status, name, pm_notes from projects where id = $1`,
      [wonId],
    ))[0];
    assert.equal(wonRow.status, "won");
    assert.equal(wonRow.name, "Won panel");
    assert.equal(wonRow.pm_notes, "As bid");
    await db.close();
  });
});
