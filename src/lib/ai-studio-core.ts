/**
 * Studio on the shop GPU. Pictures and short videos stay in My Files.
 * This module decides what may be asked. It does not talk to the GPU.
 * Grok and other cloud models are not part of this path.
 */
import { createHash } from "node:crypto";
import type { Query } from "./ai-chat-core.ts";
import { requireCleanUpload } from "./file-scan.ts";

export class StudioError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "StudioError";
    this.status = status;
  }
}

export const AI_STUDIO_FOLDER = "AI Studio";
export const STUDIO_BLOCKED = "That prompt is blocked by the shop's image rules.";
export const STUDIO_OPEN_LIMIT = 2;
export const STUDIO_OPEN_LIMIT_MESSAGE = "You already have studio work waiting. Try again when it finishes.";
export const STUDIO_PROMPT_MAX = 2000;
export const STUDIO_NEGATIVE_MAX = 1000;
export const STUDIO_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

export const STUDIO_KINDS = ["image", "video"] as const;
export type StudioKind = (typeof STUDIO_KINDS)[number];

export const STUDIO_STATUSES = ["queued", "waiting", "rendering", "saving", "done", "failed", "canceled"] as const;
export type StudioStatus = (typeof STUDIO_STATUSES)[number];

export type StudioModelId = "wan-5b" | "wan-14b" | "z-image" | "ming";

export type StudioModel = {
  id: StudioModelId;
  kind: StudioKind;
  label: string;
  width: number;
  height: number;
};

/** Plain names for the model picker. The ids are what the gateway runs. */
export const STUDIO_MODELS: readonly StudioModel[] = [
  { id: "wan-5b", kind: "video", label: "Fast video (Wan 5B)", width: 1280, height: 704 },
  { id: "wan-14b", kind: "video", label: "Best video (Wan 14B)", width: 832, height: 480 },
  { id: "z-image", kind: "image", label: "Fast image (Z-Image)", width: 1024, height: 1024 },
  { id: "ming", kind: "image", label: "Design image (Ming)", width: 1024, height: 1024 },
];

export const STUDIO_VIDEO_LENGTHS = [3, 5] as const;
export const STUDIO_VIDEO_SIZES = [
  { width: 1280, height: 704, label: "1280 × 704" },
  { width: 832, height: 480, label: "832 × 480" },
] as const;
export const STUDIO_IMAGE_SIZES = [{ width: 1024, height: 1024, label: "1024 × 1024" }] as const;
/** Step counts baked into the ComfyUI workflows. Ming is 12. Z-Image is 8. Video is 20. */
export function modelSteps(id: StudioModelId): number {
  if (id === "ming") return 12;
  if (id === "z-image") return 8;
  return 20;
}

/** Frames are 4n+1, matching the workflows measured on the 4090. */
export function studioFrames(modelId: StudioModelId, seconds: number): { frames: number; fps: number } {
  const fps = modelId === "wan-5b" ? 24 : 16;
  const raw = Math.max(1, fps * seconds);
  const n = Math.max(1, Math.round((raw - 1) / 4));
  return { frames: 4 * n + 1, fps };
}

/** Typical seconds from the measured jobs, plus RIFE (~13 s) and SeedVR2 (~26 s). */
export function studioEstimateSeconds(
  modelId: StudioModelId,
  seconds: number,
  width: number,
  height: number,
  smooth: boolean,
  upscale: boolean,
): number {
  const model = studioModel(modelId);
  const pixels = model && model.width * model.height > 0 ? (width * height) / (model.width * model.height) : 1;
  let base = 10;
  if (modelId === "ming") base = 20;
  else if (modelId === "z-image") base = 10;
  else if (modelId === "wan-5b") base = 94 * (studioFrames(modelId, seconds).frames / 73) * pixels;
  else if (modelId === "wan-14b") base = 206 * (studioFrames(modelId, seconds).frames / 49) * pixels;
  if (smooth) base += 13;
  if (upscale) base += 26;
  return Math.max(5, Math.round(base));
}

