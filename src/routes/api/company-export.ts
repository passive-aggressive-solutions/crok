import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";
import type { Q } from "@/lib/company-archive-core";

/**
 * Download a company export, or upload one to restore.
 * The password travels in the upload body, not on a command line and not in a log line.
 */
export const Route = createFileRoute("/api/company-export")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const id = new URL(request.url).searchParams.get("id") || "";
        const { createReadStream } = await import("node:fs");
        const { stat } = await import("node:fs/promises");
        const { Readable } = await import("node:stream");
        const { getSql } = await import("@/lib/db");
        const { ownedExportFile } = await import("@/lib/company-archive-core");
        const sql = await getSql();
        const q = ((text: string, params?: unknown[]) => sql.query(text, params ?? [])) as Q;
        const found = await ownedExportFile(q, gate.userId, id, process.env);
        if (!found.ok) {
          if (found.status === 403) return deniedResponse(403);
          return new Response("That export is not on this server.", { status: 404, headers: { "cache-control": "no-store" } });
        }
        const info = await stat(found.file);
        const stream = Readable.toWeb(createReadStream(found.file)) as ReadableStream;
        return new Response(stream, {
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(info.size),
            "content-disposition": `attachment; filename="crok-company-${id}.crokco"`,
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      },
      POST: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const userId = gate.userId;
        if (!request.body) return Response.json({ error: "Choose an export file." }, { status: 400 });
        const grantId = request.headers.get("x-crok-step-up") || "";
        const { mkdir, rm } = await import("node:fs/promises");
        const path = await import("node:path");
        const { randomBytes } = await import("node:crypto");
        const { companyExportDir, receiveCompanyUpload, acceptCompanyArchive } = await import("@/lib/company-archive-core");
        const root = companyExportDir(process.env);
        const dir = path.join(root, "incoming");
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const archivePath = path.join(dir, randomBytes(16).toString("hex"));
        let password = "";
        try {
          password = await receiveCompanyUpload(request.body, archivePath);
          const { commitMajorStep } = await import("@/lib/auth/mfa-methods-core");
          const { inShopTransaction } = await import("@/lib/shop-tx");
          const { value: result, proof } = await inShopTransaction((q) =>
            commitMajorStep(q, userId, "company.restore", grantId, process.env, "upload", async () => {
              const accepted = await acceptCompanyArchive(q, {
                userId,
                password,
                archivePath,
                env: process.env,
              });
              if (!accepted.ok) throw new Error(accepted.message);
              return accepted;
            }),
          );
          password = "";
          return Response.json({
            files: result.files,
            tables: result.tables,
            companyName: result.companyName,
            proof,
          });
        } catch (err) {
          password = "";
          const { majorStepFailureNote } = await import("@/lib/auth/mfa-methods-core");
          const message = err instanceof Error ? majorStepFailureNote(err) : "That export could not be restored.";
          return Response.json({ error: message }, { status: 400 });
        } finally {
          password = "";
          await rm(archivePath, { force: true }).catch(() => undefined);
        }
      },
    },
  },
});
