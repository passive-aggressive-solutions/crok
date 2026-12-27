import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { labRestFromPath, notFound, serveLabSite, type LabSiteResult } from "@/lib/lab-sites-core";
import { authorizeRoute } from "@/lib/route-guards";

function reply(r: LabSiteResult): Response {
  return new Response(r.status === 302 ? null : r.body, { status: r.status, headers: r.headers });
}

/**
 * The hidden sample sites, file by file: /lab/sites/<sample|preview>/…
 * Hidden and owner only. A signed-out caller, any other user and any unknown path all get the same plain 404.
 * The files are bundled into the server build, not in a public folder, so this handler is the only way to them.
 */
export const Route = createFileRoute("/lab/sites/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return reply(notFound());
        const { labEmailForUser, labFiles } = await import("@/lib/lab-sites.server");
        const email = await labEmailForUser(gate.userId);
        const rest = labRestFromPath(new URL(request.url).pathname);
        return reply(await serveLabSite({ email, rest, files: labFiles() }));
      },
    },
  },
});
