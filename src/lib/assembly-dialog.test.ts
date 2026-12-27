import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { assemblyDialogAfter, assemblyDialogFromKey, type AssemblyDialog, type AssemblyDialogAction } from "./assembly-dialog.ts";

const root = join(import.meta.dirname, "..", "..");
const require = createRequire(import.meta.url);
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

type SheetsModule = {
  AssemblySheets: (props: {
    which: AssemblyDialog;
    downloadName: string;
    downloadCount: number;
    onChoose: (action: AssemblyDialogAction) => void;
    onDownload: () => void;
    importPanel: ReactNode;
  }) => ReactElement;
};

let sheets: SheetsModule;
let bundleDir = "";

async function loadSheets() {
  const rolldownPath = require.resolve("rolldown");
  const rolldownMod = (await import(pathToFileURL(rolldownPath).href)) as {
    rolldown: (options: Record<string, unknown>) => Promise<{
      write: (options: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, "assembly-sheets-"));
  const bundle = await rolldownMod.rolldown({
    cwd: root,
    input: join(root, "src/components/assembly-sheets.tsx"),
    external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    resolve: { alias: { "@": join(root, "src") } },
  });
  try {
    await bundle.write({ dir: bundleDir, format: "esm", entryFileNames: "assembly-sheets.mjs" });
  } finally {
    await bundle.close();
  }
  sheets = (await import(pathToFileURL(join(bundleDir, "assembly-sheets.mjs")).href)) as SheetsModule;
}

function page(which: AssemblyDialog) {
  return renderToString(
    createElement(sheets.AssemblySheets, {
      which,
      downloadName: "Panel kit",
      downloadCount: 2,
      onChoose: () => undefined,
      onDownload: () => undefined,
      importPanel: createElement("p", null, "Create assemblies"),
    }),
  );
}

describe("assembly export and import close", () => {
  before(async () => {
    await loadSheets();
  });
  after(() => {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  });

  it("close dismisses either sheet and does not toggle into the other", () => {
    assert.equal(assemblyDialogAfter(null, "import"), "import");
    assert.equal(assemblyDialogAfter("import", "import"), null);
    assert.equal(assemblyDialogAfter("import", "close"), null);
    assert.equal(assemblyDialogAfter("export", "close"), null);
    assert.equal(assemblyDialogAfter("export", "import"), "import");
    assert.equal(assemblyDialogAfter("import", "export"), "export");
    assert.equal(assemblyDialogFromKey("Escape"), "close");
    assert.equal(assemblyDialogFromKey("Enter"), null);
  });

  it("a closed sheet shows Export and Import", () => {
    const html = page(null);
    assert.match(html, />Export</);
    assert.match(html, />Import</);
    assert.doesNotMatch(html, /Close export/);
    assert.doesNotMatch(html, /Close import/);
    assert.doesNotMatch(html, /assembly-export-dialog/);
    assert.doesNotMatch(html, /assembly-import-dialog/);
  });

  it("import shows Close import at the top of the sheet and does not offer a download", () => {
    const html = page("import");
    assert.match(html, /data-testid="assembly-import-dialog"/);
    assert.match(html, /data-testid="assembly-import-close"/);
    assert.match(html, />Close import</);
    assert.match(html, /justify-end/);
    assert.match(html, />Create assemblies</);
    assert.doesNotMatch(html, /assembly-export-download/);
    assert.doesNotMatch(html, /Download CSV/);
    const closeAt = html.indexOf('data-testid="assembly-import-close"');
    assert.match(html.slice(Math.max(0, closeAt - 120), closeAt), /type="button"/);
  });

  it("export shows Close export above the download", () => {
    const html = page("export");
    assert.match(html, /data-testid="assembly-export-dialog"/);
    assert.match(html, /data-testid="assembly-export-close"/);
    assert.match(html, />Close export</);
    assert.match(html, /Panel kit · 2 parts/);
    assert.match(html, /does not save the kit or download a file/);
    const closeAt = html.indexOf('data-testid="assembly-export-close"');
    const downloadAt = html.indexOf('data-testid="assembly-export-download"');
    assert.ok(closeAt > 0 && downloadAt > closeAt);
    assert.match(html.slice(Math.max(0, closeAt - 120), closeAt), /type="button"/);
    assert.match(html, />Download CSV</);
  });

  it("dismiss handlers do not download or commit", () => {
    const ui = read("src/components/assembly-sheets.tsx");
    assert.match(ui, /onClick=\{\(\) => onChoose\("close"\)\}/);
    assert.match(ui, /onClick=\{onDownload\}/);
    assert.match(ui, /flex justify-end/);
    const logic = read("src/components/assembly-import.tsx");
    const chooseAt = logic.indexOf("function choose");
    const choose = logic.slice(chooseAt, logic.indexOf("useEffect", chooseAt));
    assert.match(choose, /assemblyDialogAfter/);
    assert.match(choose, /setReport\(null\)/);
    assert.doesNotMatch(choose, /onDownload|onDone|commitAssemblyImport|previewAssemblyImport/);
    const keyAt = logic.indexOf("function onKey");
    const key = logic.slice(keyAt, logic.indexOf("window.addEventListener", keyAt));
    assert.match(key, /assemblyDialogFromKey/);
    assert.match(key, /setWhich\(null\)/);
    assert.doesNotMatch(key, /onDownload|onDone|commitAssemblyImport/);
    assert.match(logic, /commitLabel="Create assemblies"/);
    assert.match(logic, /onCommit=\{\(p\) => void prepare\(p\)\}/);
    assert.match(logic, /action="assembly\.import"/);
    const kits = read("src/routes/assemblies.tsx");
    assert.match(kits, /redirect\(\{ to: "\/material" \}\)/);
    assert.doesNotMatch(kits, /onClick=\{exportKit\}/);
  });
});
