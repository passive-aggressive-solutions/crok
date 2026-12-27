import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { officeStallReport, type OfficeStallReport } from "@/lib/office-load-core";
import { rememberOfficeOpen } from "@/lib/office-open-timing";

const stallInput = z.object({
  stage: z.enum(["editor", "app-ready", "error"]),
  kind: z.enum(["cell", "word", "slide", "pdf"]),
  waitedMs: z.number().int().min(0).max(600_000),
  errorCode: z.number().int().optional(),
});

const openMark = z.number().int().min(0).max(600_000);
const openInput = z.object({
  event: z.literal("open"),
  kind: z.enum(["cell", "word", "slide", "pdf"]),
  waitedMs: openMark,
  marks: z.object({
    click: openMark,
    ticket: openMark,
    session: openMark,
    editor: openMark,
    appReady: openMark,
    documentReady: openMark,
  }),
});

const reportInput = z.union([openInput, stallInput]);

/**
 * A stall, or a finished open's timing marks.
 * The validator accepts stage, kind, waitedMs, errorCode, or an open event's marks.
 * Document content cannot ride along.
 */
export const reportOfficeStall = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => reportInput.parse(input))
  .handler(async ({ context, data }) => {
    if ("marks" in data) {
      const row = rememberOfficeOpen({ kind: data.kind, marks: data.marks });
      console.info("[office] open timing", {
        userId: context.userId,
        kind: row.kind,
        waitedMs: row.waitedMs,
        marks: row.marks,
      });
      return { ok: true as const };
    }
    const report: OfficeStallReport = officeStallReport(data);
    console.info("[office] stalled", { userId: context.userId, ...report });
    return { ok: true as const };
  });
