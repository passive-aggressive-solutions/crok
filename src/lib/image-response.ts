import { createHash } from "node:crypto";

/** Strong ETag from the image bytes (sha256, shortened). */
export function imageEtag(buf: Uint8Array): string {
  return `"${createHash("sha256").update(buf).digest("hex").slice(0, 32)}"`;
}

/**
 * Serve one stored logo/image. Private cache (signed-in, per user) with an ETag so a
 * revisit is a 304 with no body. The CSP sandbox stops an uploaded SVG from running script
 * if someone opens the URL directly.
 */
export function imageResponse(request: Request, file: { contentType: string; buf: Uint8Array }): Response {
  const etag = imageEtag(file.buf);
  const headers: Record<string, string> = {
    etag,
    "cache-control": "private, max-age=3600, must-revalidate",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
  const inm = request.headers.get("if-none-match");
  if (inm && inm.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(new Uint8Array(file.buf), {
    headers: { ...headers, "content-type": file.contentType, "content-length": String(file.buf.length) },
  });
}