export type StudioViewer = {
  shopId: string;
  userId: string;
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
};

export type StudioRequest = {
  kind: StudioKind;
  modelId: StudioModelId;
  prompt: string;
  negative: string;
  seconds: number;
  width: number;
  height: number;
  steps: number;
  smooth: boolean;
  upscale: boolean;
  imageBase64: string;
};

export type StudioJobRow = {
  id: string;
  shopId: string;
  userId: string;
  gatewayId: string;
  kind: StudioKind;
  modelId: string;
  promptSealed: string;
  negativeSealed: string;
  status: StudioStatus;
  progress: number;
  position: number;
  etaSeconds: number | null;
  elapsedSeconds: number | null;
  width: number;
  height: number;
  durationSeconds: number;
  steps: number;
  smooth: boolean;
  upscale: boolean;
  fileId: string;
  fileName: string;
  error: string;
  createdAt: string;
};

export type StudioJobView = {
  id: string;
  own: boolean;
  canCancel: boolean;
  kind: StudioKind;
  modelId: string;
  modelLabel: string;
  status: StudioStatus;
  statusLabel: string;
  progress: number;
  position: number;
  placeLabel: string;
  etaSeconds: number | null;
  elapsedSeconds: number | null;
  etaLabel: string;
  promptPreview: string;
  fileId: string;
  fileName: string;
  error: string;
  createdAt: string;
};

export type StudioAction = "cancel" | "open" | "download";

type Floor = (text: string) => boolean;

export function canManageStudio(v: Pick<StudioViewer, "role" | "isOwner" | "isDeveloper">): boolean {
  if (v.isOwner || v.isDeveloper) return true;
  const role = (v.role || "").trim().toLowerCase();
  return role === "owner" || role === "admin";
}

export function studioModel(id: string): StudioModel | null {
  return STUDIO_MODELS.find((model) => model.id === id) ?? null;
}

export function studioModelLabel(id: string): string {
  return studioModel(id)?.label ?? id;
}

export function modelsForKind(kind: StudioKind): StudioModel[] {
  return STUDIO_MODELS.filter((model) => model.kind === kind);
}

export function defaultStudioRequest(kind: StudioKind = "image"): StudioRequest {
  const model = modelsForKind(kind)[0] ?? STUDIO_MODELS[2];
  return {
    kind,
    modelId: model.id,
    prompt: "",
    negative: "",
    seconds: kind === "video" ? 3 : 0,
    width: model.width,
    height: model.height,
    steps: modelSteps(model.id),
    smooth: false,
    upscale: false,
    imageBase64: "",
  };
}

export function studioContext(shopId: string, userId: string, jobId: string): string {
  return `${shopId}:${userId}:studio:${jobId}`;
}

/** Words, never color alone. ComfyUI does not report a percent, so Rendering has no bar. */
export function studioStatusLabel(status: StudioStatus): string {
  if (status === "queued") return "Queued";
  if (status === "waiting") return "Waiting for GPU";
  if (status === "rendering") return "Rendering";
  if (status === "saving") return "Saving";
  if (status === "done") return "Done";
  if (status === "failed") return "Failed";
  return "Canceled";
}

export function studioElapsedLabel(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "";
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")} elapsed`;
}

export function studioPlaceLabel(status: StudioStatus, position: number): string {
  if (status !== "queued" || !Number.isInteger(position) || position < 1) return "";
  return `${position} in line`;
}

export function studioEtaLabel(status: StudioStatus, etaSeconds: number | null): string {
  if (status === "done" || status === "failed" || status === "canceled") return "";
  if (etaSeconds == null || !Number.isFinite(etaSeconds) || etaSeconds < 1) return "";
  const whole = Math.round(etaSeconds);
  if (whole < 90) return `about ${whole} s`;
  const minutes = Math.max(1, Math.round(whole / 60));
  return minutes === 1 ? "about 1 min" : `about ${minutes} min`;
}

