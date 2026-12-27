/**
 * An accepted estimate refuses every proposal write. A new revision is a copy
 * the shop can edit. Change orders, the schedule, job dates, and a receipt
 * file on the job still land.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  ACCEPTED_ESTIMATE_LOCK,
  ACCEPTED_LOCK_LABEL,
  PUBLISHED_LOCK_LABEL,
  PUBLISHED_REVISION_LOCK,
  EstimateLockError,
  WON_ESTIMATE_LOCK,
  assertProposalEditable,
  bidIsHeld,
  copyAcceptedEstimate,
  proposalIsEditable,
  type LockQuery,
} from "./accepted-estimate-lock.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");

function slice(src: string, start: string): string {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `missing ${start}`);
  const rest = src.slice(at + start.length);
  const next = rest.search(/\nexport (const|async function|function|type|class) /);
  return src.slice(at, next < 0 ? src.length : at + start.length + next);
}

describe("accepted estimate lock", () => {
  it("holds a submitted or accepted estimate and lets a job through", () => {
    assert.equal(proposalIsEditable("estimate", "draft"), true);
    assert.equal(proposalIsEditable("estimate", null), true);
    assert.equal(proposalIsEditable("estimate", "published"), false);
    assert.equal(proposalIsEditable("estimate", "accepted"), false);
    assert.equal(proposalIsEditable("won", "draft"), false);
    assert.equal(proposalIsEditable("active", "draft"), false);
    assert.equal(bidIsHeld("estimate", "published"), true);
    assert.equal(bidIsHeld("estimate", "accepted"), true);
    assert.equal(bidIsHeld("won", "draft"), false);
    assert.equal(bidIsHeld("active", "accepted"), false);
    assert.doesNotThrow(() => assertProposalEditable("estimate", "draft"));
    assert.throws(() => assertProposalEditable("won", "draft"), { message: WON_ESTIMATE_LOCK });
    assert.throws(() => assertProposalEditable("won", "accepted"), (err: unknown) => {
      assert.ok(err instanceof EstimateLockError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.message, WON_ESTIMATE_LOCK);
      return true;
    });
    for (const status of ["active", "closed"]) {
      assert.doesNotThrow(() => assertProposalEditable(status, "draft"));
      assert.doesNotThrow(() => assertProposalEditable(status, "accepted"));
    }
    assert.throws(() => assertProposalEditable("estimate", "published"), { message: PUBLISHED_REVISION_LOCK });
    assert.throws(() => assertProposalEditable("estimate", "accepted"), { message: ACCEPTED_ESTIMATE_LOCK });
    assert.doesNotMatch(PUBLISHED_REVISION_LOCK, /locked/i);
    assert.doesNotMatch(ACCEPTED_ESTIMATE_LOCK, /locked/i);
    assert.match(PUBLISHED_LOCK_LABEL, /locked/i);
    assert.match(ACCEPTED_LOCK_LABEL, /locked/i);
  });

  it("points the estimate screen at Create revision and a lock icon", () => {
    const lines = readFileSync(join(root, "src/components/line-items.tsx"), "utf8");
    const panel = readFileSync(join(root, "src/components/revisions-panel.tsx"), "utf8");
    const page = readFileSync(join(root, "src/routes/jobs.$ref.tsx"), "utf8");
    const note = readFileSync(join(root, "src/components/bid-lock-note.tsx"), "utf8");
    const list = readFileSync(join(root, "src/components/job-list.tsx"), "utf8");
    assert.doesNotMatch(lines, /data-testid="create-revision"/);
    assert.doesNotMatch(lines, /data-testid="accepted-estimate-lock"/);
    assert.doesNotMatch(lines, /BidLockNote/);
    const del = lines.slice(lines.indexOf("aria-label=\"Delete line\"") - 240, lines.indexOf("aria-label=\"Delete line\""));
    assert.match(del, /\{locked \|\| readOnly \?/);
    assert.match(lines, /\{pane === "summary" \|\| locked \? null : \(/);
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const sectionLine = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    assert.match(detail, /const locked = bidIsHeld\(job\.status, job\.bidState\) \|\| wonCopyIsLocked\(job\.status\)/);
    assert.match(sectionLine, /\{locked \?/);
    assert.match(sectionLine, /data-testid="section-line-qty"/);
    assert.match(sectionLine, /data-testid="section-line-delete"/);
    assert.doesNotMatch(sectionLine, /rowLocked/);
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    const update = jobs.slice(jobs.indexOf("export const updateLine"), jobs.indexOf("export const deleteLine"));
    const remove = jobs.slice(jobs.indexOf("export const deleteLine"), jobs.indexOf("export const addChange"));
    assert.ok(update.indexOf("assertProposalEditable") < update.indexOf("update line_items"));
    assert.ok(remove.indexOf("assertProposalEditable") < remove.indexOf("delete from line_items"));
    assert.match(readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8"), /readOnly=\{locked\}/);
    const held = panel.slice(panel.indexOf("bidIsHeld(job.status, job.bidState)"), panel.indexOf('data-testid="publish-revision"'));
    assert.match(held, /Create revision/);
    assert.match(held, /data-testid="accepted-estimate-lock"/);
    assert.match(held, /data-testid="create-revision"/);
    assert.match(held, /data-testid="create-revision-history"/);
    assert.match(held, /BidLockNote/);
    assert.ok(held.indexOf("BidLockNote") < held.indexOf("Create revision"), "Create revision sits with the lock note");
    assert.match(panel, /mutationFn: \(\) => createRevision\(\{ data: \{ ref: job\.number \} \}\)/);
    assert.match(panel, /Create revision/);
    assert.match(panel, /data-testid="create-revision"/);
    assert.match(panel, /data-testid="create-revision-history"/);
    assert.match(panel, /Publish revision/);
    assert.match(panel, /BidLockNote/);
    assert.match(note, /data-testid="bid-lock-icon"/);
    assert.match(note, /aria-label=\{lockLabel\(bidState\)\}/);
    assert.match(note, /lockNote\(bidState\)/);
    assert.doesNotMatch(page, /Accepted and locked/);
    assert.doesNotMatch(page, /disabled=\{job\.status !== "estimate"\}/);
    assert.doesNotMatch(page, /locked=\{job\.status !== "estimate"\}/);
    assert.match(page, /bidIsHeld/);
    assert.match(page, /BidLockNote/);
    const infoAt = page.indexOf('data-help="desk-header"');
    const heldFields = page.indexOf("disabled={bidIsHeld(job.status, job.bidState)}", page.indexOf('id="estimate-details"'));
    const tabs = readFileSync(join(root, "src/components/estimate-desk-tabs.tsx"), "utf8");
    assert.ok(infoAt > 0 && heldFields > infoAt, "job info stays on its tab and the fields lock when the estimate is held");
    assert.doesNotMatch(tabs, /disabled/);
    assert.doesNotMatch(list, /Purchased, locked/);
    assert.match(list, /data-testid="bid-lock-icon"/);
    assert.match(list, /aria-label=\{lockLabel\(job\.bidState\)\}/);
  });

  it("every proposal write calls the guard before it changes the row", () => {
    const jobs = read("jobs.ts");
    const paths: { file: string; symbol: string; guard: string }[] = [
      { file: "jobs.ts", symbol: "export const patchJob", guard: "assertProposalEditable" },
      { file: "jobs.ts", symbol: "export const addLine", guard: "assertProposalEditable" },
      { file: "jobs.ts", symbol: "export const updateLine", guard: "assertProposalEditable" },
      { file: "jobs.ts", symbol: "export const deleteLine", guard: "assertProposalEditable" },
      { file: "jobs.ts", symbol: "export const addAttachment", guard: "assertProposalEditable" },
      { file: "jobs.ts", symbol: "export const finishShelfUpload", guard: "assertProposalEditable" },
      { file: "jobs.ts", symbol: "export const deleteAttachment", guard: "assertProposalEditable" },
      { file: "accreditation.ts", symbol: "export const setEstimateAccreditation", guard: "assertProposalEditable" },
      { file: "part-lists.ts", symbol: "export const createPartList", guard: "assertProposalEditable" },
      { file: "part-lists.ts", symbol: "export const renamePartList", guard: "assertProposalEditable" },
      { file: "part-lists.ts", symbol: "export const deletePartList", guard: "assertProposalEditable" },
      { file: "part-lists.ts", symbol: "export const addPartListLine", guard: "assertProposalEditable" },
      { file: "part-lists.ts", symbol: "export const updatePartListLine", guard: "assertProposalEditable" },
      { file: "part-lists.ts", symbol: "export const deletePartListLine", guard: "assertProposalEditable" },
      { file: "part-lists.ts", symbol: "export const setPartLinePurchased", guard: "assertProposalEditable" },
      { file: "terms.ts", symbol: "export const deleteTerms", guard: "ACCEPTED_ESTIMATE_LOCK" },
      { file: "shelf.ts", symbol: "export async function storeShopFile", guard: "assertProposalEditable" },
      { file: "shelf.ts", symbol: "export async function removeShopFile", guard: "assertProposalEditable" },
    ];
    for (const path of paths) {
      const body = slice(read(path.file), path.symbol);
      assert.match(body, new RegExp(path.guard), `${path.symbol} must call ${path.guard}`);
    }
    const lines = slice(read("import-estimates.ts"), "export async function importLinesForProject");
    assert.ok(lines.indexOf("proposalIsEditable") < lines.indexOf("insert into line_items"), "skip lines on a submitted estimate");
    const shared = read("shared-import-modules.ts");
    const branch = shared.slice(shared.indexOf('kind === "estimate_lines"'), shared.indexOf("const codeId = await timeCodeId"));
    assert.ok(branch.includes("assertProposalEditable"));
    assert.ok(branch.indexOf("assertProposalEditable") < branch.indexOf("insert into line_items"));
    assert.match(shared, /ACCEPTED_ESTIMATE_LOCK/);
    const undo = slice(read("shared-import-core.ts"), "async function undoBody");
    assert.match(undo, /ACCEPTED_ESTIMATE_LOCK/);
    assert.ok(undo.indexOf("ACCEPTED_ESTIMATE_LOCK") < undo.indexOf("await q(sql"));
    const receipt = slice(jobs, "export async function attachToJob");
    assert.match(receipt, /keepOnAcceptedJob: true/);
    assert.doesNotMatch(receipt, /assertProposalEditable/);
    const patch = slice(read("jobs.ts"), "export const patchJob");
    assert.match(patch, /job\.status === "estimate"/);
    assert.ok(patch.indexOf("assertProposalEditable") < patch.indexOf("update projects set"));
    const publish = slice(read("revisions.ts"), "export const publishRevision");
    assert.match(publish, /status !== "estimate"/);
    const created = slice(read("revisions.ts"), "export const createRevision");
    assert.match(created, /status === "estimate"/);
    assert.ok(created.indexOf("status === \"estimate\"") < created.indexOf("copyAcceptedEstimate"));
    assert.match(created, /jobEditMiddleware/);
  });
});

describe("accepted estimate lock in the database", () => {
  let q: LockQuery;
  let projectId = 0;
  let lineId = 0;
  let listId = 0;
  let fileId = 0;
  let attachmentId = 0;
  let revisionId = 0;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    projectId = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, description, pm_notes, status, overhead_pct, profit_pct, tax_pct)
       values ('shop', 2026, 1, 'E-1', 'Panel', 'Acme', 'Scope', 'Call Friday', 'estimate', 0.1, 0.15, 0.0825)
       returning id`,
    ))[0].id;
    lineId = (await q<{ id: number }>(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
       values ('shop', $1, 'Freight', 'LTL inbound', 1, 'ls', 85) returning id`,
      [projectId],
    ))[0].id;
    listId = (await q<{ id: number }>(
      `insert into part_lists (user_id, project_id, name) values ('shop', $1, 'GEAR') returning id`,
      [projectId],
    ))[0].id;
    await q(
      `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, part_list_id)
       values ('shop', $1, 'Material', 'PN-1', 'Gear', 2, 'ea', 10, $2)`,
      [projectId, listId],
    );
    attachmentId = (await q<{ id: number }>(
      `insert into attachments (user_id, project_id, filename, data) values ('shop', $1, 'spec.pdf', decode('01', 'hex')) returning id`,
      [projectId],
    ))[0].id;
    fileId = (await q<{ id: number }>(
      `insert into shop_files (user_id, filename, project_id) values ('shop', 'drawing.pdf', $1) returning id`,
      [projectId],
    ))[0].id;
    revisionId = (await q<{ id: number }>(
      `insert into estimate_revisions (user_id, project_id, rev, status, snapshot)
       values ('shop', $1, 1, 'published', '{"items":[{"description":"LTL inbound"}]}') returning id`,
      [projectId],
    ))[0].id;
    await q(`update line_items set qty = 2 where id = $1`, [lineId]);
    await q(`update projects set overhead_pct = 0.12, name = 'Panel won', bid_state = 'accepted' where id = $1`, [projectId]);
  });

  after(() => {
    q = (async () => []) as LockQuery;
  });

  async function refused(name: string, text: string, params?: unknown[]) {
    await assert.rejects(q(text, params), /This estimate was accepted/, name);
  }

  it("refuses proposal writes and still allows job operations and a receipt file", async () => {
    const won = (await q<{ name: string; status: string; bid_state: string; overhead_pct: number }>(
      `select name, status, bid_state, overhead_pct from projects where id = $1`,
      [projectId],
    ))[0];
    assert.equal(won.name, "Panel won");
    assert.equal(won.status, "estimate");
    assert.equal(won.bid_state, "accepted");
    assert.equal(Number(won.overhead_pct), 0.12);

    const header: [string, string, unknown[]][] = [
      ["name", `update projects set name = 'Renamed' where id = $1`, [projectId]],
      ["client", `update projects set client = 'Other' where id = $1`, [projectId]],
      ["description", `update projects set description = 'Changed' where id = $1`, [projectId]],
      ["pm notes", `update projects set pm_notes = 'Changed' where id = $1`, [projectId]],
      ["pm owner", `update projects set pm_owner = 'Ada' where id = $1`, [projectId]],
      ["overhead", `update projects set overhead_pct = 0.4 where id = $1`, [projectId]],
      ["profit", `update projects set profit_pct = 0.4 where id = $1`, [projectId]],
      ["tax", `update projects set tax_pct = 0.01 where id = $1`, [projectId]],
      ["tax exempt", `update projects set tax_exempt = true where id = $1`, [projectId]],
      ["business", `update projects set business_pct = 0.2 where id = $1`, [projectId]],
      ["terms", `update projects set terms_id = 4 where id = $1`, [projectId]],
      ["valid days", `update projects set print_valid_days = 5 where id = $1`, [projectId]],
      ["logo", `update projects set print_logo_id = 3 where id = $1`, [projectId]],
      ["accreditation", `update projects set accred_logo_ids = '[1]' where id = $1`, [projectId]],
      ["number", `update projects set number = 'E-9' where id = $1`, [projectId]],
      ["reopen", `update projects set status = 'estimate' where id = $1`, [projectId]],
      ["delete project", `delete from projects where id = $1`, [projectId]],
    ];
    for (const [name, text, params] of header) await refused(name, text, params);

    await refused("add line", `insert into line_items (user_id, project_id, section, description) values ('shop', $1, 'Material', 'Added')`, [projectId]);
    await refused("edit line", `update line_items set qty = 9, unit_cost = 1 where id = $1`, [lineId]);
    await refused("delete line", `delete from line_items where id = $1`, [lineId]);
    await refused("add part list", `insert into part_lists (user_id, project_id, name) values ('shop', $1, 'NEW')`, [projectId]);
    await refused("rename part list", `update part_lists set name = 'BOX' where id = $1`, [listId]);
    await refused("delete part list", `delete from part_lists where id = $1`, [listId]);
    await refused("add attachment", `insert into attachments (user_id, project_id, filename) values ('shop', $1, 'new.pdf')`, [projectId]);
    await refused("rename attachment", `update attachments set filename = 'other.pdf' where id = $1`, [attachmentId]);
    await refused("delete attachment", `delete from attachments where id = $1`, [attachmentId]);
    await refused("rename shelf file", `update shop_files set filename = 'other.pdf' where id = $1`, [fileId]);
    await refused("delete shelf file", `delete from shop_files where id = $1`, [fileId]);
    await refused(
      "move a loose file onto the bid",
      `update shop_files set project_id = $1 where id = $2`,
      [projectId, (await q<{ id: number }>(`insert into shop_files (user_id, filename) values ('shop', 'loose.pdf') returning id`))[0].id],
    );
    await refused("rewrite snapshot", `update estimate_revisions set snapshot = '{}' where id = $1`, [revisionId]);
    await refused("delete revision", `delete from estimate_revisions where id = $1`, [revisionId]);

    await refused(
      "add a revision on the accepted estimate",
      `insert into estimate_revisions (user_id, project_id, rev, status, snapshot) values ('shop', $1, 2, 'published', '{"items":[]}')`,
      [projectId],
    );
    await q(`update attachments set storage_key = 'moved', data = null where id = $1`, [attachmentId]);
    await q(`update shop_files set shop_id = 'shop' where id = $1`, [fileId]);
    await q(`update estimate_revisions set status = 'purchased' where id = $1`, [revisionId]);

    const jobId = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, estimate_number, name, client, description, status, bid_state, source_estimate_id)
       values ('shop', 2026, 8, '000008-2026', 'E-1', 'Panel won', 'Acme', 'Scope', 'won', 'draft', $1)
       returning id`,
      [projectId],
    ))[0].id;
    await q(`update projects set name = 'Job name', client = 'Other', description = 'Field scope', pm_owner = 'Ada', pm_notes = 'Walk the site', status = 'active', job_start = '2026-06-01' where id = $1`, [jobId]);
    await q(`insert into line_items (user_id, project_id, section, description) values ('shop', $1, 'Material', 'Job line')`, [jobId]);
    await q(`insert into part_lists (user_id, project_id, name) values ('shop', $1, 'JOB')`, [jobId]);
    await q(`insert into attachments (user_id, project_id, filename) values ('shop', $1, 'job.pdf')`, [jobId]);
    const jobFile = (await q<{ id: number }>(
      `insert into shop_files (user_id, filename, project_id) values ('shop', 'receipt.jpg', $1) returning id`,
      [jobId],
    ))[0].id;
    await q(`update shop_files set filename = 'receipt-renamed.jpg' where id = $1`, [jobFile]);
    await q(`delete from shop_files where id = $1`, [jobFile]);
    await q(`insert into change_orders (user_id, project_id, title, amount) values ('shop', $1, 'Extra', 100)`, [jobId]);
    await q(`insert into schedule_items (user_id, project_id, name) values ('shop', $1, 'Rough')`, [jobId]);

    const still = (await q<{ description: string; n: number }>(
      `select description, (select count(*)::int from line_items where project_id = $1) as n
         from line_items where id = $2`,
      [projectId, lineId],
    ))[0];
    assert.equal(still.description, "LTL inbound");
    assert.equal(Number(still.n), 2);
    const estimate = (await q<{ status: string; name: string; bid_state: string }>(
      `select status, name, bid_state from projects where id = $1`,
      [projectId],
    ))[0];
    assert.equal(estimate.status, "estimate");
    assert.equal(estimate.bid_state, "accepted");
    assert.equal(estimate.name, "Panel won");
    const job = (await q<{ status: string; job_start: string; name: string; client: string }>(
      `select status, job_start::text as job_start, name, client from projects where id = $1`,
      [jobId],
    ))[0];
    assert.equal(job.status, "active");
    assert.equal(String(job.job_start).slice(0, 10), "2026-06-01");
    assert.equal(job.name, "Job name");
    assert.equal(job.client, "Other");
  });

  it("creates an editable revision and leaves the accepted estimate unchanged", async () => {
    const open = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, status) values ('shop', 2026, 2, 'E-2', 'Open', 'estimate') returning id`,
    ))[0].id;
    await assert.rejects(
      copyAcceptedEstimate(q, { sourceId: open, year: 2026, seq: 9, number: "E-9", actorUserId: "ada" }),
      /Publish a revision/,
    );

    const copied = await copyAcceptedEstimate(q, {
      sourceId: projectId,
      year: 2026,
      seq: 3,
      number: "E-3",
      actorUserId: "ada",
    });
    assert.ok(copied);
    assert.equal(copied.number, "E-3");
    const row = (await q<{ status: string; name: string; revised_from: number; pm_notes: string; overhead_pct: number }>(
      `select status, name, revised_from, pm_notes, overhead_pct from projects where id = $1`,
      [copied.id],
    ))[0];
    assert.equal(row.status, "estimate");
    assert.equal(row.name, "Panel won");
    assert.equal(Number(row.revised_from), projectId);
    assert.equal(row.pm_notes, "Call Friday");
    assert.equal(Number(row.overhead_pct), 0.12);
    const lines = await q<{ description: string; purchased: boolean; part_list_id: number | null }>(
      `select description, purchased, part_list_id from line_items where project_id = $1 order by description`,
      [copied.id],
    );
    assert.deepEqual(lines.map((line) => line.description), ["Gear", "LTL inbound"]);
    assert.equal(lines.every((line) => line.purchased === false), true);
    assert.equal(lines.filter((line) => line.part_list_id != null).length, 1);
    await q(`update line_items set qty = 4 where project_id = $1 and description = 'LTL inbound'`, [copied.id]);
    await q(`delete from line_items where project_id = $1 and description = 'Gear'`, [copied.id]);
    const original = (await q<{ qty: number; n: number }>(
      `select qty, (select count(*)::int from line_items where project_id = $1) as n from line_items where id = $2`,
      [projectId, lineId],
    ))[0];
    assert.equal(Number(original.qty), 2);
    assert.equal(Number(original.n), 2);
    await assert.rejects(q(`delete from line_items where project_id = $1`, [projectId]), /This estimate was accepted/);
  });

  it("refuses a submitted revision until Create revision opens the next draft", async () => {
    const id = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, status) values ('shop', 2026, 4, 'E-4', 'Sent', 'estimate') returning id`,
    ))[0].id;
    const line = (await q<{ id: number }>(
      `insert into line_items (user_id, project_id, section, description) values ('shop', $1, 'Labor', 'Sent line') returning id`,
      [id],
    ))[0].id;
    await q(`update projects set bid_state = 'published' where id = $1`, [id]);
    await assert.rejects(q(`update projects set name = 'Changed' where id = $1`, [id]), /This revision was submitted/);
    await assert.rejects(q(`update line_items set qty = 3 where id = $1`, [line]), /This revision was submitted/);
    await q(`update projects set bid_state = 'draft' where id = $1`, [id]);
    await q(`update projects set name = 'Next draft' where id = $1`, [id]);
    await q(`update line_items set qty = 3 where id = $1`, [line]);
    const row = (await q<{ name: string; bid_state: string; qty: number }>(
      `select p.name, p.bid_state, li.qty from projects p join line_items li on li.project_id = p.id where p.id = $1`,
      [id],
    ))[0];
    assert.equal(row.name, "Next draft");
    assert.equal(row.bid_state, "draft");
    assert.equal(Number(row.qty), 3);
  });

  it("freezes sections and the proposal display once the bid is submitted or accepted", async () => {
    const id = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, status, proposal_show)
       values ('shop', 2026, 11, 'E-11', 'Shown', 'estimate', 'itemized') returning id`,
    ))[0].id;
    const section = (await q<{ id: number }>(
      `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
       values ('shop', $1, 'Labor', 0, true) returning id`,
      [id],
    ))[0].id;
    await q(`update projects set bid_state = 'published' where id = $1`, [id]);
    await q(`update projects set proposal_show = 'lump' where id = $1`, [id]);
    await assert.rejects(
      q(`insert into estimate_sections (user_id, project_id, name) values ('shop', $1, 'Control panel')`, [id]),
      /submitted/,
    );
    await assert.rejects(q(`update estimate_sections set name = 'Crew' where id = $1`, [section]), /submitted/);
    await q(`update projects set bid_state = 'accepted' where id = $1`, [id]);
    await assert.rejects(q(`update projects set proposal_show = 'section' where id = $1`, [id]), /accepted/);
    await assert.rejects(q(`delete from estimate_sections where id = $1`, [section]), /accepted/);
    const still = (await q<{ proposal_show: string; name: string }>(
      `select p.proposal_show, s.name from projects p join estimate_sections s on s.project_id = p.id where p.id = $1`,
      [id],
    ))[0];
    assert.equal(still.proposal_show, "lump");
    assert.equal(still.name, "Labor");
  });
});

describe("0174 copies a won row and does not rewrite it", () => {
  it("leaves the job bytes in place and inserts the accepted estimate", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    for (const name of names) {
      if (name.startsWith("0174")) continue;
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    const project = (await db.query<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, description, pm_notes, status)
       values ('shop', 2026, 50, 'E-50', 'Panel', 'Acme', 'Scope', 'Call Friday', 'estimate') returning id`,
    )).rows[0];
    await db.query(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
       values ('shop', $1, 'Freight', 'LTL inbound', 1, 'ls', 85)`,
      [project.id],
    );
    await db.query(
      `update projects set status = 'won', number = '000050-2026', estimate_number = 'E-50' where id = $1`,
      [project.id],
    );
    await db.exec(readFileSync(join(dir, names.find((name) => name.startsWith("0174"))!), "utf8"));
    const after = (await db.query<{
      name: string;
      description: string;
      pm_notes: string;
      number: string;
      status: string;
      estimate_number: string;
      source_estimate_id: number;
    }>(
      `select name, description, pm_notes, number, status, estimate_number, source_estimate_id
         from projects where id = $1`,
      [project.id],
    )).rows[0];
    assert.equal(after.name, "Panel");
    assert.equal(after.description, "Scope");
    assert.equal(after.pm_notes, "Call Friday");
    assert.equal(after.number, "000050-2026");
    assert.equal(after.status, "won");
    assert.equal(after.estimate_number, "E-50");
    assert.ok(after.source_estimate_id);
    const archive = (await db.query<{ number: string; status: string; bid_state: string; name: string; description: string }>(
      `select number, status, bid_state, name, description from projects where id = $1`,
      [after.source_estimate_id],
    )).rows[0];
    assert.equal(archive.number, "E-50");
    assert.equal(archive.status, "estimate");
    assert.equal(archive.bid_state, "accepted");
    assert.equal(archive.name, "Panel");
    assert.equal(archive.description, "Scope");
    const jobLine = (await db.query<{ description: string }>(
      `select description from line_items where project_id = $1`,
      [project.id],
    )).rows[0];
    const archiveLine = (await db.query<{ description: string }>(
      `select description from line_items where project_id = $1`,
      [after.source_estimate_id],
    )).rows[0];
    assert.equal(jobLine.description, "LTL inbound");
    assert.equal(archiveLine.description, "LTL inbound");
    const projectsBefore = Number((await db.query<{ n: number }>(`select count(*)::int as n from projects`)).rows[0].n);
    const sectionsBefore = Number((await db.query<{ n: number }>(`select count(*)::int as n from estimate_sections`)).rows[0].n);
    const markedBefore = Number((await db.query<{ n: number }>(`select count(*)::int as n from crok_0174_row`)).rows[0].n);
    await db.exec(readFileSync(join(dir, names.find((name) => name.startsWith("0174"))!), "utf8"));
    assert.equal(Number((await db.query<{ n: number }>(`select count(*)::int as n from projects`)).rows[0].n), projectsBefore);
    assert.equal(Number((await db.query<{ n: number }>(`select count(*)::int as n from estimate_sections`)).rows[0].n), sectionsBefore);
    assert.equal(Number((await db.query<{ n: number }>(`select count(*)::int as n from crok_0174_row`)).rows[0].n), markedBefore);
    const linked = (await db.query<{ source_estimate_id: number }>(
      `select source_estimate_id from projects where id = $1`,
      [project.id],
    )).rows[0];
    assert.equal(linked.source_estimate_id, after.source_estimate_id);
    await db.query(`update projects set name = 'Renamed job' where id = $1`, [project.id]);
    const still = (await db.query<{ name: string }>(
      `select name from projects where id = $1`,
      [after.source_estimate_id],
    )).rows[0];
    assert.equal(still.name, "Panel");
    await assert.rejects(
      db.query(`update projects set name = 'Edited bid' where id = $1`, [after.source_estimate_id]),
      /This estimate was accepted/,
    );
    await db.close();
  });
});
