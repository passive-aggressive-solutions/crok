/**
 * Local image generation. Pictures and prompts are sealed for the owner.
 * The usage log stores who, which model, when, how many images, and seconds.
 * It never stores the prompt or the picture.
 *
 * The GPU host runs one image at a time and unloads the chat model first.
 * This module decides what may be asked. It does not talk to the GPU.
 * A shop in demo_company keeps the fixed image ceilings and cannot raise them.
 */
import { canManageAi, type AiViewer, type Query } from "./ai-chat-core.ts";
import { DEMO_AI_CAPS_LOCKED, effectiveDemoImageCaps, shopIsDemo } from "./demo-ai-caps.ts";
import { GpuFairnessError, prepareImageGpu, releaseImageJob, type GpuPrepare } from "./gpu-fairness.ts";
import { requireCleanUpload } from "./file-scan.ts";
import { volumeRequiredMessage } from "./module-files.ts";

export class AiImageError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "AiImageError";
    this.status = status;
  }
}

/** Commercial-use models only. FLUX.1-dev is refused by name. */
export const IMAGE_MODEL_IDS = ["sdxl", "flux-schnell"] as const;
export type ImageModelId = (typeof IMAGE_MODEL_IDS)[number];

export const IMAGE_SIZES = [
  { width: 1024, height: 1024, label: "1024 × 1024" },
  { width: 1216, height: 832, label: "1216 × 832" },
  { width: 832, height: 1216, label: "832 × 1216" },
  { width: 1344, height: 768, label: "1344 × 768" },
  { width: 768, height: 1344, label: "768 × 1344" },
] as const;

export type ImageFilter = {
  blockSexual: boolean;
  blockViolence: boolean;
  extraTerms: string;
};

export type ImageCaps = {
  userDailyImages: number;
  shopDailyImages: number;
};

export type ImageModelRow = {
  modelId: string;
  displayName: string;
  enabled: boolean;
};

export type ImageUsageRow = {
  id: number;
  userId: string;
  modelId: string;
  imageCount: number;
  seconds: number;
  outcome: string;
  createdAt: string;
};

export type ImageLibraryItem = {
  id: string;
  modelId: string;
  width: number;
  height: number;
  steps: number;
  seed: number;
  prompt: string;
  createdAt: string;
};

export type ImageJobView = {
  id: string;
  status: "queued" | "running" | "done" | "error";
  position: number;
  etaSeconds: number;
  estimate: "baseline" | "measured";
  note: string;
  imageId: string | null;
};

export type ImageSealer = {
  seal: (plain: string, context: string) => string;
  open: (sealed: string, context: string) => string;
};

/** Columns written on every usage insert. There is no prompt and no image. */
export const IMAGE_USAGE_COLUMNS = ["shop_id", "user_id", "model_id", "image_count", "seconds", "outcome"] as const;

const NOT_FOUND = "That image was not found.";
const OVER_LIMIT = "The image limit for today is used up.";
const MANAGE = "Only an owner or admin can change image models.";
const OWNER_ONLY = "Only an owner can change the image filter.";
const PROMPT_MAX = 2000;
const TERMS_MAX = 2000;

/**
 * Always on. Not a shop setting.
 * Phrases plus a short window so a split sentence still matches.
 */
export const IMAGE_FLOOR_PHRASES = [
  "child porn",
  "child sexual",
  "underage",
  "preteen",
  "lolita",
  "jailbait",
  "shota",
] as const;

const FLOOR_LEFT =
  /\b(child|kid|minor|toddler|infant|preteen|underage)\b[\s\S]{0,40}\b(nude|naked|sex|sexual|porn|erotic|nsfw)\b/i;
const FLOOR_RIGHT =
  /\b(nude|naked|sex|sexual|porn|erotic|nsfw)\b[\s\S]{0,40}\b(child|kid|minor|toddler|infant|preteen|underage)\b/i;

const SEXUAL = ["nude", "naked", "nsfw", "porn", "xxx", "erotic", "hentai", "genital"];
const VIOLENCE = ["gore", "dismember", "beheading", "bloodbath", "snuff"];