export function studioLine(job: {
  status: StudioStatus;
  position: number;
  etaSeconds: number | null;
  elapsedSeconds: number | null;
  error: string;
}): string {
  if (job.status === "failed") {
    if (job.error.startsWith("Failed")) return job.error;
    if (job.error) return `Failed: ${job.error}`;
    return "Failed";
  }
  const elapsed = job.status === "rendering" || job.status === "waiting" ? studioElapsedLabel(job.elapsedSeconds) : "";
  return [studioStatusLabel(job.status), studioPlaceLabel(job.status, job.position), elapsed, studioEtaLabel(job.status, job.etaSeconds)]
    .filter(Boolean)
    .join(" · ");
}

export type StudioDeposit = (
  bytes: Uint8Array,
  filename: string,
  folder: string,
) => Promise<{ id: string; name: string }>;

/** Scan, then hand the bytes to My Files. The deposit runs only after a clean scan. */
export async function saveStudioFile(
  bytes: Uint8Array,
  filename: string,
  deposit: StudioDeposit,
): Promise<{ id: string; name: string; folder: string }> {
  await requireCleanUpload(bytes, filename);
  const saved = await deposit(bytes, filename, AI_STUDIO_FOLDER);
  return { id: saved.id, name: saved.name, folder: AI_STUDIO_FOLDER };
}

/** Check size and hash, then scan and store. A mismatch never reaches My Files. */
export async function storeStudioResult(
  bytes: Uint8Array,
  meta: { size: number; sha256: string; filename: string },
  deposit: StudioDeposit,
): Promise<{ id: string; name: string; folder: string }> {
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (!studioBytesMatch(meta.size, meta.sha256, bytes.byteLength, sha)) {
    throw new StudioError("The studio file did not match the GPU copy.");
  }
  return saveStudioFile(bytes, meta.filename, deposit);
}

export function studioBytesMatch(size: number, sha256: string, actualSize: number, actualSha: string): boolean {
  const expect = sha256.trim().toLowerCase();
  const got = actualSha.trim().toLowerCase();
  return Number.isInteger(size) && size > 0 && size === actualSize && /^[a-f0-9]{64}$/.test(expect) && expect === got;
}

export function studioWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function canSeeStudioJob(viewer: StudioViewer, job: { shopId: string; userId: string }): boolean {
  if (job.shopId !== viewer.shopId) return false;
  if (job.userId === viewer.userId) return true;
  return canManageStudio(viewer);
}

export function canCancelStudioJob(
  viewer: StudioViewer,
  job: { shopId: string; userId: string; status: StudioStatus },
): boolean {
  if (!canSeeStudioJob(viewer, job)) return false;
  if (job.status !== "queued" && job.status !== "waiting" && job.status !== "rendering") return false;
  if (job.userId === viewer.userId) return true;
  return canManageStudio(viewer);
}

export function studioActionIds(job: {
  canCancel: boolean;
  own: boolean;
  fileId: string;
  status: StudioStatus;
}): StudioAction[] {
  const ids: StudioAction[] = [];
  if (job.canCancel && (job.status === "queued" || job.status === "waiting" || job.status === "rendering")) ids.push("cancel");
  if (job.own && job.fileId && job.status === "done") {
    ids.push("open");
    ids.push("download");
  }
  return ids;
}

export function studioOpenCount(jobs: { userId: string; status: StudioStatus }[], userId: string): number {
  return jobs.filter(
    (job) =>
      job.userId === userId &&
      (job.status === "queued" || job.status === "waiting" || job.status === "rendering" || job.status === "saving"),
  ).length;
}

export function screenStudioText(text: string, floor: Floor): string | null {
  if (!text.trim()) return null;
  if (floor(text)) return STUDIO_BLOCKED;
  return null;
}

function cleanText(value: unknown, max: number, label: string): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new StudioError(`${label} must be text.`);
  const text = value.trim();
  if (text.length > max) throw new StudioError(`${label} is too long.`);
  return text;
}

