/**
 * Careers host gate. crok-cache sorts first and only sets headers; this is the
 * first middleware that can answer a request.
 *
 * On the careers host (CAREERS_HOST, default careers.crok.us.com) this answers EVERY request
 * itself and never calls next(), so the internal app, its API and sign-in are unreachable there.
 * On every other host it is a no-op, so the careers pages don't exist on the internal app.
 */
import { isCareersRequest } from "../../src/lib/careers-core.ts";
import { socketAddressFrom } from "../../src/lib/client-ip.ts";

interface CareersEvent {
  url: URL;
  req: Request;
}

export default async function crokCareersMiddleware(event: CareersEvent, next: () => unknown | Promise<unknown>): Promise<unknown> {
  const h = event.req.headers;
  if (!isCareersRequest([h.get("host"), h.get("x-forwarded-host"), event.url.host], process.env)) return next();
  try {
    const { handleCareersRequest } = await import("../../src/lib/careers.server.ts");
    return await handleCareersRequest(event.req, socketAddressFrom(event));
  } catch (err) {
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error(`[crok-careers] request failed\n${detail}`);
    return new Response("Something went wrong. Please try again later.", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
    });
  }
}
