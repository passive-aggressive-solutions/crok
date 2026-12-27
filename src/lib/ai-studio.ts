import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { hitsImageFloor } from "@/lib/ai-image-core";
import { openAiBody, sealAiBody } from "@/lib/ai-seal";
import { aiShopQuery } from "@/lib/ai-scope";
import {
  STUDIO_IMAGE_MAX_BYTES,
  STUDIO_OPEN_LIMIT,
  STUDIO_OPEN_LIMIT_MESSAGE,
  StudioError,
  canManageStudio,
  insertStudioJob,
  listStudioJobs,
  markStudioCanceled,
  nextStudioState,
  parseStudioRequest,
  readStudioJob,
  screenStudioText,
  storeStudioResult,
  studioContext,
  studioOpenCount,
  studioPromptPreview,
  studioResultName,
  toStudioView,
  updateStudioJob,
  type StudioJobRow,
  type StudioJobView,
  type StudioDeposit,
  type StudioRequest,
  type StudioViewer,
} from "@/lib/ai-studio-core";
import type { Query } from "@/lib/ai-chat-core";
import { completeUpload, createFolder, fileLink as cubbyFileLink, putChunk, sha256Hex, startUpload } from "@/lib/cubby";
import { requireCleanUpload } from "@/lib/file-scan";
import { LAB_GPU_NOTICE, readLabGpuEnabled } from "@/lib/lab-gpu-core";
import { gatewayToken, ollamaBaseUrl, type OllamaFetch } from "@/lib/ollama";

/**
 * Studio server functions. The shop and the user come from the session.
 * The prompt is sealed. The picture or video is scanned, then stored in
 * My Files under AI Studio. Cloud models are not called.
 */

const CHUNK = 8 * 1024 * 1024;
const saving = new Set<string>();

type FetchLike = OllamaFetch;

function friendly(err: unknown): never {
  if (err instanceof StudioError) throw new Error(err.message);
  throw err;
}

async function viewerFor(userId: string): Promise<{ viewer: StudioViewer; q: Query }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  return {
    viewer: { shopId, userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
    q: aiShopQuery(shopId, userId),
  };
}

function decodeImage(raw: string): Uint8Array {
  const trimmed = raw.trim();
  const comma = trimmed.indexOf(",");
  const text = trimmed.startsWith("data:") ? (comma >= 0 ? trimmed.slice(comma + 1) : "") : trimmed;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(Buffer.from(text, "base64"));
  } catch {
    throw new StudioError("The starting image is not valid.");
  }
  if (!bytes.byteLength) throw new StudioError("The starting image is not valid.");
  if (bytes.byteLength > STUDIO_IMAGE_MAX_BYTES) throw new StudioError("The starting image is over 8 MB.");
  const png = bytes[0] === 0x89 && bytes[1] === 0x50;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const webp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  if (!png && !jpeg && !webp) throw new StudioError("The starting image must be a PNG, JPEG, or WebP.");
  return bytes;
}

/** Scan a starting image before it is sent to the GPU. */
export async function acceptStudioImage(bytes: Uint8Array, filename = "studio-image"): Promise<void> {
  await requireCleanUpload(bytes, filename);
}

async function uploadCubbyBytes(bytes: Uint8Array, filename: string, folder: string): Promise<{ id: string; name: string }> {
  await createFolder(folder);
  const upload = await startUpload(filename, folder, bytes.byteLength);
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK) {
    const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + CHUNK));
    const copy = slice.slice();
    const sha = await sha256Hex(copy.buffer);
    await putChunk(upload.id, offset, new Blob([copy]), sha);
  }
  const file = await completeUpload(upload.id);
  const name = file.ext ? `${file.name}.${file.ext}` : file.name;
  return { id: file.id, name };
}

async function studioFetch(
  path: string,
  init: RequestInit,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  const base = ollamaBaseUrl(env);
  const token = gatewayToken(env);
  if (!base || !token) throw new StudioError("Studio is not set up on this server yet.", 503);
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (init.body) headers.set("content-type", "application/json");
  try {
    return await fetchImpl(`${base}${path}`, { ...init, headers });
  } catch (err) {
    throw new StudioError(`The GPU gateway is not answering. ${err instanceof Error ? err.message : err}`, 503);
  }
}