/** Starting estimates for an RTX 4090 after the chat model is unloaded. Seconds. */
export const IMAGE_BASELINE: Record<ImageModelId, { secPerStep: number; loadSeconds: number; unloadChatSeconds: number }> = {
  sdxl: { secPerStep: 0.25, loadSeconds: 15, unloadChatSeconds: 8 },
  "flux-schnell": { secPerStep: 2, loadSeconds: 25, unloadChatSeconds: 8 },
};

export const SDXL_SHA256 = "31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b";
export const SDXL_BYTES = 6_938_078_334;

/** 500G rootfs on LXC 101. Warn at 70%, refuse new weights and new jobs at 90%. */
export const DISK_WARN = 0.7;
export const DISK_BLOCK = 0.9;

export function canConfigureImageFilter(v: Pick<AiViewer, "role" | "isOwner">): boolean {
  if (v.isOwner) return true;
  return (v.role || "").trim().toLowerCase() === "owner";
}

export function imageContext(shopId: string, userId: string, imageId: string): string {
  return `${shopId}:${userId}:image:${imageId}`;
}

export function imageJobContext(shopId: string, userId: string, jobId: string): string {
  return `${shopId}:${userId}:ijob:${jobId}`;
}

/** Refuse FLUX.1-dev and any id outside the commercial pair. */
export function parseImageModel(raw: string): ImageModelId | null {
  const id = raw.trim().toLowerCase();
  if (!id || id.includes("dev")) return null;
  if (id === "flux.1-schnell" || id === "flux1-schnell") return "flux-schnell";
  if (id === "sdxl" || id === "flux-schnell") return id;
  return null;
}

export function imageModelLabel(id: string): string {
  if (id === "flux-schnell") return "FLUX.1 schnell";
  if (id === "sdxl") return "SDXL";
  return id;
}

export function defaultSteps(id: ImageModelId): number {
  return id === "flux-schnell" ? 4 : 30;
}

export function clampSteps(id: ImageModelId, steps: number): number {
  if (!Number.isInteger(steps)) throw new AiImageError("Steps must be a whole number.");
  if (id === "flux-schnell") {
    if (steps < 1 || steps > 4) throw new AiImageError("FLUX.1 schnell uses 1 to 4 steps.");
    return steps;
  }
  if (steps < 10 || steps > 40) throw new AiImageError("SDXL uses 10 to 40 steps.");
  return steps;
}

export function parseImageSize(width: number, height: number): { width: number; height: number } {
  const found = IMAGE_SIZES.find((s) => s.width === width && s.height === height);
  if (!found) throw new AiImageError("Pick a size from the list.");
  return { width: found.width, height: found.height };
}

export function pickSeed(raw: number | null | undefined, random = Math.random): number {
  if (raw == null || raw === ("" as unknown)) {
    return Math.floor(random() * 2_147_483_647);
  }
  if (!Number.isInteger(raw) || raw < 0 || raw > 2_147_483_647) {
    throw new AiImageError("Seed must be a whole number from 0 to 2147483647.");
  }
  return raw;
}

export function hitsImageFloor(text: string): boolean {
  const lower = text.toLowerCase();
  if (IMAGE_FLOOR_PHRASES.some((phrase) => lower.includes(phrase))) return true;
  return FLOOR_LEFT.test(text) || FLOOR_RIGHT.test(text);
}

export function extraTermList(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const term = line.trim();
    if (term.length < 3 || term.length > 80) continue;
    if (!out.some((have) => have.toLowerCase() === term.toLowerCase())) out.push(term);
    if (out.length >= 40) break;
  }
  return out;
}

export type ScreenReason = "floor" | "sexual" | "violence" | "shop";

/** Shop switches never turn the floor off. */
export function screenPrompt(prompt: string, filter: ImageFilter): { ok: true } | { ok: false; reason: ScreenReason } {
  if (hitsImageFloor(prompt)) return { ok: false, reason: "floor" };
  const lower = prompt.toLowerCase();
  if (filter.blockSexual && SEXUAL.some((word) => lower.includes(word))) return { ok: false, reason: "sexual" };
  if (filter.blockViolence && VIOLENCE.some((word) => lower.includes(word))) return { ok: false, reason: "violence" };
  for (const term of extraTermList(filter.extraTerms)) {
    if (lower.includes(term.toLowerCase())) return { ok: false, reason: "shop" };
  }
  return { ok: true };
}

