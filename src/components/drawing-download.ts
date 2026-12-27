/**
 * Save a vault file under the name from Content-Disposition.
 * The browser download attribute uses that header, not the upload's original name.
 */
import { filenameFromDisposition, vaultDownloadPath } from "@/lib/engineering/checkout-name";
import { PREVIEW_MESSAGE } from "@/lib/engineering/preview-limits";

function downloadFailure(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > 180 || /<html|<!doctype/i.test(text)) return PREVIEW_MESSAGE.missing_file;
  if (/not on the volume|not found/i.test(clean)) return PREVIEW_MESSAGE.missing_file;
  return clean;
}

export async function saveVaultDownload(drawingId: string, revisionId: string, plot: boolean): Promise<void> {
  if (!drawingId.trim() || !revisionId.trim()) throw new Error(PREVIEW_MESSAGE.missing_file);
  const res = await fetch(vaultDownloadPath(drawingId, revisionId, plot), { credentials: "same-origin" });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(downloadFailure(text));
  }
  const name = filenameFromDisposition(res.headers.get("content-disposition") || "") || "vault-file";
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