type RemoteJob = {
  id?: unknown;
  status?: unknown;
  progress?: unknown;
  position?: unknown;
  eta_seconds?: unknown;
  elapsed_seconds?: unknown;
  error?: unknown;
  sha256?: unknown;
  size?: unknown;
};

function remoteStatus(value: unknown): "queued" | "waiting" | "rendering" | "done" | "failed" | "canceled" {
  if (value === "waiting" || value === "rendering" || value === "done" || value === "failed" || value === "canceled" || value === "queued") return value;
  return "queued";
}

function remoteJob(data: RemoteJob) {
  const eta = data.eta_seconds == null ? null : Number(data.eta_seconds);
  const elapsed = data.elapsed_seconds == null ? null : Number(data.elapsed_seconds);
  return {
    id: String(data.id || ""),
    status: remoteStatus(data.status),
    progress: Math.max(0, Math.min(100, Math.round(Number(data.progress) || 0))),
    position: Math.max(0, Math.round(Number(data.position) || 0)),
    etaSeconds: eta != null && Number.isFinite(eta) ? eta : null,
    elapsedSeconds: elapsed != null && Number.isFinite(elapsed) ? elapsed : null,
    error: typeof data.error === "string" ? data.error : "",
    sha256: typeof data.sha256 === "string" ? data.sha256 : "",
    size: Number(data.size) || 0,
  };
}

async function gatewayError(res: Response): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof data.error === "string" && data.error ? data.error : `The GPU gateway answered ${res.status}`;
}

async function submitRemote(request: StudioRequest, env: Record<string, string | undefined>, fetchImpl: FetchLike): Promise<string> {
  const res = await studioFetch(
    "/studio/jobs",
    {
      method: "POST",
      body: JSON.stringify({
        kind: request.kind,
        model: request.modelId,
        prompt: request.prompt,
        negative: request.negative,
        seconds: request.seconds,
        width: request.width,
        height: request.height,
        steps: request.steps,
        smooth: request.smooth,
        upscale: request.upscale,
        image_b64: request.imageBase64,
      }),
    },
    env,
    fetchImpl,
  );
  if (!res.ok) throw new StudioError(await gatewayError(res), res.status);
  const data = (await res.json()) as RemoteJob;
  const id = String(data.id || "");
  if (!id) throw new StudioError("The GPU gateway did not accept the job.", 502);
  return id;
}

