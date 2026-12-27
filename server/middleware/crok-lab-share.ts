/**
 * Expiring read-only share link for the Northline v2 lab site: /share/lab/<token>/…
 *
 * Answers every request under /share/lab itself and never calls next(), so no CROK page, API, session or
 * sign-in is reachable through it. It sorts before the remote gate and the lab gate, reads no cookie and sets
 * none. Anything not under /share/lab passes straight through. The rules live in src/lib/lab-share-core.ts.
 */
import { isSharePath } from "../../src/lib/lab-share-core.ts";
import { socketAddressFrom, trustedClientIp } from "../../src/lib/client-ip.ts";
import type { RateState } from "../../src/lib/pipeline-live-core.ts";

interface ShareEvent {
  url: URL;
  req: Request;
}

const rate: RateState = new Map();

export default async function crokLabShareMiddleware(event: ShareEvent, next: () => unknown | Promise<unknown>): Promise<unknown> {
  const path = event.url?.pathname || "";
  if (!isSharePath(path)) return next();
  try {
    const { serveShare } = await import("../../src/lib/lab-share-core.ts");
    const { dbShareStore } = await import("../../src/lib/lab-share.server.ts");
    const { labFiles } = await import("../../src/lib/lab-sites.server.ts");
    const res = await serveShare({
      method: event.req.method,
      pathname: path,
      ip: trustedClientIp(event.req.headers, socketAddressFrom(event)),
      userAgent: event.req.headers.get("user-agent") ?? "",
      now: new Date(),
      files: labFiles(),
      store: dbShareStore(),
      rate,
    });
    if (!res) return next();
    return new Response(res.body, { status: res.status, headers: res.headers });
  } catch {
    console.error("[crok-lab-share] request failed");
    return new Response("Not found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
    });
  }
}
