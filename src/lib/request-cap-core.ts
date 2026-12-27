/**
 * One request, one clock, one JSON size.
 * Long work has a named clock. Streamed and binary responses are not held to the JSON size.
 * The Ref is the same short id the shop sees on screen.
 *
 * TanStack server functions are POST or GET `/_serverFn/<id>`.
 * In dev the id is base64url JSON `{ file, export }` and export ends in `_createServerFn_handler`.
 * In a production build the id is the sha256 of `src/lib/file.ts--export_createServerFn_handler`.
 */
import { createHash } from "node:crypto";

export const REQUEST_TIMEOUT_MS = 30_000;
export const RESPONSE_MAX_BYTES = 8 * 1024 * 1024;

/** Same wait as the virus-scan client: at least 5 minutes, 5 seconds per MiB, at most 40 minutes. */
export const SCAN_FLOOR_MS = 300_000;
export const SCAN_PER_MIB_MS = 5_000;
export const SCAN_CAP_MS = 2_400_000;
export const WORKBOOK_MS = 15 * 60 * 1000;
export const COMPANY_MS = 60 * 60 * 1000;
export const LONG_MS = 15 * 60 * 1000;

export type RequestBudgetName = "default" | "scan" | "workbook" | "company" | "model" | "sweep" | "print";

type FnBudget = { file: string; fn: string; budget: RequestBudgetName };

/**
 * Handlers that can outlast 30 seconds. The helper backup request is not here:
 * it writes a marker and returns. The dump runs in the host timer.
 */
const SERVER_FNS: FnBudget[] = [
  { file: "src/lib/estimating-workbook.ts", fn: "finishEstimatingUpload", budget: "workbook" },
  { file: "src/lib/estimating-workbook.ts", fn: "commitEstimatingImport", budget: "workbook" },
  { file: "src/lib/estimating-workbook.ts", fn: "undoEstimatingImport", budget: "workbook" },
  { file: "src/lib/estimating-workbook.ts", fn: "putEstimatingChunk", budget: "scan" },
  { file: "src/lib/jobs.ts", fn: "addAttachment", budget: "scan" },
  { file: "src/lib/jobs.ts", fn: "finishShelfUpload", budget: "scan" },
  { file: "src/lib/bid-points.ts", fn: "finishBidPointsUpload", budget: "scan" },
  { file: "src/lib/file-chunks.ts", fn: "putFileChunk", budget: "scan" },
  { file: "src/lib/field-jobs.ts", fn: "addFieldFileChunk", budget: "scan" },
  { file: "src/lib/field-jobs.ts", fn: "addJobFilePiece", budget: "scan" },
  { file: "src/lib/field-jobs.ts", fn: "addFieldFiles", budget: "scan" },
  { file: "src/lib/field-jobs.ts", fn: "checkInFieldFile", budget: "scan" },
  { file: "src/lib/field-jobs.ts", fn: "checkInFieldFilePiece", budget: "scan" },
  { file: "src/lib/vault.ts", fn: "uploadVault", budget: "scan" },
  { file: "src/lib/knox-drop.ts", fn: "scanKnoxPlain", budget: "scan" },
  { file: "src/lib/knox-drop.ts", fn: "putKnoxDrop", budget: "scan" },
  { file: "src/lib/knox-drop.ts", fn: "finishKnoxDrop", budget: "scan" },
  { file: "src/lib/software.ts", fn: "putSoftwareChunk", budget: "scan" },
  { file: "src/lib/software.ts", fn: "fetchSoftwareFile", budget: "scan" },
  { file: "src/lib/accounting-import.ts", fn: "uploadImport", budget: "scan" },
  { file: "src/lib/accounting-import.ts", fn: "runImport", budget: "scan" },
  { file: "src/lib/shared-import.ts", fn: "uploadSharedImport", budget: "scan" },
  { file: "src/lib/shared-import.ts", fn: "runSharedImport", budget: "scan" },
  { file: "src/lib/assembly-import.ts", fn: "previewAssemblyImport", budget: "scan" },
  { file: "src/lib/assembly-import.ts", fn: "commitAssemblyImport", budget: "scan" },
  { file: "src/lib/directory-import.ts", fn: "importDirectory", budget: "scan" },
  { file: "src/lib/office-save.ts", fn: "storeOfficeToJob", budget: "scan" },
  { file: "src/lib/accreditation.ts", fn: "uploadAccreditation", budget: "scan" },
  { file: "src/lib/note-images.ts", fn: "uploadNoteImage", budget: "scan" },
  { file: "src/lib/logos.ts", fn: "uploadLogo", budget: "scan" },
  { file: "src/lib/shelf.ts", fn: "storeShelf", budget: "scan" },
  { file: "src/lib/industry-seeds.ts", fn: "uploadIndustrySeedFile", budget: "scan" },
  { file: "src/lib/mail.ts", fn: "sendMessage", budget: "scan" },
  { file: "src/lib/recruit-ats.ts", fn: "uploadResume", budget: "scan" },
  { file: "src/lib/chat-stage2.ts", fn: "uploadChatFile", budget: "scan" },
  { file: "src/lib/feedback.ts", fn: "submitFeedback", budget: "scan" },
  { file: "src/lib/feedback.ts", fn: "addFeedbackFiles", budget: "scan" },
  { file: "src/lib/purchasing.ts", fn: "storePurchaseDocument", budget: "scan" },
  { file: "src/lib/ai-docs.ts", fn: "indexAiDocument", budget: "scan" },
  { file: "src/lib/company-archive.ts", fn: "exportCompany", budget: "company" },
  { file: "src/lib/company-archive.ts", fn: "restoreCompanyExport", budget: "company" },
  { file: "src/lib/company-archive.ts", fn: "resetCompany", budget: "company" },
  { file: "src/lib/ai-chat.ts", fn: "sendAiMessage", budget: "model" },
  { file: "src/lib/ai-docs.ts", fn: "describeAiDrawing", budget: "model" },
  { file: "src/lib/ai-image.ts", fn: "startAiImage", budget: "model" },
  { file: "src/lib/helper-brain.ts", fn: "refreshHelperIndex", budget: "sweep" },
  { file: "src/lib/import-connect.ts", fn: "pullImportConnection", budget: "sweep" },
];