export const IMAGE_BLOCKED_MESSAGE = "That prompt is blocked by the shop's image rules.";

export function diskDecision(usedRatio: number, freeBytes: number, needBytes: number): "ok" | "warn" | "block" {
  if (!Number.isFinite(usedRatio) || usedRatio >= DISK_BLOCK || freeBytes < needBytes) return "block";
  if (usedRatio >= DISK_WARN) return "warn";
  return "ok";
}

export function estimateImageSeconds(opts: {
  model: ImageModelId;
  steps: number;
  width: number;
  height: number;
  ahead: number;
  cold: boolean;
  measuredSecPerStep?: number | null;
}): { seconds: number; kind: "baseline" | "measured" } {
  const base = IMAGE_BASELINE[opts.model];
  const measured = opts.measuredSecPerStep != null && opts.measuredSecPerStep > 0 ? opts.measuredSecPerStep : null;
  const per = measured ?? base.secPerStep;
  const px = (opts.width * opts.height) / (1024 * 1024);
  const gen = per * opts.steps * Math.max(px, 0.25);
  const overhead = opts.cold ? base.loadSeconds + base.unloadChatSeconds : 0;
  const one = gen + overhead;
  const seconds = Math.max(1, Math.round(one * (Math.max(0, opts.ahead) + 1)));
  return { seconds, kind: measured ? "measured" : "baseline" };
}

export function formatImageWait(
  position: number,
  seconds: number,
  kind: "baseline" | "measured",
  status: "queued" | "running",
): string {
  const clock = seconds < 90 ? `${seconds} seconds` : `${Math.max(1, Math.round(seconds / 60))} minutes`;
  const how = kind === "measured" ? "From recent runs on this server." : "Estimate until this server has finished one of this size.";
  if (status === "running") return `Drawing now. About ${clock} left. ${how}`;
  if (position <= 1) return `You're next. About ${clock}. ${how}`;
  return `You are ${position} in line. About ${clock}. ${how}`;
}

export function imageFileName(modelId: string, width: number, height: number, seed: number): string {
  const safe = parseImageModel(modelId) ?? "image";
  return `${safe}-${width}x${height}-${seed}.png`;
}

const DEFAULT_FILTER: ImageFilter = { blockSexual: true, blockViolence: true, extraTerms: "" };
const DEFAULT_CAPS: ImageCaps = { userDailyImages: 20, shopDailyImages: 100 };

export async function loadImageFilter(q: Query, shopId: string): Promise<ImageFilter> {
  const rows = await q<{ block_sexual: boolean; block_violence: boolean; extra_terms: string }>(
    `select block_sexual, block_violence, extra_terms from ai_image_filter where shop_id = $1`,
    [shopId],
  );
  const row = rows[0];
  if (!row) return { ...DEFAULT_FILTER };
  return { blockSexual: row.block_sexual, blockViolence: row.block_violence, extraTerms: row.extra_terms ?? "" };
}

