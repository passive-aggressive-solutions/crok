import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Input, Label } from "@/components/ui/input";
import { myAccess } from "@/lib/access";
import {
  ESTIMATE_NUMBER_FORWARD,
  ESTIMATE_NUMBER_PREFIX_MAX,
  ESTIMATE_NUMBER_READ_ONLY,
  ESTIMATE_NUMBER_SEP_MAX,
  ESTIMATE_NUMBER_WIDTH_MAX,
  canEditEstimateNumbers,
  estimateYear,
  formatEstimateNumber,
  normalizeEstimateNumberDraft,
  type EstimateNumberDraft,
} from "@/lib/estimate-number-core";
import {
  getEstimateNumberFormat,
  getJobNumberFormat,
  setEstimateNumberFormat,
  setJobNumberFormat,
  type NumberKind,
} from "@/lib/estimate-number";

function snap(v: EstimateNumberDraft): string {
  return [v.prefix, v.padWidth, Number(v.yearSuffix), Number(v.yearFirst), v.yearSep, v.nextSeq].join("\n");
}

/**
 * Owner and admin choose the next number. Estimates and jobs each keep their
 * own counter. The preview follows the fields. The counter cannot move backward.
 * Job numbering lives on Jobs → Settings. Estimate numbering stays here.
 */
export function EstimateNumberSettings({ kind = "estimate" }: { kind?: NumberKind }) {
  const job = kind === "job";
  return (
    <section className={job ? "w-full" : "mt-6 w-full max-w-4xl"} data-help={job ? "job-number" : "po-number"} data-testid={job ? "job-number-settings" : "estimate-number-settings"}>
      <div className="rounded-xl border border-border bg-surface p-4 sm:p-5">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Number format</p>
        <p className="mt-1 text-sm text-muted">
          {job
            ? "The next job uses this format. A prefix is optional, so a job can be 2026-0084 or 0084-2026. Jobs that already have a number keep it."
            : "The next estimate uses this format. Estimates that already have a number keep it. Job numbers are set under Jobs, Settings."}
        </p>
        <NumberFormatForm key={kind} kind={kind} />
      </div>
    </section>
  );
}

