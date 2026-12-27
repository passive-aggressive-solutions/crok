import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { sampleClearConfirm, sampleClearVisible } from "@/lib/catalog-sample";
import { clearSampleCatalog, sampleCatalogStatus } from "@/lib/parts";

/** Owner-only. Removes rows that came from the sample file. Shop parts stay. */
export function ClearSampleCatalog() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["sample-catalog"],
    queryFn: () => sampleCatalogStatus(),
  });
  const clear = useMutation({
    mutationFn: () => clearSampleCatalog(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sample-catalog"] });
      void qc.invalidateQueries({ queryKey: ["parts"] });
      void qc.invalidateQueries({ queryKey: ["assemblies"] });
      void qc.invalidateQueries({ queryKey: ["part-types"] });
    },
  });
  const info = q.data;
  if (!info || !sampleClearVisible(info)) return null;
  const bits = [
    info.parts ? `${info.parts} sample part${info.parts === 1 ? "" : "s"}` : "",
    info.assemblies ? `${info.assemblies} sample assembl${info.assemblies === 1 ? "y" : "ies"}` : "",
  ].filter(Boolean);
  const affected = info.affected ?? [];
  const confirmText = sampleClearConfirm(affected);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
      <p className="min-w-0 flex-1 text-muted">
        This catalog includes {bits.join(" and ")}. Clearing removes only those. Parts and assemblies your shop added stay.
        {affected.length
          ? ` ${affected.length} of your assemblies (${affected.join(", ")}) ${affected.length === 1 ? "uses" : "use"} sample parts. Those parts stay and are no longer marked as sample.`
          : ""}
      </p>
      <Button
        type="button"
        size="sm"
        variant="danger"
        disabled={clear.isPending}
        onClick={() => {
          if (window.confirm(confirmText)) {
            clear.mutate();
          }
        }}
      >
        {clear.isPending ? "Clearing…" : "Clear sample catalog"}
      </Button>
      {clear.isError ? (
        <p className="w-full text-sm text-danger" role="alert">
          {clear.error instanceof Error ? clear.error.message : "Could not clear the sample catalog"}
        </p>
      ) : null}
    </div>
  );
}
