import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Input } from "@/components/ui/input";
import { ESTIMATE_SETUP_READ_ONLY } from "@/lib/estimate-setup-core";
import { parsePercentInput, percentInputOf } from "@/lib/cost-hours-core";
import { getPmHourDefaults, setPmHourDefaults } from "@/lib/pm-hour-defaults";

function snap(inhouse: string, field: string): string {
  return `${inhouse}\n${field}`;
}

/**
 * Company Added PM percents. A draft hours row that follows the company
 * uses these on the next load. Submitted, accepted, and job copies do not.
 */
export function PmHourDefaults({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const defaultsQ = useQuery({
    queryKey: ["pm-hour-defaults"],
    queryFn: () => getPmHourDefaults(),
  });
  const [inhouse, setInhouse] = useState("10");
  const [field, setField] = useState("15");
  const [baseline, setBaseline] = useState(snap("10", "15"));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!defaultsQ.data) return;
    const nextInhouse = percentInputOf(defaultsQ.data.inhousePct);
    const nextField = percentInputOf(defaultsQ.data.fieldPct);
    setInhouse(nextInhouse);
    setField(nextField);
    setBaseline(snap(nextInhouse, nextField));
  }, [defaultsQ.data]);
  const inhousePct = parsePercentInput(inhouse);
  const fieldPct = parsePercentInput(field);
  const valid = inhousePct != null && fieldPct != null;
  const dirty = snap(inhouse, field) !== baseline;
  const save = useMutation({
    mutationFn: () => {
      if (inhousePct == null || fieldPct == null) throw new Error("Percent is 0 to 100.");
      return setPmHourDefaults({ data: { inhousePct, fieldPct } });
    },
    onSuccess: (saved) => {
      setError(null);
      const nextInhouse = percentInputOf(saved.inhousePct);
      const nextField = percentInputOf(saved.fieldPct);
      setInhouse(nextInhouse);
      setField(nextField);
      setBaseline(snap(nextInhouse, nextField));
      void qc.invalidateQueries({ queryKey: ["pm-hour-defaults"] });
      void qc.invalidateQueries({ queryKey: ["job"] });
    },
    onError: (err) =>
      setError(err instanceof Error ? err.message : "Could not save those percents"),
  });
  return (
    <section
      className="rounded-xl border border-border bg-surface p-4 sm:p-5"
      data-testid="pm-hour-defaults"
    >
      <h2 className="text-sm font-semibold">Rates</h2>
      <p className="settings-note mt-1 text-sm text-muted">
        Added PM Inhouse is a percent of ENG and ENG OT hours. Sunday ENG OT is not included. Added
        PM Field is a percent of SU/DB and SU/DB OT hours. 10 is 10%. A draft estimate uses these
        when an hours row is on Auto and still follows the company percent. A submitted, accepted,
        won, or job copy keeps the hours it already had.
      </p>
      {defaultsQ.isLoading ? <p className="mt-3 text-sm text-muted">Loading rates…</p> : null}
      <div className="pm-rate-row">
        <fieldset
          disabled={!canEdit || defaultsQ.isLoading}
          className="pm-rate-fields disabled:opacity-80"
        >
          <label className="pm-rate-field text-sm">
            <span className="font-medium">Added PM Inhouse</span>
            <span className="pm-rate-control">
              <Input
                className="pm-rate-input"
                aria-label="Added PM Inhouse"
                inputMode="decimal"
                data-testid="pm-inhouse-pct"
                value={inhouse}
                onChange={(event) => setInhouse(event.target.value)}
              />
              <span className="pm-rate-suffix" aria-hidden="true">
                %
              </span>
            </span>
          </label>
          <label className="pm-rate-field text-sm">
            <span className="font-medium">Added PM Field</span>
            <span className="pm-rate-control">
              <Input
                className="pm-rate-input"
                aria-label="Added PM Field"
                inputMode="decimal"
                data-testid="pm-field-pct"
                value={field}
                onChange={(event) => setField(event.target.value)}
              />
              <span className="pm-rate-suffix" aria-hidden="true">
                %
              </span>
            </span>
          </label>
        </fieldset>
        {canEdit ? (
          <StickySaveBar
            home="local"
            edge="inline"
            className="pm-rate-save"
            dirty={dirty}
            pending={save.isPending}
            valid={valid}
            error={error}
            onSave={() => save.mutate()}
            onDiscard={() => {
              const [savedInhouse, savedField] = baseline.split("\n");
              setInhouse(savedInhouse ?? "10");
              setField(savedField ?? "15");
              setError(null);
            }}
          />
        ) : null}
      </div>
      {canEdit ? null : <p className="mt-3 text-sm text-muted">{ESTIMATE_SETUP_READ_ONLY}</p>}
    </section>
  );
}
