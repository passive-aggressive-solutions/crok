/** Shared Account screen styles and formatters (CROK dark style). */

export const input = "h-9 rounded-md border border-border bg-bg px-2 text-sm text-fg placeholder:text-subtle focus:border-border-strong focus:outline-none";
export const btn = "h-9 rounded-md border border-border px-3 text-sm text-fg hover:bg-raised disabled:opacity-50";
export const btnPrimary = "h-9 rounded-md bg-primary px-3 text-sm font-medium text-primary-fg hover:opacity-90 disabled:opacity-50";
export const th = "py-2 pr-3 text-xs font-medium uppercase tracking-wide text-muted";
export const td = "py-2 pr-3 align-top";
export function usd(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}
export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