function NumberFormatForm({ kind }: { kind: NumberKind }) {
  const qc = useQueryClient();
  const accessQ = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const formatQ = useQuery({
    queryKey: ["number-format", kind],
    queryFn: () => (kind === "job" ? getJobNumberFormat() : getEstimateNumberFormat()),
  });
  const canEdit = accessQ.data ? canEditEstimateNumbers(accessQ.data) : false;
  const [prefix, setPrefix] = useState("");
  const [width, setWidth] = useState("6");
  const [yearOn, setYearOn] = useState(true);
  const [yearPlace, setYearPlace] = useState<"after" | "before">("after");
  const [yearSep, setYearSep] = useState("-");
  const [nextSeq, setNextSeq] = useState("1");
  const [saved, setSaved] = useState<EstimateNumberDraft | null>(null);
  const hydrated = useRef(false);
  const noun = kind === "job" ? "job" : "estimate";

  useEffect(() => {
    const row = formatQ.data;
    if (!row || hydrated.current) return;
    hydrated.current = true;
    setPrefix(row.prefix);
    setWidth(String(row.padWidth));
    setYearOn(row.yearSuffix || row.yearFirst);
    setYearPlace(row.yearFirst ? "before" : "after");
    setYearSep(row.yearSep);
    setNextSeq(String(row.nextSeq));
    setSaved(row);
  }, [formatQ.data]);

  const draft = normalizeEstimateNumberDraft({
    prefix,
    padWidth: Number(width),
    yearSuffix: yearOn && yearPlace === "after",
    yearFirst: yearOn && yearPlace === "before",
    yearSep,
    nextSeq: Number(nextSeq),
  });
  const loaded = saved?.nextSeq ?? 1;
  const typedNext = draft.ok ? draft.value.nextSeq : Number.NaN;
  const backward = Number.isInteger(typedNext) && typedNext < loaded;
  const preview = draft.ok ? formatEstimateNumber(draft.value, draft.value.nextSeq, estimateYear()) : "";
  const dirty = Boolean(saved) && draft.ok && snap(draft.value) !== snap(saved!);
  const formError = !draft.ok ? draft.error : backward ? ESTIMATE_NUMBER_FORWARD : null;

  const save = useMutation({
    mutationFn: async () => {
      if (!draft.ok || !saved) throw new Error(formError || "Check the number format.");
      if (draft.value.nextSeq < saved.nextSeq) throw new Error(ESTIMATE_NUMBER_FORWARD);
      const payload = { data: { ...draft.value, baselineSeq: saved.nextSeq } };
      return kind === "job" ? setJobNumberFormat(payload) : setEstimateNumberFormat(payload);
    },
    onSuccess: (row) => {
      setSaved(row);
      setPrefix(row.prefix);
      setWidth(String(row.padWidth));
      setYearOn(row.yearSuffix || row.yearFirst);
      setYearPlace(row.yearFirst ? "before" : "after");
      setYearSep(row.yearSep);
      setNextSeq(String(row.nextSeq));
      qc.setQueryData(["number-format", kind], row);
    },
  });

  function discard() {
    if (!saved) return;
    setPrefix(saved.prefix);
    setWidth(String(saved.padWidth));
    setYearOn(saved.yearSuffix || saved.yearFirst);
    setYearPlace(saved.yearFirst ? "before" : "after");
    setYearSep(saved.yearSep);
    setNextSeq(String(saved.nextSeq));
    save.reset();
  }

  const serverError = save.isError ? (save.error instanceof Error ? save.error.message : "Save failed") : null;
  const id = (name: string) => `${kind}-${name}`;

  return (
    <form
      id={`${kind}-number-format`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!canEdit || !dirty || formError || save.isPending) return;
        save.mutate();
      }}
    >
      {formatQ.isLoading || accessQ.isLoading ? (
        <p className="mt-4 text-sm text-muted">Loading…</p>
      ) : (
        <>
          <fieldset disabled={!canEdit} className="mt-4 min-w-0 border-0 p-0 disabled:opacity-80">
            <div className="number-format-fields">
              <div className="number-format-field">
                <Label htmlFor={id("prefix")}>Prefix (optional)</Label>
                <Input
                  id={id("prefix")}
                  className="number-format-input number-format-input-prefix"
                  value={prefix}
                  maxLength={ESTIMATE_NUMBER_PREFIX_MAX}
                  placeholder={kind === "job" ? "" : "E-"}
                  autoComplete="off"
                  onChange={(e) => setPrefix(e.target.value)}
                />
                <p className="mt-1 text-xs text-muted">
                  {kind === "job"
                    ? "Leave it blank for 2026-0084 or 0084-2026. A prefix such as J- is allowed too."
                    : "E-, H-, or leave it blank."}
                </p>
              </div>
              <div className="number-format-field">
                <Label htmlFor={id("width")}>Digits</Label>
                <Input
                  id={id("width")}
                  className="number-format-input number-format-input-digits"
                  type="number"
                  min={1}
                  max={ESTIMATE_NUMBER_WIDTH_MAX}
                  step={1}
                  inputMode="numeric"
                  value={width}
                  onChange={(e) => setWidth(e.target.value)}
                />
                <p className="mt-1 text-xs text-muted">4 shows 0010. A longer number is not cut off.</p>
              </div>
              <div className="number-format-field">
                <Label htmlFor={id("sep")}>Year separator</Label>
                <Input
                  id={id("sep")}
                  className="number-format-input number-format-input-sep"
                  value={yearSep}
                  maxLength={ESTIMATE_NUMBER_SEP_MAX}
                  placeholder="-"
                  disabled={!yearOn}
                  autoComplete="off"
                  onChange={(e) => setYearSep(e.target.value)}
                />
              </div>
              <div className="number-format-field">
                <Label htmlFor={id("next")}>Next number</Label>
                <Input
                  id={id("next")}
                  className="number-format-input number-format-input-next"
                  type="number"
                  min={loaded}
                  step={1}
                  inputMode="numeric"
                  value={nextSeq}
                  onChange={(e) => setNextSeq(e.target.value)}
                />
                <p className="mt-1 text-xs text-muted">It can move forward. It cannot go back.</p>
              </div>
            </div>
            <div className="mt-4">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={yearOn}
                  onChange={(e) => setYearOn(e.target.checked)}
                  className="size-6 shrink-0 accent-primary"
                />
                Add the year
              </label>
            </div>
            <div className="mt-4" role="radiogroup" aria-label="Year position">
              <p className="text-sm text-fg">Year position</p>
              <div className="mt-2 flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={id("year-place")}
                    checked={yearPlace === "after"}
                    disabled={!yearOn}
                    onChange={() => setYearPlace("after")}
                    className="size-6 shrink-0 accent-primary"
                  />
                  After the number
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={id("year-place")}
                    checked={yearPlace === "before"}
                    disabled={!yearOn}
                    onChange={() => setYearPlace("before")}
                    className="size-6 shrink-0 accent-primary"
                  />
                  Before the number
                </label>
              </div>
            </div>
          </fieldset>
          <div className="number-format-preview mt-4 rounded-lg border border-border bg-bg px-3 py-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Next {noun}</p>
            <p className="mt-1 font-mono text-lg tracking-wide text-fg" data-testid={kind === "job" ? "job-number-preview" : "estimate-number-preview"} aria-live="polite">
              {preview || "—"}
            </p>
          </div>
          {canEdit ? (
            <StickySaveBar
              edge="inline"
              shortcut={false}
              dirty={dirty}
              valid={!formError}
              pending={save.isPending}
              saveLabel="Save number format"
              error={formError || serverError}
              onSave={() => save.mutate()}
              onDiscard={discard}
            />
          ) : (
            <p className="mt-4 text-sm text-muted">{ESTIMATE_NUMBER_READ_ONLY}</p>
          )}
        </>
      )}
    </form>
  );
}