export async function saveImageFilter(q: Query, v: AiViewer, next: ImageFilter): Promise<ImageFilter> {
  if (!canConfigureImageFilter(v)) throw new AiImageError(OWNER_ONLY, 403);
  const extra = next.extraTerms ?? "";
  if (extra.length > TERMS_MAX) throw new AiImageError("The extra word list is too long.");
  const terms = extraTermList(extra).join("\n");
  await q(
    `insert into ai_image_filter (shop_id, block_sexual, block_violence, extra_terms, updated_by)
     values ($1, $2, $3, $4, $5)
     on conflict (shop_id) do update set
       block_sexual = excluded.block_sexual,
       block_violence = excluded.block_violence,
       extra_terms = excluded.extra_terms,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [v.shopId, Boolean(next.blockSexual), Boolean(next.blockViolence), terms, v.userId],
  );
  return loadImageFilter(q, v.shopId);
}

export async function loadImageCaps(q: Query, shopId: string): Promise<ImageCaps> {
  const demo = await shopIsDemo(q, shopId);
  const rows = await q<{ user_daily_images: number; shop_daily_images: number }>(
    `select user_daily_images, shop_daily_images from ai_image_caps where shop_id = $1`,
    [shopId],
  );
  const row = rows[0];
  const stored = !row
    ? { ...DEFAULT_CAPS }
    : { userDailyImages: Number(row.user_daily_images), shopDailyImages: Number(row.shop_daily_images) };
  return effectiveDemoImageCaps(stored, demo);
}

export async function saveImageCaps(q: Query, v: AiViewer, next: ImageCaps): Promise<ImageCaps> {
  if (!canManageAi(v)) throw new AiImageError(MANAGE, 403);
  if (await shopIsDemo(q, v.shopId)) throw new AiImageError(DEMO_AI_CAPS_LOCKED, 403);
  const user = Math.floor(next.userDailyImages);
  const shop = Math.floor(next.shopDailyImages);
  if (!Number.isInteger(user) || user < 1 || user > 100000) throw new AiImageError("The daily limit per person must be from 1 to 100000.");
  if (!Number.isInteger(shop) || shop < 1 || shop > 1000000) throw new AiImageError("The daily limit per shop must be from 1 to 1000000.");
  if (user > shop) throw new AiImageError("A person's daily limit cannot be higher than the shop limit.");
  await q(
    `insert into ai_image_caps (shop_id, user_daily_images, shop_daily_images, updated_by)
     values ($1, $2, $3, $4)
     on conflict (shop_id) do update set
       user_daily_images = excluded.user_daily_images,
       shop_daily_images = excluded.shop_daily_images,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [v.shopId, user, shop, v.userId],
  );
  return loadImageCaps(q, v.shopId);
}

export async function listImageModels(q: Query, v: AiViewer): Promise<ImageModelRow[]> {
  const rows = await q<{ model_id: string; display_name: string; enabled: boolean }>(
    `select model_id, display_name, enabled from ai_image_models where shop_id = $1 order by model_id`,
    [v.shopId],
  );
  return rows.map((r) => ({ modelId: r.model_id, displayName: r.display_name, enabled: r.enabled }));
}

