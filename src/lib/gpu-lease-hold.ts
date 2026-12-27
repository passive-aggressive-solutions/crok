/**
 * App-side holders for the one GPU lease: Ollama calls and image jobs.
 * No DATABASE_URL (preview, unit tests): the in-process limiter is the only gate.
 * A missing gpu_lease table lets the call through so a desk that has not
 * migrated yet still answers. Claims in ingest do not use this fail-open.
 */
import { getSql } from "./db.ts";
import {
  GPU_CHAT_HOLDER,
  GPU_IMAGE_HOLDER,
  GPU_LEASE_TTL_SEC,
  heartbeatGpuLease,
  readGpuLease,
  releaseGpuLease,
  tryAcquireGpuLease,
  type Query,
} from "./gpu-lease.ts";

function enabled(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());
}

function missingRelation(err: unknown): boolean {
  return (err as { code?: string }).code === "42P01";
}

async function query(): Promise<Query> {
  const sql = await getSql();
  return (text, params) => sql.query(text, params);
}

/** Wait until this process can be the Ollama holder, then return the release. */
export async function holdGpuLease(purpose: string, signal: AbortSignal): Promise<() => Promise<void>> {
  if (!enabled()) return async () => {};
  const q = await query();
  const deadline = Date.now() + 30_000;
  while (!signal.aborted) {
    let got: { ok: true } | { ok: false; busyWith: string };
    try {
      got = await tryAcquireGpuLease(q, {
        holder: GPU_CHAT_HOLDER,
        purpose,
        jobRef: "ollama",
        ttlSec: GPU_LEASE_TTL_SEC,
      });
    } catch (err) {
      if (missingRelation(err)) return async () => {};
      throw err;
    }
    if (got.ok) {
      return async () => {
        await releaseGpuLease(q, GPU_CHAT_HOLDER);
      };
    }
    if (Date.now() > deadline) {
      throw new Error(`waiting for GPU (busy with ${got.busyWith})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("AI request timed out");
}

export type ImageLease = { ok: true; joined: boolean } | { ok: false; busyWith: string };

/** Image generation joins one holder. A different holder refuses the draw. */
export async function beginImageLease(): Promise<ImageLease> {
  if (!enabled()) return { ok: true, joined: false };
  const q = await query();
  try {
    const view = await readGpuLease(q);
    if (view.busy && view.holder === GPU_IMAGE_HOLDER) {
      await heartbeatGpuLease(q, GPU_IMAGE_HOLDER);
      return { ok: true, joined: true };
    }
    const got = await tryAcquireGpuLease(q, {
      holder: GPU_IMAGE_HOLDER,
      purpose: "image generation",
      jobRef: "image",
    });
    if (!got.ok) return got;
    return { ok: true, joined: false };
  } catch (err) {
    if (missingRelation(err)) return { ok: true, joined: false };
    throw err;
  }
}

/** Keep the image holder while a picture is still queued or drawing. */
export async function settleImageLease(): Promise<void> {
  if (!enabled()) return;
  const q = await query();
  let open = 0;
  try {
    const rows = await q<{ n: number }>(
      `select count(*)::int as n from ai_image_jobs where status in ('queued', 'running', 'saving')`,
    );
    open = Number(rows[0]?.n) || 0;
  } catch (err) {
    if (missingRelation(err)) return;
    throw err;
  }
  try {
    if (open === 0) await releaseGpuLease(q, GPU_IMAGE_HOLDER);
    else await heartbeatGpuLease(q, GPU_IMAGE_HOLDER);
  } catch (err) {
    if (missingRelation(err)) return;
    throw err;
  }
}
