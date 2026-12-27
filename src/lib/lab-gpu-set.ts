/**
 * Step-up and the lab switch write. Relative imports so the test runner can
 * load it. The packaged worker does not import this file.
 */
import { commitMajorStep } from "./auth/mfa-methods-core.ts";
import {
  LAB_GPU_DENIED,
  LAB_GPU_SCOPE,
  LabGpuError,
  canSetLabGpu,
  readLabGpuEnabled,
  writeLabGpu,
  type LabGpuActor,
} from "./lab-gpu-core.ts";

type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/**
 * Turn the switch. Turning it on spends the step-up grant when that gate is on.
 * Turning it off does not. A no-op does not write an audit row.
 */
export async function setLabGpu(
  q: Query,
  actor: LabGpuActor,
  enabled: boolean,
  opts: { env: Record<string, string | undefined>; grantId: string },
): Promise<{ enabled: boolean }> {
  if (!canSetLabGpu(actor)) throw new LabGpuError(LAB_GPU_DENIED);
  const current = await readLabGpuEnabled(q);
  if (current === enabled) return { enabled };
  const write = () => writeLabGpu(q, actor, enabled);
  if (enabled) {
    const spent = await commitMajorStep(q, actor.userId, "ai.lab-gpu", opts.grantId, opts.env, LAB_GPU_SCOPE, write);
    return spent.value;
  }
  return write();
}