function flag(value: unknown, label: string): boolean {
  if (value == null || value === false) return false;
  if (value === true) return true;
  throw new StudioError(`${label} must be on or off.`);
}

export function parseStudioRequest(input: {
  kind?: unknown;
  modelId?: unknown;
  prompt?: unknown;
  negative?: unknown;
  seconds?: unknown;
  width?: unknown;
  height?: unknown;
  steps?: unknown;
  smooth?: unknown;
  upscale?: unknown;
  imageBase64?: unknown;
}): StudioRequest {
  const kind = input.kind === "video" ? "video" : input.kind === "image" ? "image" : null;
  if (!kind) throw new StudioError("Pick Image or Video.");
  const model = studioModel(typeof input.modelId === "string" ? input.modelId : "");
  if (!model || model.kind !== kind) throw new StudioError("Pick a studio model.");
  const prompt = cleanText(input.prompt, STUDIO_PROMPT_MAX, "The prompt");
  if (!prompt) throw new StudioError("A prompt is required.");
  const negative = cleanText(input.negative, STUDIO_NEGATIVE_MAX, "The negative prompt");
  const imageBase64 = typeof input.imageBase64 === "string" ? input.imageBase64.trim() : "";
  if (imageBase64 && kind !== "video") throw new StudioError("A starting image is only for video.");
  if (imageBase64 && imageBase64.length > Math.ceil(STUDIO_IMAGE_MAX_BYTES * 1.4)) {
    throw new StudioError("The starting image is over 8 MB.");
  }
  const sizes = kind === "video" ? STUDIO_VIDEO_SIZES : STUDIO_IMAGE_SIZES;
  const width = Number(input.width);
  const height = Number(input.height);
  const size = sizes.find((item) => item.width === width && item.height === height);
  if (!size) throw new StudioError("Pick a size from the list.");
  let seconds = 0;
  if (kind === "video") {
    seconds = Number(input.seconds);
    if (!(STUDIO_VIDEO_LENGTHS as readonly number[]).includes(seconds)) throw new StudioError("Pick 3 s or 5 s.");
  }
  const steps = modelSteps(model.id);
  const smooth = kind === "video" ? flag(input.smooth, "Smooth motion") : false;
  const upscale = kind === "image" ? flag(input.upscale, "Upscale") : false;
  return {
    kind,
    modelId: model.id,
    prompt,
    negative,
    seconds,
    width: size.width,
    height: size.height,
    steps,
    smooth,
    upscale,
    imageBase64,
  };
}

export function studioResultName(kind: StudioKind, modelId: string): string {
  const slug = modelId.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "studio";
  return kind === "video" ? `${slug}.mp4` : `${slug}.png`;
}

export function studioPromptPreview(prompt: string): string {
  const text = prompt.replace(/\s+/g, " ").trim();
  if (text.length <= 80) return text;
  return `${text.slice(0, 79)}…`;
}

type JobSql = {
  id: string;
  shop_id: string;
  user_id: string;
  gateway_id: string;
  kind: string;
  model_id: string;
  prompt_sealed: string;
  negative_sealed: string;
  status: string;
  progress: number;
  position: number;
  eta_seconds: number | null;
  elapsed_seconds: number | null;
  width: number;
  height: number;
  duration_seconds: number;
  steps: number;
  smooth: boolean;
  upscale: boolean;
  file_id: string;
  file_name: string;
  error: string;
  created_at: string | Date;
};

function asStatus(value: string): StudioStatus {
  if ((STUDIO_STATUSES as readonly string[]).includes(value)) return value as StudioStatus;
  return "failed";
}

function asKind(value: string): StudioKind {
  return value === "video" ? "video" : "image";
}

