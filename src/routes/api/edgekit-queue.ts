import { createFileRoute } from "@tanstack/react-router";
import {
  claimModalixQueue,
  claimEdgeKitQueue,
  completeModalixRead,
  completeEdgeKitJob,
  ingestTokenOk,
  receiptMode,
  type ModalixReadBody,
} from "@/lib/ingest";

/**
 * Expense receipt queue for the readers on the LAN. Bearer token = INGEST_TOKEN.
 *
 * GET                       4090: claim the next queued receipt
 * GET ?device=gpu           same as above
 * GET ?device=edgekit          empty. The Modalix does not serve receipts.
 * POST {id, facts, raw}                     4090 result (or {id, error})
 * POST {id, device:"edgekit", facts, raw, confidence, pass, why, ms}   stored beside the row, not used as the total
 */
export const Route = createFileRoute("/api/edgekit-queue")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const url = new URL(request.url);
        const device = (url.searchParams.get("device") || "gpu").toLowerCase();
        const mode = receiptMode();
        if (device === "edgekit" || device === "modalix") {
          const peek = ["1", "true", "yes"].includes(
            (url.searchParams.get("peek") || "").toLowerCase(),
          );
          return Response.json(await claimModalixQueue({ mode, peek }));
        }
        return Response.json(await claimEdgeKitQueue(mode));
      },
      POST: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        let body: ModalixReadBody & { device?: string };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ error: "invalid json" }, { status: 400 });
        }
        const id = Number(body.id);
        if (!Number.isFinite(id) || id <= 0) {
          return Response.json({ error: "id required" }, { status: 400 });
        }
        try {
          const device = String(body.device || "").toLowerCase();
          if (device === "edgekit" || device === "modalix") {
            const shopId = String((body as { shopId?: string; shop_id?: string }).shopId || (body as { shop_id?: string }).shop_id || "");
            const out = await completeModalixRead({ ...body, id, shopId });
            return Response.json({ ...out, id });
          }
          const shopId = String((body as { shopId?: string; shop_id?: string }).shopId || (body as { shop_id?: string }).shop_id || "");
          await completeEdgeKitJob({
            id,
            shopId,
            facts: body.facts,
            raw: body.raw,
            error: body.error,
            claim: (body as { claim?: string }).claim,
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
