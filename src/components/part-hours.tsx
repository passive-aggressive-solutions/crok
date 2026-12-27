import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { displayHours } from "@/lib/catalog-editor";
import { partHourView, savePartHours } from "@/lib/hour-types";

const PINNED_HOURS = new Set(["eng", "shop"]);

export function PartHours({ partId, disabled }: { partId: number; disabled?: boolean }) {
  const qc = useQueryClient();
  const viewQ = useQuery({
    queryKey: ["part-hours", partId],
    queryFn: () => partHourView({ data: { id: partId } }),
  });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState("");
  const view = viewQ.data;
  const members = view?.members ?? 0;

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const type of view?.types ?? []) next[type.code] = displayHours(type.hours);
    setDraft(next);
    setLoaded(JSON.stringify(next));
  }, [view]);

  const dirty = JSON.stringify(draft) !== loaded && members === 0;
  const save = useMutation({
    mutationFn: () =>
      savePartHours({
        data: {
          id: partId,
          laborHours: Number(draft.shop) || 0,
          values: Object.entries(draft).map(([code, hours]) => ({ code, hours: Number(hours) || 0 })),
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["part-hours", partId] });
      void qc.invalidateQueries({ queryKey: ["parts"] });
    },
  });

  if (!view) return null;
  const active = view.types.filter((type) => type.active);
  const inline = active.filter((type) => type.inline || PINNED_HOURS.has(type.code));
  const shown = open ? active : inline;

  return (
    <div className="mt-1.5 rounded-md border border-border bg-bg px-2 py-1.5" data-testid="part-hours">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Hours</p>
        {shown.map((type) => {
          const rolled = members > 0;
          const value = rolled ? displayHours(type.rollup ?? 0) : (draft[type.code] ?? "");
          return (
            <span key={type.code} className="inline-flex items-baseline gap-1">
              <span className="text-[10px] uppercase tracking-wide text-muted">{type.label}</span>
              {rolled || disabled ? (
                <span className="font-mono text-xs tabular-nums leading-none" data-testid={`hour-${type.code}`}>
                  {value}
                  {rolled ? <span className="ml-1 text-[10px] text-muted">rolled up</span> : null}
                </span>
              ) : (
                <Input
                  className="h-7 w-[5.5rem] text-xs"
                  inputMode="decimal"
                  aria-label={type.label}
                  data-testid={`hour-${type.code}`}
                  value={value}
                  onChange={(event) => setDraft({ ...draft, [type.code]: event.target.value })}
                />
              )}
            </span>
          );
        })}
        <button type="button" className="text-[10px] uppercase tracking-wide text-muted hover:text-fg" aria-expanded={open} data-testid="all-hour-types" onClick={() => setOpen((value) => !value)}>
          {open ? "Fewer hours" : "All hour types"}
        </button>
        {!members && !disabled && dirty ? (
          <Button type="button" size="sm" className="h-7" variant="primary" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save hours"}
          </Button>
        ) : null}
      </div>
      {save.isError ? <p className="mt-1 text-xs text-danger">{save.error instanceof Error ? save.error.message : "Could not save hours"}</p> : null}
    </div>
  );
}
