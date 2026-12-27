import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { DEFAULT_PRICE_DRIFT_THRESHOLD } from "@/lib/catalog-editor";
import { listCatalogPriceDrift } from "@/lib/catalog-price-drift";
import { formatMoney } from "@/lib/money";

/** Items whose saved catalog price and sub-parts total differ. Nothing here writes a price. */
export function CatalogPriceDrift({ showCost }: { showCost: boolean }) {
  const [open, setOpen] = useState(false);
  const [threshold, setThreshold] = useState(String(DEFAULT_PRICE_DRIFT_THRESHOLD));
  const [q, setQ] = useState("");
  const limit = Number(threshold);
  const ready = Number.isFinite(limit) && limit >= 0;
  const report = useQuery({
    queryKey: ["catalog-price-drift", ready ? limit : DEFAULT_PRICE_DRIFT_THRESHOLD, q.trim()],
    queryFn: () =>
      listCatalogPriceDrift({
        data: { threshold: ready ? limit : DEFAULT_PRICE_DRIFT_THRESHOLD, q: q.trim() },
      }),
    enabled: open && showCost,
  });

  if (!showCost) return null;
  return (
    <div className="border-b border-border px-2 py-1" data-testid="price-vs-subparts-report">
      <button
        type="button"
        className="text-[10px] uppercase tracking-wide text-muted hover:text-fg"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? "Hide price vs sub-parts" : "Price vs sub-parts"}
      </button>
      {open ? (
        <div className="mt-1">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-muted">
              More than
              <Input
                className="h-7 w-24 text-xs"
                inputMode="decimal"
                aria-label="Price difference threshold"
                data-testid="price-drift-threshold"
                value={threshold}
                onChange={(event) => setThreshold(event.target.value)}
              />
            </label>
            <Input
              className="h-7 w-40 text-xs"
              placeholder="Filter parts"
              aria-label="Filter price differences"
              data-testid="price-drift-filter"
              value={q}
              onChange={(event) => setQ(event.target.value)}
            />
          </div>
          <p className="mt-1 text-[10px] text-muted">Catalog prices stay as saved.</p>
          <div className="mt-1 max-h-48 overflow-auto">
            {(report.data ?? []).length === 0 ? (
              <p className="text-xs text-muted">{report.isFetching ? "Checking prices…" : "No items over that difference."}</p>
            ) : (
              <ul>
                {(report.data ?? []).map((row) => (
                  <li key={row.id} className="grid grid-cols-[7rem_minmax(0,1fr)_5.5rem_5.5rem_5.5rem] gap-2 border-b border-border py-1 text-xs" data-testid="price-drift-row">
                    <span className="font-mono text-muted">{row.partNumber || "—"}</span>
                    <span className="break-words">{row.description}</span>
                    <span className="text-right font-mono tabular-nums">{formatMoney(row.unitCost)}</span>
                    <span className="text-right font-mono tabular-nums">{formatMoney(row.rollup)}</span>
                    <span className="text-right font-mono tabular-nums text-danger">{formatMoney(row.gap)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
