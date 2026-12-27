/** Match Open PM: round(n + 1e-9, 2) */
export function money(n: number): number {
  return Math.round(((Number(n) || 0) + 1e-9) * 100) / 100;
}

/** Two decimals for a person. The stored number is not rewritten. */
export function moneyInput(n: number): string {
  const value = Number(n);
  if (!Number.isFinite(value)) return "";
  return money(value).toFixed(2);
}

export function formatMoney(n: number): string {
  return money(n).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatPct(n: number): string {
  const p = money((Number(n) || 0) * 100);
  return `${p}%`;
}
