/**
 * Rebuild an estimating model from the sealed extract's gzip.
 * Runs in a worker so gunzip, JSON.parse, and buildEstimate stay off the request thread.
 */
import { gunzipSync } from "node:zlib";
import {
  buildEstimate,
  normalizeCatalogs,
  normalizePart,
  partKey,
  reviewFromModel,
  suggestMapping,
  type EstimateModel,
  type EstimatingMapping,
  type EstimatingReview,
  type ExistingPart,
} from "./estimating-workbook-core.ts";
import { bookFromExtract } from "./estimating-workbook-extract.ts";

function mappingIsSet(mapping: EstimatingMapping): boolean {
  return (
    mapping.preferredSheet != null ||
    mapping.fallbackSheet != null ||
    mapping.summarySheet != null ||
    mapping.ratesSheet != null ||
    mapping.customerSheet != null ||
    normalizeCatalogs(mapping.catalogs).some((slot) => slot.sheet != null)
  );
}

/** Same by-key order as the import's part index: first row for each key wins. */
export function indexPartsForEstimate(parts: readonly ExistingPart[], chars: readonly string[]): ExistingPart[] {
  const byKey = new Map<string, ExistingPart>();
  for (const part of parts) {
    const key = partKey(normalizePart(part.partNumber, chars));
    if (key && !byKey.has(key)) byKey.set(key, part);
  }
  return [...byKey.values()];
}

export function modelFromExtractGzip(
  gz: Uint8Array,
  mapping: EstimatingMapping,
  parts: readonly ExistingPart[],
): { model: EstimateModel; review: EstimatingReview } {
  const json: unknown = JSON.parse(gunzipSync(Buffer.from(gz)).toString("utf8"));
  const book = bookFromExtract(json);
  const stored = { ...mapping, catalogs: normalizeCatalogs(mapping.catalogs) };
  const chosen = mappingIsSet(stored) ? stored : suggestMapping(book);
  const probe = buildEstimate(book, chosen, []);
  const existing = indexPartsForEstimate(parts, probe.substitutes);
  const model = buildEstimate(book, mappingIsSet(stored) ? stored : probe.mapping, existing);
  book.sheets.length = 0;
  return { model, review: reviewFromModel(model) };
}