const ROUTES: { test: RegExp; budget: RequestBudgetName }[] = [
  { test: /^\/api\/company-export(?:\/|$)/, budget: "company" },
  { test: /^\/api\/(?:ai-chat-stream|helper-ask|chat-live)(?:\/|$)/, budget: "model" },
  { test: /^\/api\/(?:recruit-scan|seeker-sweep|knox-sweep|telemetry-prune|price-cutover|demo-wipe)(?:\/|$)/, budget: "sweep" },
  { test: /^\/api\/(?:gpu-queue|software-file|chat-file|feedback-file|acct-file|approval-file|letterhead-logo|accred-logo|note-image|drawing-file|files|volume)(?:\/|$)/, budget: "scan" },
  { test: /^\/print(?:\/|$)/, budget: "print" },
  { test: /\/(?:download|attachments)(?:\/|$)/, budget: "scan" },
  { test: /^\/account\/resume(?:\/|$)/, budget: "scan" },
  { test: /^\/c\/[^/]+\/jobs\/\d+(?:\/|$)/, budget: "scan" },
];

export function requestTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number((env.CROK_REQUEST_TIMEOUT_MS || "").trim());
  if (!Number.isInteger(n) || n < 1000 || n > 600_000) return REQUEST_TIMEOUT_MS;
  return n;
}

export function responseMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number((env.CROK_RESPONSE_MAX_BYTES || "").trim());
  if (!Number.isInteger(n) || n < 1024 || n > 200 * 1024 * 1024) return RESPONSE_MAX_BYTES;
  return n;
}

/** At least 5 minutes, about 5 seconds per MiB, at most 40 minutes. */
export function scanDeadlineMs(bytes: number): number {
  const mb = Math.ceil(Math.max(0, Number(bytes) || 0) / (1024 * 1024));
  return Math.min(SCAN_CAP_MS, Math.max(SCAN_FLOOR_MS, mb * SCAN_PER_MIB_MS));
}

