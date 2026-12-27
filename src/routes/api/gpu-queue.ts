import { createFileRoute } from "@tanstack/react-router";
import { claimGpuQueue, completeGpuJob, ingestTokenOk, markGpuProgress, readGpuBidFile } from "@/lib/ingest";

export const Route = createFileRoute("/api/gpu-queue")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const url = new URL(request.url);
        const fileId = Number(url.searchParams.get("file") || 0);
        if (fileId > 0) {
          let file: { filename: string; buf: Buffer } | null = null;
          try {
            file = await readGpuBidFile(fileId, url.searchParams.get("shopId") || url.searchParams.get("shop_id") || "");
          } catch (e) {
            const msg = e instanceof Error ? e.message : "not found";
            return Response.json({ error: msg }, { status: msg === "not found" ? 404 : 400 });
          }
          if (!file) return Response.json({ error: "not found" }, { status: 404 });
          return new Response(new Uint8Array(file.buf), {
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Disposition": `attachment; filename="${file.filename.replace(/"/g, "")}"`,
            },
          });
        }
        const job = await claimGpuQueue();
        return Response.json(job);
      },
      POST: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        let body: {
          id?: number;
          shopId?: string;
          shop_id?: string;
          summary?: string;
          error?: string;
          progress?: number;
          stage?: string;
          scores?: { lineId?: number; name?: string; score?: number; notes?: string }[];
          matched?: string[];
          gaps?: string[];
          pages?: string[];
          claim?: string;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ error: "invalid json" }, { status: 400 });
        }
        const id = Number(body.id);
        if (!Number.isFinite(id) || id <= 0) {
          return Response.json({ error: "id required" }, { status: 400 });
        }
        const shopId = String(body.shopId || body.shop_id || "");
        if (typeof body.progress === "number" && !body.error && !body.scores) {
          try {
            await markGpuProgress(id, shopId, body.progress, body.stage || body.summary || "working", body.claim);
          } catch (e) {
            const msg = e instanceof Error ? e.message : "failed";
            return Response.json({ error: msg }, { status: msg === "not found" ? 404 : 400 });
          }
          return Response.json({ ok: true, id, progress: body.progress });
        }
        try {
          await completeGpuJob({
            id,
            shopId,
            scores: body.scores,
            summary: body.summary,
            matched: body.matched,
            gaps: body.gaps,
            pages: body.pages,
            error: body.error,
            claim: body.claim,
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "failed";
          return Response.json({ error: msg }, { status: msg === "not found" ? 404 : 400 });
        }
        return Response.json({ ok: true, id });
      },
    },
  },
});