function rowFrom(raw: JobSql): StudioJobRow {
  const created = raw.created_at instanceof Date ? raw.created_at.toISOString() : String(raw.created_at);
  return {
    id: String(raw.id),
    shopId: raw.shop_id,
    userId: raw.user_id,
    gatewayId: raw.gateway_id || "",
    kind: asKind(raw.kind),
    modelId: raw.model_id,
    promptSealed: raw.prompt_sealed,
    negativeSealed: raw.negative_sealed || "",
    status: asStatus(raw.status),
    progress: Number(raw.progress) || 0,
    position: Number(raw.position) || 0,
    etaSeconds: raw.eta_seconds == null ? null : Number(raw.eta_seconds),
    elapsedSeconds: raw.elapsed_seconds == null ? null : Number(raw.elapsed_seconds),
    width: Number(raw.width),
    height: Number(raw.height),
    durationSeconds: Number(raw.duration_seconds) || 0,
    steps: Number(raw.steps),
    smooth: Boolean(raw.smooth),
    upscale: Boolean(raw.upscale),
    fileId: raw.file_id || "",
    fileName: raw.file_name || "",
    error: raw.error || "",
    createdAt: created,
  };
}

const JOB_COLUMNS = `id, shop_id, user_id, gateway_id, kind, model_id, prompt_sealed, negative_sealed, status, progress, position, eta_seconds, elapsed_seconds, width, height, duration_seconds, steps, smooth, upscale, file_id, file_name, error, created_at`;

export async function insertStudioJob(
  q: Query,
  viewer: StudioViewer,
  id: string,
  request: StudioRequest,
  sealed: { prompt: string; negative: string },
): Promise<StudioJobRow> {
  const rows = await q<JobSql>(
    `insert into ai_studio_jobs (
       id, shop_id, user_id, kind, model_id, prompt_sealed, negative_sealed, status,
       width, height, duration_seconds, steps, smooth, upscale
     ) values (
       $1, $2, $3, $4, $5, $6, $7, 'queued',
       $8, $9, $10, $11, $12, $13
     ) returning ${JOB_COLUMNS}`,
    [
      id,
      viewer.shopId,
      viewer.userId,
      request.kind,
      request.modelId,
      sealed.prompt,
      sealed.negative,
      request.width,
      request.height,
      request.seconds,
      request.steps,
      request.smooth,
      request.upscale,
    ],
  );
  if (!rows[0]) throw new StudioError("The studio job was not saved.", 500);
  return rowFrom(rows[0]);
}

export async function listStudioJobs(q: Query, viewer: StudioViewer): Promise<StudioJobRow[]> {
  const manage = canManageStudio(viewer);
  const rows = await q<JobSql>(
    `select ${JOB_COLUMNS} from ai_studio_jobs
      where shop_id = $1 and (user_id = $2 or $3 = '1')
      order by created_at desc
      limit 40`,
    [viewer.shopId, viewer.userId, manage ? "1" : "0"],
  );
  return rows.map(rowFrom);
}

export async function readStudioJob(q: Query, viewer: StudioViewer, id: string): Promise<StudioJobRow | null> {
  const manage = canManageStudio(viewer);
  const rows = await q<JobSql>(
    `select ${JOB_COLUMNS} from ai_studio_jobs
      where id = $1 and shop_id = $2 and (user_id = $3 or $4 = '1')`,
    [id, viewer.shopId, viewer.userId, manage ? "1" : "0"],
  );
  return rows[0] ? rowFrom(rows[0]) : null;
}

export function toStudioView(viewer: StudioViewer, job: StudioJobRow, promptPreview: string): StudioJobView {
  const own = job.userId === viewer.userId;
  return {
    id: job.id,
    own,
    canCancel: canCancelStudioJob(viewer, job),
    kind: job.kind,
    modelId: job.modelId,
    modelLabel: studioModelLabel(job.modelId),
    status: job.status,
    statusLabel: studioStatusLabel(job.status),
    progress: job.progress,
    position: job.position,
    placeLabel: studioPlaceLabel(job.status, job.position),
    etaSeconds: job.etaSeconds,
    elapsedSeconds: job.elapsedSeconds,
    etaLabel: studioEtaLabel(job.status, job.etaSeconds),
    promptPreview: own ? promptPreview : "",
    fileId: own ? job.fileId : "",
    fileName: own ? job.fileName : "",
    error: job.error,
    createdAt: job.createdAt,
  };
}

