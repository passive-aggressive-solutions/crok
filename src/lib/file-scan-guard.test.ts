/**
 * Every upload dialog has to reach the one scan. A new file input, or a writer
 * that stores bytes without requireCleanUpload / putModuleFile, fails this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");

function source(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    if (name === "node_modules" || name === "dist" || name === ".output") continue;
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) out.push(...walk(rel));
    else out.push(rel);
  }
  return out;
}

function body(file: string, symbol: string): string {
  const text = source(file);
  const start = text.search(new RegExp(`(?:export )?(?:async )?function ${symbol}\\b|export const ${symbol}\\b`));
  assert.ok(start >= 0, `${file} ${symbol}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/\n(?:export |async function |function )/);
  return text.slice(start, next < 0 ? undefined : start + 1 + next);
}

/** file, symbol. A body reaches the scan directly or by calling another row. */
const PATHS: readonly [string, string][] = [
  ["src/lib/module-volume.ts", "putModuleFile"],
  ["src/lib/shelf.ts", "storeShopFile"],
  ["src/lib/shelf.ts", "storeShelf"],
  ["src/lib/field-jobs.ts", "saveUploadedJobFile"],
  ["src/lib/field-jobs.ts", "addFieldFiles"],
  ["src/lib/field-jobs.ts", "addFieldFileChunk"],
  ["src/lib/field-jobs.ts", "addJobFilePiece"],
  ["src/lib/field-jobs.ts", "checkInFieldFile"],
  ["src/lib/field-jobs.ts", "checkInFieldFilePiece"],
  ["src/lib/field-jobs.ts", "scanAssembledDrop"],
  ["src/lib/jobs.ts", "addAttachment"],
  ["src/lib/jobs.ts", "finishShelfUpload"],
  ["src/lib/jobs.ts", "attachToJob"],
  ["src/lib/ingest.ts", "saveExpenseBuffer"],
  ["src/lib/ingest.ts", "addExpenseReceipt"],
  ["src/lib/ingest.ts", "finishExpenseUpload"],
  ["src/lib/ingest.ts", "addBidPacket"],
  ["src/lib/ingest.ts", "queueBidBuffer"],
  ["src/lib/ingest.ts", "finishBidUpload"],
  ["src/lib/office-save.ts", "storeOfficeToJob"],
  ["src/lib/industry-seeds.ts", "uploadIndustrySeedFile"],
  ["src/lib/industry-seeds.ts", "storeIndustrySeedOnVolume"],
  ["src/lib/purchasing.ts", "storePurchaseDocument"],
  ["src/lib/purchasing-core.ts", "storeDocument"],
  ["src/lib/logos.ts", "uploadLogo"],
  ["src/lib/accreditation.ts", "uploadAccreditation"],
  ["src/lib/note-images.ts", "uploadNoteImage"],
  ["src/lib/section-images.ts", "uploadSectionImage"],
  ["src/lib/vault.ts", "uploadVault"],
  ["src/lib/knox-scan.ts", "scanPlainFile"],
  ["src/lib/knox-drop.ts", "scanKnoxPlain"],
  ["src/lib/recruit-ats.ts", "uploadResume"],
  ["src/lib/careers.server.ts", "handleApply"],
  ["src/lib/careers.server.ts", "dispatchCareers"],
  ["src/lib/careers.server.ts", "handleCareersRequest"],
  ["src/lib/seeker/profile.server.ts", "uploadResume"],
  ["src/lib/shared-import.ts", "uploadSharedImport"],
  ["src/lib/bid-points.ts", "finishBidPointsUpload"],
  ["src/lib/bid-points-run.ts", "acceptBidPointsFile"],
  ["src/lib/shared-import-modules.ts", "writeCandidate"],
  ["src/lib/shared-import-modules.ts", "writeExpense"],
  ["src/lib/accounting-import.ts", "uploadImport"],
  ["src/lib/accounting-import-core.ts", "stageImport"],
  ["src/lib/mail.ts", "sendMessage"],
  ["src/lib/ai-image.ts", "saveAiImageToJob"],
  ["src/lib/ai-image.ts", "pollAiImage"],
  ["src/lib/ai-image-core.ts", "refreshImage"],
  ["src/lib/ai-docs.ts", "indexAiDocument"],
  ["src/lib/ai-docs-lane.server.ts", "scanForIndex"],
  ["src/lib/ai-chat.ts", "acceptImages"],
  ["src/lib/ai-studio.ts", "acceptStudioImage"],
  ["src/lib/ai-studio-core.ts", "saveStudioFile"],
  ["src/lib/system-import-store.ts", "addFiles"],
  ["src/lib/ai-chat.ts", "acceptVideos"],
  ["src/lib/ai-chat.ts", "sendAiMessage"],
  ["src/lib/estimating-workbook.ts", "finishEstimatingUpload"],
  ["src/lib/assembly-block.ts", "finishAssemblyBlockUpload"],
  ["src/lib/assembly-block-job.ts", "startAssemblyBlockParse"],
  ["src/lib/assembly-block-job.ts", "runAssemblyBlockParse"],
  ["src/lib/estimating-workbook-run.ts", "finishEstimatingUpload"],
  ["src/lib/estimating-workbook-run.ts", "runUploadParse"],
  ["src/lib/estimating-workbook-run.ts", "stageStoredUpload"],
  ["src/lib/estimating-workbook-run.ts", "stageEstimating"],
  ["src/lib/software-store.ts", "acceptSoftwareBytes"],
  ["src/lib/engineering/store.ts", "acceptDrawingBytes"],
  ["src/lib/engineering/store.ts", "storeDrawing"],
  ["src/lib/engineering/store.ts", "addDrawingRevision"],
  ["src/lib/engineering/store.ts", "receiveDrawingChunk"],
  ["src/lib/engineering/add-batch.ts", "commitAddedDrawing"],
  ["src/lib/directory-import.ts", "importDirectory"],
  ["src/lib/outlook-people-import.ts", "stageOutlookPeople"],
  ["src/lib/chat-files.ts", "saveChatAttachment"],
  ["src/lib/feedback-files.ts", "acceptFeedbackFiles"],
  ["src/lib/manufacturing/qc.ts", "addQcCheckFile"],
  ["src/lib/manufacturing/shipping.ts", "addShipmentPod"],
  ["src/lib/manufacturing/shipping.ts", "importShipments"],
  ["src/lib/software-store.ts", "receiveSoftwareChunk"],
  ["src/lib/software.ts", "putSoftwareChunk"],
  ["src/lib/software.ts", "fetchSoftwareFile"],
  ["src/lib/file-scan.ts", "scanVerdict"],
  ["src/lib/company-archive-core.ts", "acceptCompanyArchive"],
  ["src/lib/company-archive-core.ts", "restoreCompanyFor"],
  ["src/lib/recruit-scan.server.ts", "scanBytes"],
  ["scripts/office-session.js", "completeUpload"],
  ["scripts/office-session.js", "storeResult"],
];

