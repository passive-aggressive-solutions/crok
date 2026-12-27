/**
 * Byte serving for the company map basemap. The route checks sign-in and the
 * screen first; this file only reads bytes.
 */
import { open, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { basemapConfig, glyphFile, parseRange } from "@/lib/company-map-core";

const PRIVATE = { "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } as const;

export async function serveCompanyMapTiles(request: Request, env: Record<string, string | undefined>): Promise<Response> {
  const url = new URL(request.url);
  if (url.searchParams.has("glyph")) return serveGlyph(url, env);
  const cfg = basemapConfig(env);
  if (cfg.mode !== "pmtiles") return new Response("No basemap file is configured.", { status: 404 });
  if (cfg.source === "accel") return accel(request, env);
  if (cfg.source === "url") return proxy(request, String(env.CROK_MAP_PMTILES_URL));
  return serveFile(request, String(env.CROK_MAP_PMTILES_PATH));
}

async function serveFile(request: Request, path: string): Promise<Response> {
  let info;
  try {
    info = await stat(path);
  } catch {
    return new Response("Basemap file not found.", { status: 404 });
  }
  if (!info.isFile()) return new Response("Basemap file not found.", { status: 404 });
  const size = info.size;
  const etag = `"${size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const range = parseRange(request.headers.get("range"), size);
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { ...PRIVATE, "content-range": `bytes */${size}` } });
  }
  // Without a Range the client wants the header only; never stream a whole planet file.
  const { start, end } = range ?? { start: 0, end: Math.min(size, 16384) - 1 };
  const length = end - start + 1;
  if (length > 32 * 1024 * 1024) return new Response("Range too large.", { status: 416 });
  const handle = await open(path, "r");
  try {
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, start);
    return new Response(new Uint8Array(buf), {
      status: 206,
      headers: {
        ...PRIVATE,
        "content-type": "application/octet-stream",
        "content-length": String(length),
        "content-range": `bytes ${start}-${end}/${size}`,
        "accept-ranges": "bytes",
        etag,
      },
    });
  } finally {
    await handle.close();
  }
}

/** nginx sends the bytes from an internal location after CROK has checked sign-in. */
function accel(request: Request, env: Record<string, string | undefined>): Response {
  const prefix = String(env.CROK_MAP_PMTILES_ACCEL).replace(/\/+$/, "");
  const file = String(env.CROK_MAP_PMTILES_PATH).split("/").pop() ?? "";
  const headers: Record<string, string> = { ...PRIVATE, "x-accel-redirect": `${prefix}/${file}` };
  const r = request.headers.get("range");
  if (r) headers["x-accel-range"] = r;
  return new Response(null, { status: 200, headers });
}

/** A LAN-only tile host. CROK forwards the Range and the answer. */
async function proxy(request: Request, upstream: string): Promise<Response> {
  const range = request.headers.get("range");
  if (range && parseRange(range, Number.MAX_SAFE_INTEGER) === "invalid") return new Response(null, { status: 416 });
  try {
    const res = await fetch(upstream, { headers: range ? { range } : {}, redirect: "error" });
    const headers = new Headers({ ...PRIVATE, "content-type": "application/octet-stream" });
    for (const h of ["content-length", "content-range", "accept-ranges", "etag"]) {
      const v = res.headers.get(h);
      if (v) headers.set(h, v);
    }
    return new Response(res.body, { status: res.status, headers });
  } catch {
    return new Response("Basemap host did not answer.", { status: 502 });
  }
}

async function serveGlyph(url: URL, env: Record<string, string | undefined>): Promise<Response> {
  const dir = String(env.CROK_MAP_GLYPHS_DIR ?? "").trim();
  const want = glyphFile(url.searchParams.get("glyph"), url.searchParams.get("range"));
  if (!dir || !want) return new Response("Not found", { status: 404 });
  const base = resolve(dir);
  const file = resolve(join(base, want.font, `${want.range}.pbf`));
  if (!file.startsWith(base + sep)) return new Response("Not found", { status: 404 });
  try {
    const handle = await open(file, "r");
    try {
      const body = await handle.readFile();
      return new Response(new Uint8Array(body), {
        headers: { ...PRIVATE, "content-type": "application/x-protobuf" },
      });
    } finally {
      await handle.close();
    }
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
