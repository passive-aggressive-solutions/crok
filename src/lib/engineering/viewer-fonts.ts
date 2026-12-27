/**
 * Fonts for the Vault drawing preview.
 * dxf-viewer only draws TEXT, MTEXT, ATTRIB, and ATTDEF when it can load a TTF
 * through opentype.js. Liberation Sans is the Arial-metric stand-in.
 * Vite turns the file URL into a hashed /assets/ path. There is no public/
 * file and no new route.
 */
const FONT_FILE = new URL("./fonts/LiberationSans-Regular.ttf", import.meta.url);

export type FontFetcher = () => Promise<unknown>;

/** Same-origin hashed asset URLs for DxfViewer.Load({ fonts }). */
export function viewerFontUrls(): string[] {
  return [FONT_FILE.href];
}

/** Fetchers for DxfScene.Build, used by the basic view and Compare. */
export function viewerFontFetchers(): FontFetcher[] {
  return [
    async () => {
      const data = await loadFontBytes(FONT_FILE);
      const mod = (await import("opentype.js")) as {
        default?: { parse: (buffer: ArrayBuffer) => unknown };
        parse?: (buffer: ArrayBuffer) => unknown;
      };
      const parse = mod.default?.parse ?? mod.parse;
      if (!parse) throw new Error("The drawing font parser is missing.");
      return parse(data);
    },
  ];
}

async function loadFontBytes(url: URL): Promise<ArrayBuffer> {
  if (url.protocol === "file:") {
    // Node tests only. The specifier is computed so the browser bundle does not resolve Node builtins.
    const fsModule = "node:fs/promises";
    const urlModule = "node:url";
    const { readFile } = await import(/* @vite-ignore */ fsModule);
    const { fileURLToPath } = await import(/* @vite-ignore */ urlModule);
    const buf = await readFile(fileURLToPath(url));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error("The drawing font could not be loaded.");
  return await res.arrayBuffer();
}