const LEAVES = ["requireCleanUpload", "requireCleanUploadRetry", "requireCleanStream", "requireCleanResponse", "scanBuffer", "scanFile", "scanGatewayBytes", "scanGatewayStream", "scanGatewayFile", "scanRemoteBytes"];

function reaches(file: string, symbol: string, stack = new Set<string>()): boolean {
  const key = `${file}#${symbol}`;
  if (stack.has(key)) return false;
  stack.add(key);
  const chunk = body(file, symbol);
  if (LEAVES.some((name) => chunk.includes(`${name}(`))) return true;
  for (const [otherFile, other] of PATHS) {
    if (otherFile === file && other === symbol) continue;
    if (!new RegExp(`\\b${other}\\b`).test(chunk)) continue;
    if (reaches(otherFile, other, stack)) return true;
  }
  return false;
}

/**
 * Dialog file → server symbol, "shared" for the pick control, or "local" when
 * the bytes stay in the browser and never enter CROK.
 */
const DIALOGS: Record<string, string> = {
  "src/components/file-upload-pick.tsx": "shared",
  "src/components/attachments.tsx": "addAttachment",
  "src/components/estimating-workbook-desk.tsx": "finishEstimatingUpload",
  "src/components/assembly-block-sync.tsx": "finishAssemblyBlockUpload",
  "src/components/recruit-board.tsx": "uploadResume",
  "src/components/purchasing-desk.tsx": "storeDocument",
  "src/components/shared-import-desk.tsx": "uploadSharedImport",
  "src/components/bid-points-desk.tsx": "finishBidPointsUpload",
  "src/components/sheet-import.tsx": "local",
  "src/components/shop-doc.tsx": "local",
  "src/components/shop-sheet.tsx": "local",
  "src/components/job-setup.tsx": "uploadIndustrySeedFile",
  "src/components/local-ai-desk.tsx": "acceptImages",
  "src/components/local-ai-studio.tsx": "acceptStudioImage",
  "src/components/local-ai-documents.tsx": "indexAiDocument",
  "src/components/my-files.tsx": "completeUpload",
  "src/components/my-inbox.tsx": "sendMessage",
  "src/components/drop-card.tsx": "scanKnoxPlain",
  "src/components/job-explorer.tsx": "addFieldFiles",
  "src/components/account-books-import.tsx": "stageImport",
  "src/components/accreditation-panel.tsx": "uploadAccreditation",
  "src/components/note-image-picker.tsx": "uploadNoteImage",
  "src/components/section-images.tsx": "uploadSectionImage",
  "src/components/bid-packet.tsx": "finishBidUpload",
  "src/routes/expense.tsx": "saveExpenseBuffer",
  "src/routes/print-options.tsx": "uploadLogo",
  "src/lib/careers.server.ts": "handleApply",
  "src/lib/seeker/pages.server.ts": "uploadResume",
  "src/components/software-desk.tsx": "putSoftwareChunk",
  "src/components/chat-text.tsx": "saveChatAttachment",
  "src/components/feedback-files.tsx": "acceptFeedbackFiles",
  "src/components/qc-desk.tsx": "addQcCheckFile",
  "src/components/system-import-desk.tsx": "addFiles",
  "src/components/shipping-desk.tsx": "addShipmentPod",
  "src/components/directory-import.tsx": "importDirectory",
  "src/components/people-import.tsx": "stageOutlookPeople",
  "src/components/company-data.tsx": "acceptCompanyArchive",
  "src/components/engineering-desk.tsx": "acceptDrawingBytes",
  "src/components/drawing-add.tsx": "acceptDrawingBytes",
  "src/components/drawing-import.tsx": "acceptDrawingBytes",
};

