/**
 * Lab GPU mode and the one pause for chat AI and OCR.
 *
 * The shared RTX 4090 loads one model at a time. When the switch is on, chat
 * and OCR stop so a coder job can use the card. Shop chat that does not call
 * the model keeps working. Embeddings stay on the CPU embedder.
 *
 * Chat, the helper, and document vision all go through `ollama.ts`. Receipt
 * OCR and bid OCR claim a row here before a worker calls the gateway. Both
 * call `labGpuPauseFor`.
 *
 * This file has no relative imports. The packaged worker copies it next to
 * `ollama.ts`. Step-up for the switch lives in `lab-gpu.ts`, which the worker
 * does not load.
 */

type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const LAB_GPU_NOTICE =
  "Under construction: this lab is testing larger local AI models for code. Chat AI and OCR are paused because they share one GPU. More GPUs will let these run side by side.";

export const LAB_GPU_SCOPE = "lab-gpu";

export const LAB_GPU_DENIED = "Only an owner or admin can change Lab GPU mode.";

/** Ollama paths that run a chat or vision model on the GPU. Embeddings are not in this set. */
const CHAT_PATHS = new Set([
  "/api/chat",
  "/api/generate",
  "/v1/chat/completions",
  "/v1/completions",
]);

export type LabGpuFeature = "chat" | "ocr";

export type LabGpuActor = {
  signedIn: boolean;
  userId: string;
  role?: string | null;
  isOwner?: boolean;
  /** False when this person is not an owner or admin of the install owner's shop. */
  installShop?: boolean;
};

export class LabGpuError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LabGpuError";
  }
}

export function labGpuPausesPath(path: string): boolean {
  return CHAT_PATHS.has(path);
}

function missingLabTable(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /does not exist|undefined_table|undefined_column/i.test(message);
}

/** True when an owner or admin has turned the lab switch on. A missing table is off. */
export async function readLabGpuEnabled(q: Query): Promise<boolean> {
  try {
    const rows = await q<{ enabled: boolean }>(`select enabled from lab_gpu_mode where id = 1`);
    return Boolean(rows[0]?.enabled);
  } catch (err) {
    if (missingLabTable(err)) return false;
    throw err;
  }
}

/**
 * The pause message when this feature must stop, or null when the call may run.
 * Chat and OCR share the message. Any other feature is not paused.
 */
export async function labGpuPauseFor(q: Query, feature: LabGpuFeature): Promise<string | null> {
  if (feature !== "chat" && feature !== "ocr") return null;
  if (!(await readLabGpuEnabled(q))) return null;
  return LAB_GPU_NOTICE;
}

/** Owner or admin of this install. A developer flag or an IT admin seat is not enough. */
export function canSetLabGpu(actor: LabGpuActor): boolean {
  if (!actor.signedIn || !actor.userId.trim()) return false;
  if (actor.installShop === false) return false;
  if (actor.isOwner) return true;
  const role = String(actor.role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return role === "owner" || role === "admin";
}

/**
 * Write the switch and one audit row. Turning it on is the caller's step-up
 * spend. A no-op does not write an audit row.
 */
export async function writeLabGpu(q: Query, actor: LabGpuActor, enabled: boolean): Promise<{ enabled: boolean }> {
  if (!canSetLabGpu(actor)) throw new LabGpuError(LAB_GPU_DENIED);
  const current = await readLabGpuEnabled(q);
  if (current === enabled) return { enabled };
  await q(
    `insert into lab_gpu_mode (id, enabled, updated_by, updated_at)
     values (1, $1, $2, now())
     on conflict (id) do update
       set enabled = excluded.enabled,
           updated_by = excluded.updated_by,
           updated_at = now()`,
    [enabled, actor.userId.slice(0, 200)],
  );
  await q(`insert into lab_gpu_audit (actor_id, enabled) values ($1, $2)`, [actor.userId.slice(0, 200), enabled]);
  return { enabled };
}
