import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { listHourTypes, saveHourTypes } from "@/lib/hour-types";

type Draft = {
  id?: number;
  code?: string;
  label: string;
  sortOrder: number;
  active: boolean;
  adjustmentPct: string;
};

function fromServer(row: { id: number; code: string; label: string; sortOrder: number; active: boolean; adjustmentPct: number }): Draft {
  return {
    id: row.id,
    code: row.code,
    label: row.label,
    sortOrder: row.sortOrder,
    active: row.active,
    adjustmentPct: String(row.adjustmentPct ?? 0),
  };
}

export function HourTypeSettings() {
  const qc = useQueryClient();
  const typesQ = useQuery({ queryKey: ["hour-types"], queryFn: () => listHourTypes() });
  const [rows, setRows] = useState<Draft[]>([]);
  const [loaded, setLoaded] = useState("");
  const canEdit = typesQ.data?.canEdit === true;

  useEffect(() => {
    const next = (typesQ.data?.types ?? []).map(fromServer);
    setRows(next);
    setLoaded(JSON.stringify(next));
  }, [typesQ.data]);

  function move(index: number, delta: number) {
    const next = rows.slice();
    const swap = index + delta;
    if (swap < 0 || swap >= next.length) return;
    const [item] = next.splice(index, 1);
    next.splice(swap, 0, item!);
    setRows(next.map((row, i) => ({ ...row, sortOrder: i + 1 })));
  }

  const dirty = JSON.stringify(rows) !== loaded;
  const save = useMutation({
    mutationFn: () =>
      saveHourTypes({
        data: {
          types: rows.map((row) => ({
            id: row.id,
            code: row.code,
            label: row.label,
            sortOrder: row.sortOrder,
            active: row.active,
            adjustmentPct: Number(row.adjustmentPct) || 0,
          })),
        },
      }),
    onSuccess: (next) => {
      qc.setQueryData(["hour-types"], next);
    },
  });

  return (
    <section className="rounded-xl border border-border bg-surface p-4 sm:p-5" data-testid="hour-type-settings">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Hour types</p>
      <p className="mt-1 text-sm text-muted">
        Adjustment is a fraction. 0.10 is 10%. A line’s hours are hours × qty × (1 − adjustment). Dollar prices are not changed. Only an Owner or Admin can edit these.
      </p>
      {typesQ.isLoading ? <p className="mt-3 text-sm text-muted">Loading hour types…</p> : null}
      <ul className="mt-3 space-y-2">
        {rows.map((row, index) => (
          <li key={row.id ?? row.code ?? index} className="grid grid-cols-[minmax(0,1fr)_6rem_auto_auto] items-center gap-2">
            <Input
              aria-label={`Name for ${row.label}`}
              value={row.label}
              disabled={!canEdit}
              onChange={(event) => setRows(rows.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)))}
            />
            <Input
              aria-label={`Adjustment for ${row.label}`}
              inputMode="decimal"
              value={row.adjustmentPct}
              disabled={!canEdit}
              onChange={(event) => setRows(rows.map((item, i) => (i === index ? { ...item, adjustmentPct: event.target.value } : item)))}
            />
            <span className="flex gap-1">
              <button type="button" className="text-xs text-muted" disabled={!canEdit || index === 0} onClick={() => move(index, -1)} aria-label={`Move ${row.label} up`}>Up</button>
              <button type="button" className="text-xs text-muted" disabled={!canEdit || index === rows.length - 1} onClick={() => move(index, 1)} aria-label={`Move ${row.label} down`}>Down</button>
            </span>
            <label className="flex items-center gap-1 text-xs text-muted">
              <input
                type="checkbox"
                checked={row.active}
                disabled={!canEdit}
                onChange={(event) => setRows(rows.map((item, i) => (i === index ? { ...item, active: event.target.checked } : item)))}
              />
              On
            </label>
          </li>
        ))}
      </ul>
      {canEdit ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant={dirty ? "primary" : "secondary"}
            disabled={!dirty || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? "Saving…" : "Save hour types"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              setRows([
                ...rows,
                { label: "New hours", sortOrder: rows.length + 1, active: true, adjustmentPct: "0" },
              ])
            }
          >
            Add hour type
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted">You can view hour types. An Owner or Admin can rename, reorder, turn one off, or add one.</p>
      )}
      {save.isError ? <p className="mt-2 text-xs text-danger">{save.error instanceof Error ? save.error.message : "Could not save hour types"}</p> : null}
    </section>
  );
}