async function readRemote(gatewayId: string, env: Record<string, string | undefined>, fetchImpl: FetchLike) {
  const res = await studioFetch(`/studio/jobs/${encodeURIComponent(gatewayId)}`, { method: "GET" }, env, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new StudioError(await gatewayError(res), res.status);
  return remoteJob((await res.json()) as RemoteJob);
}

async function cancelRemote(gatewayId: string, env: Record<string, string | undefined>, fetchImpl: FetchLike): Promise<void> {
  const res = await studioFetch(
    `/studio/jobs/${encodeURIComponent(gatewayId)}/cancel`,
    { method: "POST", body: "{}" },
    env,
    fetchImpl,
  );
  if (!res.ok && res.status !== 404) throw new StudioError(await gatewayError(res), res.status);
}

async function takeRemoteResult(
  gatewayId: string,
  env: Record<string, string | undefined>,
  fetchImpl: FetchLike,
): Promise<{ bytes: Uint8Array; sha256: string; size: number }> {
  const res = await studioFetch(`/studio/jobs/${encodeURIComponent(gatewayId)}/result`, { method: "GET" }, env, fetchImpl);
  if (!res.ok) throw new StudioError(await gatewayError(res), res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const sha = res.headers.get("x-studio-sha256") || "";
  const size = Number(res.headers.get("x-studio-size") || bytes.byteLength);
  return { bytes, sha256: sha, size };
}

async function dropRemoteResult(gatewayId: string, env: Record<string, string | undefined>, fetchImpl: FetchLike): Promise<void> {
  const res = await studioFetch(
    `/studio/jobs/${encodeURIComponent(gatewayId)}/result`,
    { method: "DELETE" },
    env,
    fetchImpl,
  );
  if (!res.ok && res.status !== 404) return;
}

function previewFor(viewer: StudioViewer, job: StudioJobRow): string {
  if (job.userId !== viewer.userId) return "";
  try {
    return studioPromptPreview(openAiBody(job.promptSealed, studioContext(viewer.shopId, job.userId, job.id)));
  } catch {
    return "";
  }
}

function viewOf(viewer: StudioViewer, job: StudioJobRow): StudioJobView {
  return toStudioView(viewer, job, previewFor(viewer, job));
}

async function syncJob(
  q: Query,
  viewer: StudioViewer,
  job: StudioJobRow,
  env: Record<string, string | undefined>,
  fetchImpl: FetchLike,
  deposit: StudioDeposit,
): Promise<StudioJobRow> {
  if (!job.gatewayId || job.status === "done" || job.status === "failed" || job.status === "canceled") return job;
  if (saving.has(job.id)) return job;
  const remote = await readRemote(job.gatewayId, env, fetchImpl);
  if (!remote) {
    const missing = await updateStudioJob(q, viewer, job.id, {
      status: "failed",
      error: "The studio job is no longer on the GPU gateway.",
      etaSeconds: null,
      position: 0,
    });
    return missing ?? job;
  }
  const next = nextStudioState(job, remote);
  if (!next.fetch) {
    const saved = await updateStudioJob(q, viewer, job.id, {
      status: next.status,
      progress: next.progress,
      position: next.position,
      etaSeconds: next.etaSeconds,
      elapsedSeconds: next.elapsedSeconds,
      error: next.error,
    });
    return saved ?? job;
  }
  saving.add(job.id);
  try {
    await updateStudioJob(q, viewer, job.id, { status: "saving", progress: 0, position: 0, etaSeconds: null, elapsedSeconds: null });
    const taken = await takeRemoteResult(job.gatewayId, env, fetchImpl);
    const filename = studioResultName(job.kind, job.modelId);
    const stored = await storeStudioResult(taken.bytes, { size: taken.size, sha256: taken.sha256, filename }, deposit);
    const saved = await updateStudioJob(q, viewer, job.id, {
      status: "done",
      progress: 100,
      position: 0,
      etaSeconds: null,
      fileId: stored.id,
      fileName: stored.name,
      error: "",
    });
    await dropRemoteResult(job.gatewayId, env, fetchImpl);
    return saved ?? job;
  } catch (err) {
    const message = err instanceof Error ? err.message : "The studio file was not saved.";
    const saved = await updateStudioJob(q, viewer, job.id, { status: "failed", error: message, etaSeconds: null, position: 0 });
    return saved ?? job;
  } finally {
    saving.delete(job.id);
  }
}

const RequestInput = z.object({
  kind: z.enum(["image", "video"]),
  modelId: z.string().max(40),
  prompt: z.string().max(2000),
  negative: z.string().max(1000).optional(),
  seconds: z.number().int().optional(),
  width: z.number().int(),
  height: z.number().int(),
  steps: z.number().int().optional(),
  smooth: z.boolean().optional(),
  upscale: z.boolean().optional(),
  imageBase64: z.string().max(12_000_000).optional(),
});

export const listAiStudio = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const jobs = await listStudioJobs(q, viewer);
    const live = jobs.filter((job) => job.status === "queued" || job.status === "waiting" || job.status === "rendering" || job.status === "saving");
    if (live.length && ollamaBaseUrl(process.env) && gatewayToken(process.env)) {
      const deposit: StudioDeposit = (bytes, filename, folder) => uploadCubbyBytes(bytes, filename, folder);
      for (const job of live) {
        await syncJob(q, viewer, job, process.env, fetch, deposit).catch(() => undefined);
      }
    }
    const fresh = await listStudioJobs(q, viewer);
    return { jobs: fresh.map((job) => viewOf(viewer, job)), isAdmin: canManageStudio(viewer) };
  });

/** Daily ceiling for jobs started from chat. Studio tab starts are not capped here. */
export type StudioDailyCap = { limit: number; message: string };

