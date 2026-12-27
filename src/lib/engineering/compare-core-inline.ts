/** The compare worker core wired to the real parser, for the page-side fallback. */
import { createCompareCore } from "./compare-protocol.ts";
import { diffFlatScenes } from "./dxf-compare.ts";
import { buildFlatScene } from "./dxf-flat.ts";
import { sanitizeDxfForViewer } from "./dxf-sanitize.ts";

export function decodeBase64Text(base64: string): string {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export function inlineCore() {
  return createCompareCore({
    decode: decodeBase64Text,
    sanitize: (text) => {
      const safe = sanitizeDxfForViewer(text);
      return safe.ok ? safe : { ok: false, text, skipped: safe.skipped };
    },
    build: (text) => buildFlatScene(text),
    diff: diffFlatScenes,
  });
}
