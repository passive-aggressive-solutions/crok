#!/usr/bin/env node
/**
 * Rebuild the synthetic parity reference (local machine only, never in CI):
 *
 *   node --experimental-strip-types scripts/parity-recalc.mjs
 *
 * 1. Generates the fully synthetic workbook from its seed (src/lib/parity/synthetic-parity-workbook.ts).
 * 2. Has LibreOffice (headless, local) recalculate every formula.
 * 3. Stores the recalculated copy and the totals it computed under src/lib/parity/fixtures/.
 *
 * Only generated data goes in. No shop workbook is read, and nothing is sent anywhere.
 * src/lib/parity/workbook-parity.test.ts runs the CROK import on the stored copy in CI.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PARITY_ASSEMBLY_CSV,
  PARITY_ASSEMBLY_FILE,
  paritySpec,
  parityWorkbookUncalculated,
} from "../src/lib/parity/synthetic-parity-workbook.ts";
import { parityCsv, parityRowsFromBook } from "../src/lib/parity/workbook-parity-core.ts";
import { readEstimatingFile } from "../src/lib/estimating-workbook-read.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = join(root, "src/lib/parity/fixtures");

/**
 * LibreOffice recalculates on load and saves; returns the recalculated bytes.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function recalcWithLibreOffice(bytes) {
  const work = mkdtempSync(join(tmpdir(), "crok-parity-"));
  try {
    const input = join(work, PARITY_ASSEMBLY_FILE);
    writeFileSync(input, bytes);
    execFileSync(
      process.env.CROK_SOFFICE || "soffice",
      [
        "--headless",
        "--norestore",
        `-env:UserInstallation=file://${join(work, "profile")}`,
        "--convert-to",
        "xlsx:Calc MS Excel 2007 XML",
        "--outdir",
        join(work, "out"),
        input,
      ],
      { stdio: "ignore", timeout: 180_000 },
    );
    return new Uint8Array(readFileSync(join(work, "out", PARITY_ASSEMBLY_FILE)));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const spec = paritySpec();
  const calculated = recalcWithLibreOffice(parityWorkbookUncalculated(spec));
  const book = await readEstimatingFile(calculated, "xlsx");
  const rows = parityRowsFromBook(book, spec);
  writeFileSync(join(fixtures, PARITY_ASSEMBLY_FILE), calculated);
  writeFileSync(join(fixtures, PARITY_ASSEMBLY_CSV), parityCsv(rows));
  console.log(`parity: ${rows.length} synthetic assemblies recalculated and stored in src/lib/parity/fixtures`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`parity: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