const SCAN_FALSE_OK = new Set([
  "src/lib/module-file-backfill-run.ts",
  "src/lib/recruit-ats.ts",
  "src/lib/careers.server.ts",
  "src/lib/seeker/profile.server.ts",
  "src/lib/engineering/store.ts",
]);

describe("file scan guard", () => {
  it("putModuleFile scans before the volume write", () => {
    const chunk = body("src/lib/module-volume.ts", "putModuleFile");
    const scanAt = chunk.indexOf("requireCleanUpload");
    const writeAt = chunk.indexOf("putDrop");
    assert.ok(scanAt >= 0 && writeAt > scanAt);
    assert.match(chunk, /opts\.scan !== false/);
  });

  it("every upload path reaches the scan", () => {
    const missed = PATHS.filter(([file, symbol]) => !reaches(file, symbol));
    assert.deepEqual(
      missed.map(([file, symbol]) => `${file} ${symbol}`),
      [],
    );
  });

  it("scan: false is a backfill or a sealed copy of a file already scanned", () => {
    const hits: string[] = [];
    for (const file of [...walk("src"), ...walk("scripts")]) {
      if (!/\.(ts|tsx|js|mjs)$/.test(file) || file.includes(".test.")) continue;
      if (!source(file).includes("scan: false") && !source(file).includes("scan:false")) continue;
      hits.push(file);
      assert.ok(SCAN_FALSE_OK.has(file), file);
      if (file === "src/lib/module-file-backfill-run.ts") continue;
      const text = source(file);
      const at = text.indexOf("scan: false");
      const prior = text.slice(0, at);
      assert.ok(prior.includes("requireCleanUpload"), `${file} skips the scan`);
    }
    assert.ok(hits.includes("src/lib/module-file-backfill-run.ts"));
  });

  it("a new open-file dialog is classified, and CRM has none", () => {
    const found = new Set<string>();
    for (const file of walk("src")) {
      if (!/\.(ts|tsx)$/.test(file) || file.includes(".test.")) continue;
      const text = source(file);
      if (/type=["']file["']/.test(text) || text.includes("FileUploadPick")) found.add(file);
    }
    const unknown = [...found].filter((file) => !DIALOGS[file]).sort();
    assert.deepEqual(unknown, []);
    const stale = Object.keys(DIALOGS).filter((file) => !found.has(file)).sort();
    assert.deepEqual(stale, []);
    for (const [file, symbol] of Object.entries(DIALOGS)) {
      if (symbol === "shared" || symbol === "local") continue;
      const hit = PATHS.some(([path, name]) => name === symbol && reaches(path, name));
      assert.ok(hit, `${file} → ${symbol}`);
    }
    assert.equal(source("src/lib/crm.ts").includes('type="file"'), false);
    assert.equal(source("src/lib/crm-core.ts").includes("putModuleFile"), false);
    const office = source("scripts/office-session.js");
    const door = source("scripts/clamd-instream.cjs");
    const complete = body("scripts/office-session.js", "completeUpload");
    const save = body("scripts/office-session.js", "storeResult");
    const scanAt = complete.indexOf("scanFile(");
    const afterScan = complete.slice(scanAt);
    assert.ok(scanAt >= 0 && scanAt < complete.indexOf(".rename("));
    assert.ok(afterScan.indexOf("dropUpload(") >= 0 && afterScan.indexOf("dropUpload(") < afterScan.indexOf(".rename("));
    assert.match(complete, /scanned\.result !== "clean"/);
    assert.ok(save.indexOf("scanBuffer(") >= 0 && save.indexOf("scanBuffer(") < save.indexOf("writeAtomic("));
    assert.match(save, /scanned\.result !== "clean"/);
    assert.match(office, /office-session\.js --doctor/);
    assert.match(office, /officeScannerDoctor/);
    assert.equal(office.includes("zINSTREAM"), false);
    assert.equal(office.includes("CLAMD_HOST"), false);
    assert.equal(office.includes("CLAMD_PORT"), false);
    assert.equal(office.includes("3310"), false);
    assert.equal(office.includes("createConnection"), false);
    assert.match(door, /scanGatewayFile/);
    assert.match(door, /scanGatewayBytes/);
    assert.match(door, /probeScanner/);
    assert.equal(door.includes("zINSTREAM"), false);
    assert.equal(door.includes("createConnection"), false);
    assert.equal(door.includes("3310"), false);
    assert.match(source("scripts/scan-gateway.mjs"), /function gatewayFileDeadline/);
    assert.match(office, /function officeScanDeadline/);
    assert.equal(office.includes("import("), false);
    assert.match(source("src/lib/office-save.ts"), /requireCleanUpload|storeShopFile/);
  });

  it("a sandbox drop scans plaintext before a ticket and deletes the object without one", () => {
    const drop = source("src/lib/knox-drop.ts");
    const scan = body("src/lib/knox-drop.ts", "scanKnoxPlain");
    const plain = body("src/lib/knox-scan.ts", "scanPlainFile");
    const spool = body("src/lib/knox-scan.ts", "writeKnoxScanChunk");
    const finish = body("src/lib/knox-drop.ts", "finishKnoxDrop");
    const put = body("src/lib/knox-drop.ts", "putKnoxDrop");
    assert.match(plain, /requireCleanStream\(/);
    assert.match(plain, /"upload"/);
    assert.match(scan, /scanPlainFile\(/);
    assert.match(scan, /writeKnoxScanChunk\(/);
    assert.doesNotMatch(scan, /putChunk\(/);
    assert.doesNotMatch(scan, /filename/);
    assert.ok(spool.indexOf("await scan(") < spool.indexOf("issueKnoxScanTicket"));
    assert.match(spool, /finally/);
    assert.match(spool, /destroySpool\(/);
    assert.match(put, /peekKnoxScanTicket\(/);
    assert.ok(put.indexOf("peekKnoxScanTicket") < put.indexOf("putChunk"));
    assert.doesNotMatch(put, /requireCleanResponse\(/);
    assert.doesNotMatch(put, /upsertKnoxDrop\(/);
    assert.match(finish, /consumeKnoxScanTicket\(/);
    assert.match(finish, /method: "DELETE"/);
    assert.match(finish, /upsertKnoxDrop\(/);
    assert.ok(finish.indexOf("consumeKnoxScanTicket") < finish.indexOf("method: \"DELETE\""));
    assert.ok(finish.indexOf("method: \"DELETE\"") < finish.indexOf("upsertKnoxDrop"));
    assert.doesNotMatch(drop, /requireCleanResponse\(/);
    assert.doesNotMatch(drop, /scanAndRecordKnoxDrop/);
    const run = source("src/lib/knox-drop-run.ts");
    const flow = run.slice(run.indexOf("export async function runKnoxDrop"));
    assert.ok(flow.indexOf("args.scanChunk") < flow.indexOf("SEAL_STAGE"));
    assert.ok(flow.indexOf("SEAL_STAGE") < flow.indexOf("args.putChunk"));
  });
});