async function startedToday(q: Query, viewer: StudioViewer, kind: string): Promise<number> {
  const rows = await q<{ n: string | number }>(
    `select count(*) as n from ai_studio_jobs
      where shop_id = $1 and user_id = $2 and kind = $3 and created_at > now() - interval '1 day'`,
    [viewer.shopId, viewer.userId, kind],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * One Studio job for the signed-in person. The Studio tab and chat both come
 * here, so the checks are the same: Lab GPU mode, the request rules, the image
 * floor, the virus scan on a start image, and two open jobs per person.
 */
export async function startStudioJob(
  q: Query,
  viewer: StudioViewer,
  data: z.infer<typeof RequestInput>,
  opts: { dailyCap?: StudioDailyCap } = {},
): Promise<StudioJobView> {
  if (await readLabGpuEnabled(q)) throw new StudioError(LAB_GPU_NOTICE, 409);
  const request = parseStudioRequest(data);
  const blocked = screenStudioText(request.prompt, hitsImageFloor) || screenStudioText(request.negative, hitsImageFloor);
  if (blocked) throw new StudioError(blocked);
  if (request.imageBase64) await acceptStudioImage(decodeImage(request.imageBase64), "studio-start");
  const open = await listStudioJobs(q, viewer);
  if (studioOpenCount(open, viewer.userId) >= STUDIO_OPEN_LIMIT) throw new StudioError(STUDIO_OPEN_LIMIT_MESSAGE, 429);
  if (opts.dailyCap && (await startedToday(q, viewer, request.kind)) >= opts.dailyCap.limit) {
    throw new StudioError(opts.dailyCap.message, 429);
  }
  const id = crypto.randomUUID();
  const ctx = studioContext(viewer.shopId, viewer.userId, id);
  const job = await insertStudioJob(q, viewer, id, request, {
    prompt: sealAiBody(request.prompt, ctx),
    negative: sealAiBody(request.negative, ctx),
  });
  try {
    const gatewayId = await submitRemote(request, process.env, fetch);
    const saved = await updateStudioJob(q, viewer, job.id, { gatewayId });
    return viewOf(viewer, saved ?? job);
  } catch (err) {
    const message = err instanceof Error ? err.message : "The GPU gateway did not accept the job.";
    await updateStudioJob(q, viewer, job.id, { status: "failed", error: message });
    throw new StudioError(message, err instanceof StudioError ? err.status : 502);
  }
}

export const startAiStudio = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(RequestInput)
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    try {
      return await startStudioJob(q, viewer, data);
    } catch (err) {
      friendly(err);
    }
  });

/**
 * The chat cards: the person's own jobs by id, synced with the gateway the same
 * way the Studio tab syncs, so a finished file is saved to My Files.
 */
export const getChatStudioJobs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ ids: z.array(z.string().uuid()).min(1).max(20) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const deposit: StudioDeposit = (bytes, filename, folder) => uploadCubbyBytes(bytes, filename, folder);
    const ready = Boolean(ollamaBaseUrl(process.env) && gatewayToken(process.env));
    const out: StudioJobView[] = [];
    for (const id of [...new Set(data.ids)]) {
      let job = await readStudioJob(q, viewer, id);
      if (!job || job.userId !== viewer.userId) continue;
      const live = job.status === "queued" || job.status === "waiting" || job.status === "rendering" || job.status === "saving";
      if (live && ready) job = await syncJob(q, viewer, job, process.env, fetch, deposit).catch(() => job!);
      out.push(viewOf(viewer, job));
    }
    return { jobs: out };
  });

export const cancelAiStudio = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    try {
      const job = await readStudioJob(q, viewer, data.id);
      if (!job) throw new StudioError("That studio job was not found.", 404);
      const saved = await markStudioCanceled(q, viewer, data.id);
      if (job.gatewayId) await cancelRemote(job.gatewayId, process.env, fetch).catch(() => undefined);
      return viewOf(viewer, saved);
    } catch (err) {
      friendly(err);
    }
  });

export const studioFileLinks = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const job = await readStudioJob(q, viewer, data.id);
    if (!job || job.userId !== viewer.userId || !job.fileId) throw new Error("That studio file was not found.");
    const [inline, download] = await Promise.all([cubbyFileLink(job.fileId, "inline"), cubbyFileLink(job.fileId, "download")]);
    return { inline: inline.url, download: download.url, fileName: job.fileName, kind: job.kind };
  });
