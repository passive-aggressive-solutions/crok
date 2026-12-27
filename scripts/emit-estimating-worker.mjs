/**
 * Bundle the estimating parse worker next to the Nitro server entry.
 * SheetJS is inside this file. The self-host package does not install it.
 * Called from the Vite build after Nitro has written .output. Safe to re-run:
 * the server directory is not emptied.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, ".output/server");
mkdirSync(outDir, { recursive: true });

await build({
  configFile: false,
  root,
  logLevel: "warn",
  cacheDir: join(root, "node_modules/.cache/estimating-parse-worker"),
  resolve: { tsconfigPaths: true },
  ssr: { noExternal: true },
  build: {
    ssr: true,
    outDir,
    emptyOutDir: false,
    sourcemap: false,
    minify: false,
    rollupOptions: {
      input: join(root, "src/lib/estimating-workbook-parse-worker.ts"),
      output: {
        format: "es",
        entryFileNames: "estimating-parse-worker.mjs",
        codeSplitting: false,
      },
    },
  },
});
