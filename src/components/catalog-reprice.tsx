import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { applyEstimateReprice, previewEstimateReprice } from "@/lib/catalog-reprice";
import type { CatalogRepriceLine } from "@/lib/catalog-editor";
import { formatMoney } from "@/lib/money";
import type { Job } from "@/lib/types";

/** Asks before a catalog price replaces the price on an estimate line. */
export function CatalogReprice({
  job,
  onSaved,
  onError,
}: {
  job: Job;
  onSaved: (job: Job) => void;
  onError: (message: string | null) => void;
}) {
  const [changes, setChanges] = useState<CatalogRepriceLine[] | null>(null);
  const preview = useMutation({
    mutationFn: () => previewEstimateReprice({ data: { ref: job.number } }),
    onSuccess: (rows) => {
      onError(null);
      setChanges(rows ?? []);
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not check catalog prices."),
  });
  const apply = useMutation({
    mutationFn: (lineIds: number[]) => applyEstimateReprice({ data: { ref: job.number, lineIds } }),
    onSuccess: (next) => {
      setChanges(null);
      onError(null);
      onSaved(next);
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not re-price lines."),
  });

  return (
    <div className="mt-2" data-testid="catalog-reprice">
      {changes == null ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-7"
          data-testid="catalog-reprice-open"
          disabled={preview.isPending}
          onClick={() => preview.mutate()}
        >
          {preview.isPending ? "Checking…" : "Re-price from catalog"}
        </Button>
      ) : (
        <div className="rounded-md border border-border p-2" data-testid="catalog-reprice-confirm">
          {changes.length === 0 ? (
            <p className="text-xs text-muted">No line prices would change.</p>
          ) : (
            <>
              <p className="text-xs">These lines would take the catalog price. Catalog prices stay as saved.</p>
              <ul className="mt-1 max-h-48 overflow-auto">
                {changes.map((line) => (
                  <li key={line.lineId} className="border-b border-border py-1 text-xs" data-testid="catalog-reprice-line">
                    <span className="font-mono text-muted">{line.partNumber || "—"}</span> {line.description}{" "}
                    <span className="font-mono tabular-nums">
                      {formatMoney(line.unitCost)} → {formatMoney(line.catalogCost)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {changes.length ? (
              <Button
                type="button"
                size="sm"
                className="h-7"
                data-testid="catalog-reprice-apply"
                disabled={apply.isPending}
                onClick={() => apply.mutate(changes.map((line) => line.lineId))}
              >
                {apply.isPending ? "Updating…" : "Update these lines"}
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="secondary" className="h-7" onClick={() => setChanges(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
