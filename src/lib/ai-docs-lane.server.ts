import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractLocalText, extractPdfText } from "@/lib/ai-extract";
import { scanBytes, scannerConfigured } from "@/lib/recruit-scan.server";

/** ClamAV, same contract as resumes. Unconfigured means the file is not indexed. */
export async function scanForIndex(bytes: Uint8Array, filename: string): Promise<"clean" | "infected" | "error" | "unconfigured"> {
  if (!scannerConfigured()) return "unconfigured";
  const result = await scanBytes(Buffer.from(bytes), filename);
  if (result === "clean" || result === "infected" || result === "error") return result;
  return "unconfigured";
}

async function ocrPdf(bytes: Uint8Array): Promise<string | null> {
  const bin = (process.env.AI_OCR_BIN || "").trim();
  if (!bin.startsWith("/") || bin.includes("..")) return null;
  const dir = await mkdtemp(join(tmpdir(), "crok-ocr-"));
  const input = join(dir, "in.pdf");
  const sidecar = join(dir, "out.txt");
  const output = join(dir, "out.pdf");
  try {
    await writeFile(input, bytes);
    const code = await new Promise<number>((resolve, reject) => {
      const child = spawn(bin, ["--skip-text", "--sidecar", sidecar, input, output], { stdio: "ignore" });
      child.on("error", reject);
      child.on("close", (status) => resolve(status ?? 1));
    });
    if (code !== 0) return null;
    return await readFile(sidecar, "utf8");
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Plain text and Office XML here. PDF uses the local text layer, then OCRmyPDF when AI_OCR_BIN is set. */
export async function extractForIndex(bytes: Uint8Array, filename: string): Promise<{ text: string; extractor: string; needsOcr: boolean }> {
  const name = filename.toLowerCase();
  if (name.endsWith(".pdf")) {
    const extracted = await extractPdfText(bytes);
    if (!extracted.needsOcr) return { text: extracted.text, extractor: "unpdf", needsOcr: false };
    const ocr = await ocrPdf(bytes);
    if (ocr?.trim()) return { text: ocr, extractor: "ocrmypdf", needsOcr: false };
    return { text: "", extractor: "unpdf", needsOcr: true };
  }
  const local = extractLocalText(filename, bytes);
  if (local) return { text: local.text, extractor: local.extractor, needsOcr: false };
  return { text: "", extractor: "", needsOcr: false };
}
