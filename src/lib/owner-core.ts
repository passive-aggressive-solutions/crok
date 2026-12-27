/** Pure owner helpers. No I/O so node --test can import it. */
export function pickOwners(emails: readonly (string | null | undefined)[]): string[] {
  return [...new Set(emails.map((e) => String(e ?? "").trim().toLowerCase()).filter((e) => e.includes("@")))];
}
