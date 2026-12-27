import { createFileRoute } from "@tanstack/react-router";
import { ingestTokenOk } from "@/lib/ingest";
import { saveUpsReading, type UpsIngest } from "@/lib/ups";

export const Route = createFileRoute("/api/ups")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return Response.json({ error: "invalid json" }, { status: 400 });
        }
        const row = await saveUpsReading(body as UpsIngest);
        return Response.json({ ok: true, device: "ups", ...row });
      },
    },
  },
});
