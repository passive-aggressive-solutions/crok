import { createFileRoute } from "@tanstack/react-router";
import { agentTokenOk, parseUsageReport } from "@/lib/storage-usage-core";
import { saveUsageReport } from "@/lib/storage-usage";

/**
 * Read-only storage agent posts `zpool list` / `zfs list` numbers here.
 * Needs its own STORAGE_AGENT_TOKEN (not the shared ingest token). It can only
 * write usage numbers; it cannot create, resize or delete anything.
 */
export const Route = createFileRoute("/api/storage-usage")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!agentTokenOk(request.headers.get("authorization"), process.env.STORAGE_AGENT_TOKEN?.trim())) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const text = await request.text();
        if (text.length > 512 * 1024) return Response.json({ error: "too large" }, { status: 413 });
        let report;
        try {
          report = parseUsageReport(JSON.parse(text));
        } catch (e) {
          return Response.json({ error: e instanceof Error ? e.message : "invalid report" }, { status: 400 });
        }
        const saved = await saveUsageReport(report);
        return Response.json({ ok: true, ...saved });
      },
    },
  },
});
