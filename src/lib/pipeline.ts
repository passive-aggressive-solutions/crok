import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { DiagnosticsForbiddenError } from "@/lib/install-ops";
import { LXC_ROLES, PipelineForbiddenError } from "@/lib/pipeline-core";
import { ensureHosts, ensureTimeline } from "@/lib/pipeline-query";
import { HISTORY_RANGES, ensureHistory } from "@/lib/pipeline-history-core";

async function assertOps(userId: string, write = false): Promise<{ softwareOwner?: boolean }> {
  const { assertDiagnosticsRead, assertDiagnosticsWrite } =
    await import("@/lib/install-ops.server");
  try {
    if (write) return await assertDiagnosticsWrite(userId);
    return await assertDiagnosticsRead(userId);
  } catch (err) {
    if (err instanceof DiagnosticsForbiddenError) throw new PipelineForbiddenError();
    throw err;
  }
}

const timeframe = z.enum(["hour", "day", "week"]);

export const getPipelineTimeline = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ sha: z.string().max(64).optional(), timeframe }).parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    await assertOps(context.userId);
    const { loadTimeline } = await import("@/lib/pipeline.server");
    // Never undefined: a query function that returns undefined is an error screen, not an empty one.
    return ensureTimeline(
      await loadTimeline({ sha: data.sha ?? "", timeframe: data.timeframe }),
      data.timeframe,
    );
  });

/** Pipeline > Timeline: every change in the window plus per-stage medians. */
export const getPipelineHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        range: z.enum(HISTORY_RANGES),
        until: z.string().datetime().optional(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    await assertOps(context.userId);
    const { loadHistory } = await import("@/lib/pipeline.server");
    return ensureHistory(
      await loadHistory({ range: data.range, until: data.until ?? null }),
      data.range,
    );
  });

export const getPipelineHosts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ timeframe, showNonMembers: z.boolean().optional() }).parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    const seat = await assertOps(context.userId);
    const { loadHosts } = await import("@/lib/pipeline.server");
    // Only the software owner may see non-CROK guests. The flag is ignored for anyone else.
    const hosts = await loadHosts({
      timeframe: data.timeframe,
      viewer: {
        owner: seat.softwareOwner === true,
        showNonMembers: seat.softwareOwner === true && data.showNonMembers === true,
      },
    });
    return ensureHosts(hosts, data.timeframe);
  });

export const saveLxcLabel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        node: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
        vmid: z.number().int().positive().max(999_999_999),
        displayName: z.string().max(80),
        role: z.enum(LXC_ROLES),
        hidden: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertOps(context.userId, true);
    const { saveLabel } = await import("@/lib/pipeline.server");
    return saveLabel(data);
  });
