/**
 * The estimate name, client, description, files, PM and notes block.
 * It starts open while the name or client is still blank, and closed once
 * both are entered. A person's own choice is remembered per estimate.
 */

export function estimateHeaderStorageKey(userId: string, number: string): string {
  const who = userId.trim() || "this-browser";
  return `crok-estimate-header:v1:${who}:${number.trim()}`;
}

/** Open while a key field is still empty. Name and client are the key fields. */
export function estimateHeaderStartsOpen(job: { name: string; client: string }): boolean {
  return !job.name.trim() || !job.client.trim();
}

/** One line for the rolled-up block: name, client, and PM when each is filled. */
export function estimateHeaderSummary(parts: { name: string; client: string; pmOwner: string }): string {
  return [parts.name, parts.client, parts.pmOwner]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" · ");
}

/** A stored toggle. Null means this estimate has no saved choice yet. */
export function readEstimateHeaderOpen(raw: string | null): boolean | null {
  if (raw === "open") return true;
  if (raw === "closed") return false;
  return null;
}
