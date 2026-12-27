/**
 * Lab GPU mode. Owner or admin of this install, after step-up when turning it on.
 * The runner does not use this file.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import type { Query } from "@/lib/approvals-settings";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { LAB_GPU_DENIED, LAB_GPU_NOTICE, LabGpuError, canSetLabGpu, readLabGpuEnabled, type LabGpuActor } from "@/lib/lab-gpu-core";
import { setLabGpu } from "@/lib/lab-gpu-set";

async function actorFor(userId: string): Promise<LabGpuActor> {
  const me = await shopAccessFor(userId);
  return {
    signedIn: true,
    userId,
    role: me.role,
    isOwner: me.isOwner,
    installShop: me.installOps,
  };
}

async function query(): Promise<Query> {
  const sql = await getSql();
  const q: Query = (text, params) => sql.query(text, params ?? []);
  return q;
}

export const getLabGpuState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId);
    const q = await query();
    const enabled = await readLabGpuEnabled(q);
    return { enabled, canFlip: canSetLabGpu(actor), notice: LAB_GPU_NOTICE };
  });

export const setLabGpuMode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ enabled: z.boolean(), grantId: z.string().max(80).optional() }))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    if (!canSetLabGpu(actor)) throw new Error(LAB_GPU_DENIED);
    const q = await query();
    try {
      return await setLabGpu(q, actor, data.enabled, { env: process.env, grantId: data.grantId ?? "" });
    } catch (err) {
      if (err instanceof LabGpuError) throw new Error(err.message);
      throw err;
    }
  });
