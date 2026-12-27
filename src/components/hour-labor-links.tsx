import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationStatus } from "@/components/save/save-status";
import { Select } from "@/components/ui/input";
import { listHourLaborLinks, setHourLaborLink, type HourLaborLink } from "@/lib/hour-labor";
import { laborLinkTypes } from "@/lib/hour-labor-core";
import { formatMoney } from "@/lib/money";
import type { TabItem } from "@/lib/types";

/**
 * Hour types plus Inhouse management and Field management, each pointed at one
 * labor line. Field management is not the SU/DB hour type. One dropdown saves
 * on change. Shown on Lists / Labor only.
 */
export function HourLaborLinks({
  canEdit,
  items,
  itemsReady,
}: {
  canEdit: boolean;
  items: TabItem[];
  itemsReady: boolean;
}) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<Record<string, number | null>>({});
  const linksQ = useQuery({
    queryKey: ["hour-labor-links"],
    queryFn: () => listHourLaborLinks(),
  });
  const links = linksQ.data ?? laborLinkTypes().map((type) => ({ code: type.code, label: type.label, tabItemId: null }));
  useEffect(() => {
    if (!linksQ.data) return;
    setPicked((current) => {
      const next = { ...current };
      for (const link of linksQ.data ?? []) {
        if (link.code in next && next[link.code] === link.tabItemId) delete next[link.code];
      }
      return next;
    });
  }, [linksQ.data]);
  const save = useMutation({
    mutationFn: (input: { code: HourLaborLink["code"]; tabItemId: number | null }) => setHourLaborLink({ data: input }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["hour-labor-links"] });
      void qc.invalidateQueries({ queryKey: ["job"] });
    },
  });

  return (
    <section className="mt-3 rounded-xl border border-border bg-surface px-3 py-2" data-testid="hour-labor-links">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Hour rates</h2>
        <MutationStatus
          pending={save.isPending}
          error={save.isError}
          success={save.isSuccess}
          onRetry={() => save.variables && save.mutate(save.variables)}
          testId="hour-labor-saved"
        />
      </div>
      <p className="mt-1 text-xs text-muted">
        Pick a labor line for each hour type, and for Inhouse management and Field management. A draft uses that
        line&apos;s unit cost. EN, SH, and SU/DB keep the imported estimating rate until they are linked. Management
        does not. Field hours stay on SU/DB. A submitted or accepted estimate keeps the rates it had.
      </p>
      {linksQ.isLoading ? <p className="mt-2 text-xs text-muted">Loading hour rates…</p> : null}
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 md:grid-cols-4">
        {links.map((link) => {
          const tabItemId = link.code in picked ? picked[link.code] : link.tabItemId;
          const item = tabItemId == null ? undefined : items.find((row) => row.id === tabItemId);
          const missing = itemsReady && tabItemId != null && !item;
          const value = tabItemId == null ? "" : String(tabItemId);
          return (
            <label key={link.code} className="min-w-0 text-xs">
              <span className="flex items-baseline justify-between gap-2">
                <span className="font-medium text-fg">{link.label}</span>
                <span className={missing ? "text-[11px] text-danger" : "font-mono text-[11px] tabular-nums text-muted"}>
                  {missing ? "Removed" : item ? formatMoney(item.unitCost) : "—"}
                </span>
              </span>
              <Select
                className="mt-0.5 h-8 px-2 text-xs"
                aria-label={`${link.label} labor line`}
                data-testid={`hour-labor-${link.code}`}
                value={value}
                disabled={!canEdit}
                onChange={(e) => {
                  const next = e.target.value;
                  const chosen = next ? Number(next) : null;
                  if (chosen === tabItemId) return;
                  setPicked((current) => ({ ...current, [link.code]: chosen }));
                  save.mutate({ code: link.code, tabItemId: chosen });
                }}
              >
                <option value="">Not linked</option>
                {missing ? (
                  <option value={value}>Removed</option>
                ) : null}
                {items.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name} · {formatMoney(row.unitCost)}
                  </option>
                ))}
              </Select>
            </label>
          );
        })}
      </div>
      {save.isError ? (
        <p className="mt-1 text-xs text-danger">{save.error instanceof Error ? save.error.message : "Could not save"}</p>
      ) : null}
    </section>
  );
}