export type GatewayStudio = {
  status: StudioStatus;
  progress: number;
  position: number;
  etaSeconds: number | null;
  elapsedSeconds: number | null;
  error: string;
  sha256: string;
  size: number;
};

/** What to store after a gateway status read. fetch means the result still has to be scanned and saved. */
export function nextStudioState(
  job: Pick<StudioJobRow, "status" | "fileId">,
  remote: GatewayStudio,
): { status: StudioStatus; progress: number; position: number; etaSeconds: number | null; elapsedSeconds: number | null; error: string; fetch: boolean } {
  const idle = { progress: 0, position: 0, etaSeconds: null as number | null, elapsedSeconds: null as number | null, fetch: false };
  if (job.status === "canceled") {
    return { status: "canceled", error: "", ...idle };
  }
  if (job.fileId && (job.status === "done" || job.status === "saving")) {
    return { status: "done", error: "", ...idle };
  }
  if (remote.status === "failed") {
    return { status: "failed", error: remote.error || "Failed", ...idle };
  }
  if (remote.status === "canceled") {
    return { status: "canceled", error: "", ...idle };
  }
  if (remote.status === "done") {
    return { status: "saving", error: "", ...idle, fetch: !job.fileId };
  }
  const status = remote.status === "rendering" || remote.status === "waiting" ? remote.status : "queued";
  return {
    status,
    progress: remote.progress,
    position: remote.position,
    etaSeconds: remote.etaSeconds,
    elapsedSeconds: remote.elapsedSeconds,
    error: "",
    fetch: false,
  };
}

export async function updateStudioJob(
  q: Query,
  viewer: StudioViewer,
  id: string,
  patch: {
    gatewayId?: string;
    status?: StudioStatus;
    progress?: number;
    position?: number;
    etaSeconds?: number | null;
    elapsedSeconds?: number | null;
    fileId?: string;
    fileName?: string;
    error?: string;
  },
): Promise<StudioJobRow | null> {
  const current = await readStudioJob(q, viewer, id);
  if (!current) return null;
  const rows = await q<JobSql>(
    `update ai_studio_jobs set
       gateway_id = $4,
       status = $5,
       progress = $6,
       position = $7,
       eta_seconds = $8,
       elapsed_seconds = $9,
       file_id = $10,
       file_name = $11,
       error = $12,
       updated_at = now()
     where id = $1 and shop_id = $2 and (user_id = $3 or $13 = '1')
     returning ${JOB_COLUMNS}`,
    [
      id,
      viewer.shopId,
      viewer.userId,
      patch.gatewayId ?? current.gatewayId,
      patch.status ?? current.status,
      patch.progress ?? current.progress,
      patch.position ?? current.position,
      patch.etaSeconds === undefined ? current.etaSeconds : patch.etaSeconds,
      patch.elapsedSeconds === undefined ? current.elapsedSeconds : patch.elapsedSeconds,
      patch.fileId ?? current.fileId,
      patch.fileName ?? current.fileName,
      patch.error ?? current.error,
      canManageStudio(viewer) ? "1" : "0",
    ],
  );
  return rows[0] ? rowFrom(rows[0]) : null;
}

export async function markStudioCanceled(q: Query, viewer: StudioViewer, id: string): Promise<StudioJobRow> {
  const job = await readStudioJob(q, viewer, id);
  if (!job) throw new StudioError("That studio job was not found.", 404);
  if (!canCancelStudioJob(viewer, job)) throw new StudioError("You can cancel your own studio job.", 403);
  const saved = await updateStudioJob(q, viewer, id, { status: "canceled", position: 0, etaSeconds: null, error: "" });
  if (!saved) throw new StudioError("That studio job was not found.", 404);
  return saved;
}