/**
 * A finish call sends an id, not the file. The scan of the stored file still
 * uses the 40 minute cap. A body of at least 1 MiB uses the size-based wait.
 */
export function scanBudgetMs(bytes: number): number {
  if (!(bytes >= 1024 * 1024)) return SCAN_CAP_MS;
  return scanDeadlineMs(bytes);
}

function namedMs(budget: RequestBudgetName, bytes: number): number {
  if (budget === "scan") return scanBudgetMs(bytes);
  if (budget === "workbook") return Math.max(WORKBOOK_MS, bytes >= 1024 * 1024 ? scanDeadlineMs(bytes) : 0);
  if (budget === "company") return COMPANY_MS;
  if (budget === "model" || budget === "print") return LONG_MS;
  if (budget === "sweep") return SCAN_CAP_MS;
  return REQUEST_TIMEOUT_MS;
}

export function serverFnProdId(file: string, fn: string): string {
  return createHash("sha256").update(`${file}--${fn}_createServerFn_handler`).digest("hex");
}

export function serverFnDevId(file: string, fn: string): string {
  const payload = JSON.stringify({
    file: `/${file}?tss-serverfn-split`,
    export: `${fn}_createServerFn_handler`,
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

function fnBudget(file: string, fn: string): RequestBudgetName | null {
  const hit = SERVER_FNS.find((row) => row.fn === fn && (file === row.file || file.endsWith(`/${row.file}`)));
  return hit?.budget ?? null;
}

function budgetFromServerFn(id: string): RequestBudgetName | null {
  if (/^[a-f0-9]{64}$/.test(id)) {
    for (const row of SERVER_FNS) {
      if (serverFnProdId(row.file, row.fn) === id) return row.budget;
    }
    return null;
  }
  try {
    const json = JSON.parse(Buffer.from(id, "base64url").toString("utf8")) as { file?: unknown; export?: unknown };
    if (typeof json.file !== "string" || typeof json.export !== "string") return null;
    const file = json.file.replace(/\\/g, "/").replace(/\?.*$/, "").replace(/^\/+/, "");
    const fn = json.export.replace(/_createServerFn_handler(?:_\d+)?$/, "");
    return fnBudget(file, fn);
  } catch {
    return null;
  }
}

export function requestBudget(
  pathname: string,
  bytes = 0,
  env: NodeJS.ProcessEnv = process.env,
): { name: RequestBudgetName; ms: number } {
  const path = (pathname || "/").split("?")[0] || "/";
  let name: RequestBudgetName = "default";
  const serverFn = /^\/_serverFn\/([^/]+)/.exec(path);
  if (serverFn) {
    name = budgetFromServerFn(decodeURIComponent(serverFn[1] || "")) ?? "default";
  } else {
    name = ROUTES.find((row) => row.test.test(path))?.budget ?? "default";
  }
  const ms = name === "default" ? requestTimeoutMs(env) : namedMs(name, bytes);
  return { name, ms };
}

/** JSON is measured. Streams, framed server-function bodies, and binary downloads are not. */
export function responseCappedAsJson(contentType: string | null | undefined): boolean {
  const type = (contentType || "").toLowerCase();
  if (!type.includes("json")) return false;
  if (type.includes("text/event-stream") || type.includes("ndjson") || type.includes("x-tss-framed")) return false;
  return type.includes("application/json") || type.includes("+json");
}

export function requestCapMessage(ref: string, kind: "time" | "size"): string {
  const why = kind === "time" ? "This request took too long." : "This response is too large.";
  return `${why} Ref ${ref}.`;
}

export function requestCapLog(input: { ref: string; route: string; ms: number; bytes: number; outcome: string; budget?: string }): string {
  const n = (value: number) => String(Math.max(0, Math.round(Number.isFinite(value) ? value : 0)));
  const budget = (input.budget || "default").replace(/[^a-z]/g, "").slice(0, 20) || "default";
  return `request cap ref=${input.ref} route=${input.route.slice(0, 120)} ms=${n(input.ms)} bytes=${n(input.bytes)} outcome=${input.outcome} budget=${budget}`;
}
