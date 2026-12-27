import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const src = readFileSync(join(import.meta.dirname, "..", "components", "revisions-panel.tsx"), "utf8");

describe("revisions card on a phone", () => {
  it("stacks a revision under 600px and keeps the desktop row", () => {
    assert.match(src, /data-testid="revision-row"/);
    assert.match(src, /grid min-w-0 grid-cols-\[minmax\(0,auto\)_minmax\(0,1fr\)\]/);
    assert.match(src, /min-\[600px\]:flex min-\[600px\]:flex-row min-\[600px\]:flex-wrap/);
    assert.match(src, /min-\[600px\]:order-1 min-\[600px\]:w-16/);
    assert.match(src, /min-\[600px\]:order-4/);
    assert.match(src, /col-span-2 min-w-0 break-words/);
    assert.match(src, /min-\[600px\]:hidden/);
    assert.match(src, /hidden text-xs text-muted min-\[600px\]:inline/);
    assert.doesNotMatch(src, /absolute/);
  });

  it("gives the optional note the full width and puts Publish revision under it", () => {
    assert.match(src, /flex min-w-0 flex-col gap-2 min-\[600px\]:flex-row/);
    assert.match(src, /w-full min-w-0 min-\[600px\]:flex-1/);
    assert.match(src, /placeholder="Optional note \(bid day, add-alt, …\)"/);
    assert.match(src, /className="w-full min-\[600px\]:w-auto"/);
    assert.match(src, /Publish revision/);
  });

  it("accept navigates without the unsaved-leave prompt, and a real edit still uses the guard", () => {
    const accept = src.slice(src.indexOf("const accept = useMutation"), src.indexOf("const signOff"));
    assert.match(accept, /allowAcceptNavigation\(\)/);
    assert.ok(
      accept.indexOf("allowAcceptNavigation()") < accept.indexOf("navigate("),
      "the handoff is armed before the route change",
    );
    const guard = readFileSync(join(import.meta.dirname, "..", "components", "save", "unsaved-guard.tsx"), "utf8");
    assert.match(guard, /consumeAcceptNavigationBypass\(\)/);
    assert.match(guard, /window\.confirm\(LEAVE_PROMPT\)/);
    assert.match(guard, /acceptNavigationPending\(\)/);
  });

  it("publish writes the submitted bid onto the job query and refreshes it", () => {
    const publish = src.slice(src.indexOf("const publish = useMutation"), src.indexOf("const revise = useMutation"));
    assert.match(publish, /setQueryData\(\["revisions", historyRef\], next\)/);
    assert.match(publish, /jobWithBid\(qc, job\.number, "published"\)/);
    assert.match(publish, /invalidateQueries\(\{ queryKey: \["job", job\.number\] \}\)/);
    assert.match(publish, /onSaved\(\)/);
    assert.match(publish, /publishRevision\(\{ data: \{ ref: job\.number, notes \} \}\)/);
    const helper = src.slice(src.indexOf("function jobWithBid"), src.indexOf("export function RevisionsHeaderButton"));
    assert.match(helper, /getQueryData<Job>\(\["job", number\]\)/);
    assert.match(helper, /setQueryData\(\["job", number\], \{ \.\.\.open, bidState \}\)/);
    const page = readFileSync(join(import.meta.dirname, "..", "routes", "jobs.$ref.tsx"), "utf8");
    const invalidate = page.slice(page.indexOf("function invalidate"), page.indexOf("if (jobQ.isPending)"));
    assert.match(invalidate, /queryKey: \["job", ref\]/);
    assert.match(invalidate, /queryKey: \["jobs"\]/);
    assert.match(page, /<RevisionsDialog job=\{job\} open=\{revisionsOpen\} onClose=\{closeRevisions\} onSaved=\{onSaved\} \/>/);
    assert.match(src, /<RevisionsPanel job=\{job\} onSaved=\{onSaved\} \/>/);
    assert.match(page, /locked=\{bidIsHeld\(job\.status, job\.bidState\)\}/);
  });

  it("accept and create revision refresh the job, and there is no sign-off button", () => {
    const revise = src.slice(src.indexOf("const revise = useMutation"), src.indexOf("const accept = useMutation"));
    const acceptAt = src.indexOf("const accept = useMutation");
    const accept = src.slice(acceptAt, src.indexOf("return (", acceptAt));
    assert.match(revise, /setQueryData\(\["job", next\.number\], next\)/);
    assert.match(revise, /invalidateQueries\(\{ queryKey: \["job", job\.number\] \}\)/);
    assert.match(revise, /onSaved\(\)/);
    assert.ok(revise.indexOf("allowAcceptNavigation()") < revise.indexOf("navigate("));
    assert.match(accept, /jobWithBid\(qc, job\.number, "accepted"\)/);
    assert.match(accept, /setQueryData\(\["job", next\.number\], next\)/);
    assert.match(accept, /invalidateQueries\(\{ queryKey: \["job", job\.number\] \}\)/);
    assert.match(accept, /onSaved\(\)/);
    assert.equal(src.includes("const signOff"), false);
    assert.doesNotMatch(src, />Sign off</);
  });

  it("each row opens that revision's snapshot from View / Print", () => {
    const row = src.slice(src.indexOf("revs.map((r) => ("), src.indexOf("</ul>"));
    assert.match(row, /data-testid="view-revision"/);
    assert.match(row, /View \/ Print/);
    assert.doesNotMatch(row, /data-testid="print-revision"/);
    assert.match(row, /revisionPrintTarget\(historyRef, r\.rev\);/);
    assert.doesNotMatch(row, /revisionPrintTarget\(historyRef, r\.rev, true\)/);
    assert.doesNotMatch(row, /revisionPrintTarget\(job\.number, r\.rev/);
    assert.match(row, /min-\[600px\]:order-9/);
    assert.doesNotMatch(row, /min-\[600px\]:order-10/);
    assert.match(row, /col-span-2 flex min-w-0 flex-wrap gap-2 min-\[600px\]:contents/);
    assert.doesNotMatch(row, /absolute/);
  });
});

describe("revisions in the page header", () => {
  it("shows Revisions on a draft, a published bid, an accepted estimate, and the job, and drops the section menu", () => {
    const page = readFileSync(join(import.meta.dirname, "..", "routes", "jobs.$ref.tsx"), "utf8");
    const tabs = readFileSync(join(import.meta.dirname, "..", "components", "section-tabs.tsx"), "utf8");
    const lines = readFileSync(join(import.meta.dirname, "..", "components", "line-items.tsx"), "utf8");
    const header = page.slice(page.indexOf("function JobHeader"), page.indexOf("function Changes"));
    const identity = page.slice(page.indexOf("function EstimateIdentity"), page.indexOf("function JobHeader"));
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    assert.match(identity, /data-testid="estimate-identity"/);
    assert.doesNotMatch(identity, /revisionsOpen \? null|bidIsHeld\(job\.status, job\.bidState\) \? null/);
    assert.equal((header.match(/<RevisionsHeaderButton /g) ?? []).length, 2);
    assert.match(page, /id="estimate-revisions-desktop"|getElementById\("estimate-revisions-desktop"\)/);
    assert.match(page, /wide \? document\.getElementById\("estimate-revisions-desktop"\) : null/);
    assert.match(shell, /id="estimate-revisions-desktop"/);
    assert.match(src, /data-testid="revisions-header"/);
    assert.match(src, />\s*Revisions\s*</);
    assert.match(src, /aria-label="Revisions"/);
    assert.match(src, /aria-haspopup="dialog"/);
    const controls = header.slice(header.indexOf("<RevisionsDialog"), header.indexOf('data-testid="estimate-desk-panels"'));
    assert.match(controls, /<RevisionsDialog job=\{job\} open=\{revisionsOpen\} onClose=\{closeRevisions\} onSaved=\{onSaved\} \/>/);
    assert.doesNotMatch(controls, /bidIsHeld|locked \?|pane === "summary"/);
    assert.match(src, /<RevisionsPanel job=\{job\} onSaved=\{onSaved\} \/>/);
    assert.match(src, /data-testid="revisions-drawer"/);
    assert.match(src, /role="dialog"/);
    assert.match(src, /aria-modal="true"/);
    assert.match(src, /if \(event\.key !== "Escape"\) return/);
    assert.doesNotMatch(tabs, /section-menu/);
    assert.doesNotMatch(tabs, /section-menu-revisions/);
    assert.doesNotMatch(tabs, /RevisionsPanel/);
    assert.doesNotMatch(tabs, /revisions-drawer/);
    assert.doesNotMatch(page, /data-testid="section-menu"/);
    assert.match(lines, /\{pane === "summary" \|\| locked \? null : \(/);
    const addForm = lines.slice(lines.indexOf('{pane === "summary" || locked ? null : ('));
    assert.match(addForm, /<SectionTabs/);
    assert.doesNotMatch(addForm, /section-menu|RevisionsPanel|revisions-header/);
    assert.match(page, /<TotalsCard job=\{job\} \/>/);
    assert.match(page, /<EstimateMarkupCard/);
    assert.doesNotMatch(page, /<TotalsCard job=\{job\} embedded \/>/);
  });

  it("lists and prints the source estimate from a job, and still publishes and accepts on the open estimate", () => {
    const panelAt = src.indexOf("export function RevisionsPanel");
    const panel = src.slice(panelAt, src.indexOf("return (", panelAt));
    assert.match(panel, /const historyRef = revisionHistoryRef\(job\)/);
    assert.match(panel, /listRevisions\(\{ data: \{ ref: historyRef \} \}\)/);
    assert.match(panel, /queryKey: \["revisions", historyRef\]/);
    assert.match(panel, /publishRevision\(\{ data: \{ ref: job\.number, notes \} \}\)/);
    assert.match(panel, /createRevision\(\{ data: \{ ref: job\.number \} \}\)/);
    assert.match(panel, /acceptEstimate\(\{ data: \{ ref: job\.number, revisionId: p\.id, industry: p\.industry \} \}\)/);
    assert.match(src, /job\.status === "estimate" && job\.bidState === "published" && r\.status !== "purchased"/);
    assert.match(src, /data-testid="publish-revision"/);
    assert.match(src, /data-testid="create-revision"/);
    assert.match(src, /data-testid="accept-estimate"/);
    assert.match(src, /data-testid="view-revision"/);
    const server = readFileSync(join(import.meta.dirname, "revisions.ts"), "utf8");
    const list = server.slice(server.indexOf("export const listRevisions"), server.indexOf("export const publishRevision"));
    const read = server.slice(server.indexOf("export const readRevisionProposal"));
    const publish = server.slice(server.indexOf("export const publishRevision"), server.indexOf("async function runAccept"));
    const accept = server.slice(server.indexOf("async function runAccept"), server.indexOf("export const acceptEstimate"));
    assert.match(server, /async function revisionSourceJob/);
    assert.match(list, /revisionSourceJob\(opened\)/);
    assert.match(read, /revisionSourceJob\(opened\)/);
    assert.match(read, /where project_id = \$\{job\.id\} and rev = \$\{data\.rev\}/);
    assert.match(read, /job: proposalFromSnapshot\(job, snap\)/);
    assert.doesNotMatch(publish, /revisionSourceJob/);
    assert.doesNotMatch(accept, /revisionSourceJob/);
    const print = readFileSync(join(import.meta.dirname, "..", "routes", "print.$ref.tsx"), "utf8");
    assert.match(print, /enabled: Boolean\(user && job\?\.status === "estimate"\) && !showingSnapshot/);
  });
});

describe("submitted revision error", () => {
  it("puts Create revision beside the lock error and runs createRevision", () => {
    const lines = readFileSync(join(import.meta.dirname, "..", "components", "line-items.tsx"), "utf8");
    const view = readFileSync(join(import.meta.dirname, "..", "components", "submitted-revision-error.tsx"), "utf8");
    const underDescription = lines.slice(
      lines.indexOf("<SubmittedRevisionError"),
      lines.indexOf("mt-3 overflow-x-auto"),
    );
    assert.doesNotMatch(lines, /First line is the summary header/);
    assert.match(underDescription, /SubmittedRevisionError/);
    assert.match(underDescription, /message=\{error\}/);
    assert.match(underDescription, /onCreate=\{\(\) => revise\.mutate\(\)\}/);
    assert.match(lines, /mutationFn: \(\) => createRevision\(\{ data: \{ ref: job\.number \} \}\)/);
    assert.doesNotMatch(lines, /data-testid="create-revision"/);
    assert.doesNotMatch(lines, /BidLockNote/);
    assert.doesNotMatch(lines, /data-testid="accepted-estimate-lock"/);
    const panel = readFileSync(join(import.meta.dirname, "..", "components", "revisions-panel.tsx"), "utf8");
    const held = panel.slice(panel.indexOf("bidIsHeld(job.status, job.bidState)"), panel.indexOf('data-testid="publish-revision"'));
    assert.match(held, /Create revision/);
    assert.match(held, /data-testid="accepted-estimate-lock"/);
    assert.match(held, /data-testid="create-revision"/);
    assert.match(held, /data-testid="create-revision-history"/);
    assert.match(held, /BidLockNote/);
    assert.ok(held.indexOf("BidLockNote") < held.indexOf("Create revision"), "Create revision sits with the lock note on the Revisions card");
    assert.match(panel, /mutationFn: \(\) => createRevision\(\{ data: \{ ref: job\.number \} \}\)/);
    const row = view.slice(view.indexOf('role="alert"'), view.indexOf("</p>"));
    assert.match(view, /PUBLISHED_REVISION_LOCK/);
    assert.ok(row.indexOf("{message}") < row.indexOf("Create revision"), "the button sits on the error row");
    assert.match(row, /data-testid="create-revision-from-error"/);
    assert.match(view, /createRevision\(\{ data: \{ ref: jobNumber \} \}\)/);
    assert.match(view, /if \(onCreate\) onCreate\(\)/);
    const editor = lines.slice(lines.indexOf("error={lineError === PUBLISHED_REVISION_LOCK"), lines.indexOf('aria-label="Delete line"'));
    assert.match(editor, /onCreate=\{onCreateRevision\}/);
    assert.match(editor, /message=\{lineError\}/);
    const detail = readFileSync(join(import.meta.dirname, "..", "components", "estimate-detail.tsx"), "utf8");
    const files = readFileSync(join(import.meta.dirname, "..", "components", "attachments.tsx"), "utf8");
    const page = readFileSync(join(import.meta.dirname, "..", "routes", "jobs.$ref.tsx"), "utf8");
    const accred = readFileSync(join(import.meta.dirname, "..", "components", "accreditation-panel.tsx"), "utf8");
    assert.match(detail, /<SubmittedRevisionError message=\{error\} jobNumber=\{job\.number\} onRevised=\{saved\} \/>/);
    assert.match(files, /<SubmittedRevisionError message=\{error\} jobNumber=\{existingRef\} onRevised=\{onSaved\} \/>/);
    assert.match(page, /saveError === PUBLISHED_REVISION_LOCK/);
    assert.match(page, /<SubmittedRevisionError/);
    assert.match(accred, /<SubmittedRevisionError/);
  });
});