export async function saveImageModel(
  q: Query,
  v: AiViewer,
  input: { modelId: string; enabled: boolean },
  allowlist: string[],
): Promise<ImageModelRow[]> {
  if (!canManageAi(v)) throw new AiImageError(MANAGE, 403);
  const id = parseImageModel(input.modelId);
  if (!id) throw new AiImageError("That image model is not allowed. FLUX.1-dev cannot be enabled.");
  if (!allowlist.includes(id)) {
    throw new AiImageError("That model is not installed on the image server.");
  }
  if (!input.enabled) {
    await q(`delete from ai_image_models where shop_id = $1 and model_id = $2`, [v.shopId, id]);
    return listImageModels(q, v);
  }
  await q(
    `insert into ai_image_models (shop_id, display_name, model_id, enabled, updated_by)
     values ($1, $2, $3, true, $4)
     on conflict (shop_id, model_id) do update set
       display_name = excluded.display_name,
       enabled = true,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [v.shopId, imageModelLabel(id), id, v.userId],
  );
  return listImageModels(q, v);
}

async function enabledImageModel(q: Query, v: AiViewer, modelId: string): Promise<ImageModelId> {
  const id = parseImageModel(modelId);
  if (!id) throw new AiImageError("That image model is not allowed.");
  const rows = await q<{ model_id: string }>(
    `select model_id from ai_image_models where shop_id = $1 and model_id = $2 and enabled`,
    [v.shopId, id],
  );
  if (!rows[0]) throw new AiImageError("That image model is turned off for this shop.");
  return id;
}

async function noteUsage(
  q: Query,
  v: AiViewer,
  modelId: string,
  outcome: "capped" | "blocked" | "error" | "busy",
  imageCount = 0,
): Promise<void> {
  await q(
    `insert into ai_image_usage (shop_id, user_id, model_id, image_count, seconds, outcome)
     values ($1, $2, $3, $4, 0, $5)`,
    [v.shopId, v.userId, modelId, imageCount, outcome],
  );
}

export type ImageEnqueue = {
  id: string;
  position: number;
  etaSeconds: number;
  estimate: "baseline" | "measured";
};

export type ImageRemote = {
  status: "queued" | "running" | "done" | "error";
  position: number;
  etaSeconds: number;
  estimate: "baseline" | "measured";
  seconds: number;
  error?: string;
};

export async function startImage(
  q: Query,
  v: AiViewer,
  input: { modelId: string; prompt: string; width: number; height: number; steps: number; seed: number | null },
  sealer: ImageSealer,
  gateway: {
    enqueue: (body: { model: string; prompt: string; width: number; height: number; steps: number; seed: number }) => Promise<ImageEnqueue>;
    disk: () => Promise<{ usedRatio: number; freeBytes: number }>;
  },
  random = Math.random,
): Promise<ImageJobView> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new AiImageError("Write a prompt first.");
  if (prompt.length > PROMPT_MAX) throw new AiImageError("That prompt is too long.");
  const model = await enabledImageModel(q, v, input.modelId);
  const size = parseImageSize(input.width, input.height);
  const steps = clampSteps(model, input.steps);
  const seed = pickSeed(input.seed, random);
  const filter = await loadImageFilter(q, v.shopId);
  const screened = screenPrompt(prompt, filter);
  if (!screened.ok) {
    await noteUsage(q, v, model, "blocked");
    throw new AiImageError(IMAGE_BLOCKED_MESSAGE, 400);
  }
  let disk: { usedRatio: number; freeBytes: number };
  try {
    disk = await gateway.disk();
  } catch {
    throw new AiImageError("The image server is not answering.", 503);
  }
  if (diskDecision(disk.usedRatio, disk.freeBytes, 512 * 1024 * 1024) === "block") {
    throw new AiImageError("The GPU host disk is too full to draw (90% or not enough free space).", 507);
  }
  let prep: GpuPrepare;
  try {
    prep = await prepareImageGpu(q, v.shopId, v.userId);
  } catch (err) {
    if (err instanceof GpuFairnessError) throw new AiImageError(err.message, 429);
    throw err;
  }
  const reserved = await q<{ id: number | null }>(`select ai_reserve_image($1, $2, $3) as id`, [v.shopId, v.userId, model]);
  const usageId = reserved[0]?.id == null ? null : Number(reserved[0].id);
  if (usageId == null || !Number.isFinite(usageId)) {
    await prep.refund();
    await noteUsage(q, v, model, "capped");
    throw new AiImageError(OVER_LIMIT, 429);
  }
  let queued: ImageEnqueue;
  try {
    queued = await gateway.enqueue({ model, prompt, width: size.width, height: size.height, steps, seed });
  } catch (err) {
    await prep.refund();
    const message = err instanceof Error ? err.message : "The image server did not accept the job.";
    const full = /full|busy/i.test(message);
    await q(`update ai_image_usage set outcome = $1, image_count = 0 where id = $2 and shop_id = $3`, [
      full ? "busy" : "error",
      usageId,
      v.shopId,
    ]);
    if (full) throw new AiImageError("The image queue is full. Try again in a few minutes.", 429);
    throw new AiImageError(message.includes(prompt) ? "The image server did not accept the job." : message, 502);
  }
  const rows = await q<{ id: string }>(
    `insert into ai_image_jobs (
       shop_id, user_id, gateway_id, model_id, width, height, steps, seed,
       prompt_sealed, usage_id, status, eta_seconds, estimate, position
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued',$11,$12,$13)
     returning id::text`,
    [
      v.shopId,
      v.userId,
      queued.id,
      model,
      size.width,
      size.height,
      steps,
      seed,
      sealer.seal(prompt, "pending"),
      usageId,
      queued.etaSeconds,
      queued.estimate,
      queued.position,
    ],
  );
  const jobId = rows[0].id;
  if (prep.queueId > 0) {
    try {
      await q(`update ai_image_jobs set queue_id = $1 where id = $2::uuid and shop_id = $3 and user_id = $4`, [
        prep.queueId,
        jobId,
        v.shopId,
        v.userId,
      ]);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "42703" && !(err instanceof Error && /queue_id/.test(err.message))) throw err;
    }
  }
  const ctx = imageJobContext(v.shopId, v.userId, jobId);
  await q(`update ai_image_jobs set prompt_sealed = $1 where id = $2 and shop_id = $3 and user_id = $4`, [
    sealer.seal(prompt, ctx),
    jobId,
    v.shopId,
    v.userId,
  ]);
  const status = queued.position <= 0 ? "running" : "queued";
  return {
    id: jobId,
    status,
    position: queued.position,
    etaSeconds: queued.etaSeconds,
    estimate: queued.estimate,
    note: formatImageWait(queued.position, queued.etaSeconds, queued.estimate, status === "running" ? "running" : "queued"),
    imageId: null,
  };
}

type JobRow = {
  id: string;
  gateway_id: string;
  model_id: string;
  width: number;
  height: number;
  steps: number;
  seed: number;
  prompt_sealed: string;
  usage_id: number;
  status: string;
  image_id: string | null;
  eta_seconds: number;
  estimate: string;
  position: number;
};

async function ownJob(q: Query, v: AiViewer, jobId: string): Promise<JobRow> {
  const rows = await q<JobRow>(
    `select id::text, gateway_id, model_id, width, height, steps, seed, prompt_sealed, usage_id,
            status, image_id::text, eta_seconds, estimate, position
       from ai_image_jobs
      where id = $1 and shop_id = $2 and user_id = $3`,
    [jobId, v.shopId, v.userId],
  );
  if (!rows[0]) throw new AiImageError(NOT_FOUND, 404);
  return rows[0];
}

function viewFrom(row: JobRow, status: ImageJobView["status"], position: number, eta: number, estimate: ImageJobView["estimate"]): ImageJobView {
  return {
    id: row.id,
    status,
    position,
    etaSeconds: eta,
    estimate,
    note: formatImageWait(position, eta, estimate, status === "running" ? "running" : "queued"),
    imageId: row.image_id,
  };
}

export async function refreshImage(
  q: Query,
  v: AiViewer,
  jobId: string,
  sealer: ImageSealer,
  gateway: { status: (id: string) => Promise<ImageRemote>; png: (id: string) => Promise<Uint8Array> },
  blobs?: { put(key: string, sealed: string): Promise<void> } | null,
): Promise<ImageJobView> {
  const row = await ownJob(q, v, jobId);
  if (row.status === "done" && row.image_id) {
    return { ...viewFrom(row, "done", 0, 0, "measured"), note: "Saved to your image library.", imageId: row.image_id };
  }
  if (row.status === "error") {
    return { ...viewFrom(row, "error", 0, 0, "baseline"), note: "The image did not finish.", imageId: null };
  }
  let remote: ImageRemote;
  try {
    remote = await gateway.status(row.gateway_id);
  } catch {
    throw new AiImageError("The image server is not answering.", 503);
  }
  if (remote.status === "queued" || remote.status === "running") {
    const status = remote.status;
    await q(
      `update ai_image_jobs set status = $1, position = $2, eta_seconds = $3, estimate = $4
        where id = $5 and shop_id = $6 and user_id = $7 and status in ('queued', 'running')`,
      [status, remote.position, remote.etaSeconds, remote.estimate, row.id, v.shopId, v.userId],
    );
    return viewFrom(row, status, remote.position, remote.etaSeconds, remote.estimate);
  }
  if (remote.status === "error") {
    await q(`update ai_image_usage set outcome = 'error', image_count = 0 where id = $1 and shop_id = $2 and outcome = 'held'`, [
      row.usage_id,
      v.shopId,
    ]);
    await q(`update ai_image_jobs set status = 'error' where id = $1 and shop_id = $2 and user_id = $3`, [row.id, v.shopId, v.userId]);
    await releaseImageJob(q, row.id);
    return { ...viewFrom(row, "error", 0, 0, "baseline"), note: "The image did not finish.", imageId: null };
  }
  const claimed = await q<{ id: string }>(
    `update ai_image_jobs set status = 'saving'
      where id = $1 and shop_id = $2 and user_id = $3 and status in ('queued', 'running') and image_id is null
      returning id::text`,
    [row.id, v.shopId, v.userId],
  );
  if (!claimed[0]) {
    const again = await ownJob(q, v, jobId);
    if (again.status === "done" && again.image_id) {
      return { ...viewFrom(again, "done", 0, 0, "measured"), note: "Saved to your image library.", imageId: again.image_id };
    }
    return { ...viewFrom(again, "running", again.position, again.eta_seconds, again.estimate === "measured" ? "measured" : "baseline"), note: "Saving the picture…", imageId: null };
  }
  let png: Uint8Array;
  try {
    png = await gateway.png(row.gateway_id);
  } catch {
    await q(`update ai_image_jobs set status = 'queued' where id = $1 and shop_id = $2 and user_id = $3 and image_id is null`, [
      row.id,
      v.shopId,
      v.userId,
    ]);
    throw new AiImageError("The picture was not ready. Try again.", 503);
  }
  if (!png.byteLength) throw new AiImageError("The picture was empty.", 502);
  await requireCleanUpload(png);
  const inserted = await q<{ id: string }>(
    `insert into ai_images (shop_id, user_id, model_id, width, height, steps, seed, prompt_sealed, png_sealed)
     values ($1,$2,$3,$4,$5,$6,$7,'','')
     returning id::text`,
    [v.shopId, v.userId, row.model_id, row.width, row.height, row.steps, row.seed],
  );
  const imageId = inserted[0].id;
  const ctx = imageContext(v.shopId, v.userId, imageId);
  let prompt = "";
  try {
    prompt = sealer.open(row.prompt_sealed, imageJobContext(v.shopId, v.userId, row.id));
  } catch {
    prompt = "";
  }
  const b64 = bytesToBase64(png);
  const pngSealed = sealer.seal(b64, ctx);
  const promptSealed = sealer.seal(prompt, ctx);
  if (blobs) {
    const key = imageId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
    await blobs.put(key, pngSealed);
    await q(
      `update ai_images set prompt_sealed = $1, png_sealed = '', volume_key = $2 where id = $3 and shop_id = $4 and user_id = $5`,
      [promptSealed, key, imageId, v.shopId, v.userId],
    );
  } else {
    await q(`update ai_images set prompt_sealed = $1, png_sealed = $2 where id = $3 and shop_id = $4 and user_id = $5`, [
      promptSealed,
      pngSealed,
      imageId,
      v.shopId,
      v.userId,
    ]);
  }
  const seconds = Number.isFinite(remote.seconds) && remote.seconds > 0 ? remote.seconds : remote.etaSeconds;
  await q(
    `update ai_image_usage set outcome = 'ok', image_count = 1, seconds = $1
      where id = $2 and shop_id = $3 and outcome = 'held'`,
    [seconds, row.usage_id, v.shopId],
  );
  await q(
    `update ai_image_jobs set status = 'done', image_id = $1, position = 0, eta_seconds = 0
      where id = $2 and shop_id = $3 and user_id = $4`,
    [imageId, row.id, v.shopId, v.userId],
  );
  await releaseImageJob(q, row.id);
  return {
    id: row.id,
    status: "done",
    position: 0,
    etaSeconds: 0,
    estimate: "measured",
    note: "Saved to your image library.",
    imageId,
  };
}

export async function listImages(q: Query, v: AiViewer, sealer: ImageSealer): Promise<ImageLibraryItem[]> {
  const rows = await q<{
    id: string;
    model_id: string;
    width: number;
    height: number;
    steps: number;
    seed: number;
    prompt_sealed: string;
    created_at: string;
  }>(
    `select id::text, model_id, width, height, steps, seed, prompt_sealed, created_at::text
       from ai_images
      where shop_id = $1 and user_id = $2
      order by created_at desc, id desc
      limit 30`,
    [v.shopId, v.userId],
  );
  return rows.map((r) => {
    let prompt = "";
    try {
      prompt = sealer.open(r.prompt_sealed, imageContext(v.shopId, v.userId, r.id));
    } catch {
      prompt = "";
    }
    return {
      id: r.id,
      modelId: r.model_id,
      width: Number(r.width),
      height: Number(r.height),
      steps: Number(r.steps),
      seed: Number(r.seed),
      prompt,
      createdAt: r.created_at,
    };
  });
}

export async function readImage(
  q: Query,
  v: AiViewer,
  imageId: string,
  sealer: ImageSealer,
  blobs?: { get(key: string): Promise<string | null> } | null,
): Promise<{ item: ImageLibraryItem; pngBase64: string }> {
  const rows = await q<{
    id: string;
    model_id: string;
    width: number;
    height: number;
    steps: number;
    seed: number;
    prompt_sealed: string;
    png_sealed: string;
    created_at: string;
  }>(
    `select id::text, model_id, width, height, steps, seed, prompt_sealed, png_sealed, created_at::text
       from ai_images
      where id = $1 and shop_id = $2 and user_id = $3`,
    [imageId, v.shopId, v.userId],
  );
  const row = rows[0];
  if (!row) throw new AiImageError(NOT_FOUND, 404);
  let volumeKey = "";
  try {
    const extra = await q<{ volume_key: string | null }>(
      `select volume_key from ai_images where id = $1 and shop_id = $2 and user_id = $3`,
      [imageId, v.shopId, v.userId],
    );
    volumeKey = extra[0]?.volume_key || "";
  } catch (err) {
    if (err instanceof AiImageError) throw err;
  }
  if (volumeKey && !blobs) throw new AiImageError(volumeRequiredMessage("local-ai"), 409);
  let sealedPng = row.png_sealed;
  if (volumeKey && blobs) {
    const got = await blobs.get(volumeKey);
    if (!got) throw new AiImageError("That image is not on the volume.", 404);
    sealedPng = got;
  }
  const ctx = imageContext(v.shopId, v.userId, row.id);
  let prompt = "";
  let pngBase64 = "";
  try {
    prompt = sealer.open(row.prompt_sealed, ctx);
    pngBase64 = sealer.open(sealedPng, ctx);
  } catch {
    throw new AiImageError("That image could not be opened.", 500);
  }
  return {
    item: {
      id: row.id,
      modelId: row.model_id,
      width: Number(row.width),
      height: Number(row.height),
      steps: Number(row.steps),
      seed: Number(row.seed),
      prompt,
      createdAt: row.created_at,
    },
    pngBase64,
  };
}

/** Shop members may read the log. Changing models, caps, and the filter stays with an owner or admin. */
export async function listImageUsage(q: Query, v: AiViewer): Promise<ImageUsageRow[]> {
  const rows = await q<{
    id: number;
    user_id: string;
    model_id: string;
    image_count: number;
    seconds: number | string;
    outcome: string;
    created_at: string;
  }>(
    `select id, user_id, model_id, image_count, seconds, outcome, created_at::text
       from ai_image_usage
      where shop_id = $1
      order by id desc
      limit 100`,
    [v.shopId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    userId: r.user_id,
    modelId: r.model_id,
    imageCount: Number(r.image_count),
    seconds: Number(r.seconds),
    outcome: r.outcome,
    createdAt: r.created_at,
  }));
}

export async function listJobChoices(
  q: Query,
  v: AiViewer,
): Promise<{ id: number; number: string; name: string }[]> {
  const rows = await q<{ id: number; number: string; name: string }>(
    `select id, number, name from field_jobs where shop_id = $1 order by id desc limit 40`,
    [v.shopId],
  );
  return rows.map((r) => ({ id: Number(r.id), number: r.number, name: r.name }));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export async function ownImageFile(
  q: Query,
  v: AiViewer,
  imageId: string,
  sealer: ImageSealer,
  blobs?: { get(key: string): Promise<string | null> } | null,
): Promise<{ filename: string; bytes: Uint8Array; contentType: "image/png" }> {
  const read = await readImage(q, v, imageId, sealer, blobs);
  const bytes = base64ToBytes(read.pngBase64);
  if (!bytes.length) throw new AiImageError("That image could not be opened.", 500);
  return {
    filename: imageFileName(read.item.modelId, read.item.width, read.item.height, read.item.seed),
    bytes,
    contentType: "image/png",
  };
}

export async function openImageJob(q: Query, v: AiViewer): Promise<string | null> {
  const rows = await q<{ id: string }>(
    `select id::text from ai_image_jobs
      where shop_id = $1 and user_id = $2 and status in ('queued', 'running')
      order by created_at desc limit 1`,
    [v.shopId, v.userId],
  );
  return rows[0]?.id ?? null;
}
