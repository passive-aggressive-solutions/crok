import { createFileRoute } from "@tanstack/react-router";
import { withInstallScope, withShopScope } from "@/lib/shop-scope";
import { authorizeModuleApi, dispatchEstimating } from "@/lib/module-api-estimating";

/**
 * Read-only Estimating API. The key is the credential. A browser session is not.
 * POST and the other write methods are refused.
 */
async function estimatingCall(request: Request, splat: string): Promise<Response> {
  const gate = await withInstallScope(async (tx) => {
    const q = <T>(text: string, values?: unknown[]) => tx.query<T>(text, values);
    return authorizeModuleApi(q, request);
  });
  if (!gate.ok) return gate.response;
  return withShopScope(gate.credential.shopId, "", async (tx) => {
    const q = <T>(text: string, values?: unknown[]) => tx.query<T>(text, values);
    await q(`update api_key set last_used_at = now() where id = $1`, [gate.credential.id]);
    return dispatchEstimating(q, gate.credential, request, splat);
  });
}

export const Route = createFileRoute("/api/v1/estimating/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => estimatingCall(request, typeof params._splat === "string" ? params._splat : ""),
      POST: ({ request, params }) => estimatingCall(request, typeof params._splat === "string" ? params._splat : ""),
      PUT: ({ request, params }) => estimatingCall(request, typeof params._splat === "string" ? params._splat : ""),
      PATCH: ({ request, params }) => estimatingCall(request, typeof params._splat === "string" ? params._splat : ""),
      DELETE: ({ request, params }) => estimatingCall(request, typeof params._splat === "string" ? params._splat : ""),
    },
  },
});
