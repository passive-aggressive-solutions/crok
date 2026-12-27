import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { JobCardToggle, estimateDetailRowClass } from "@/components/job-card-toggle";
import { RevealMoney } from "@/components/reveal";
import { SaveStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { deleteEstimateCostRow, saveEstimateCostFlags, saveEstimateCostRow } from "@/lib/cost-blocks";
import { cn } from "@/lib/cn";
import {
  COST_BLOCK_LABEL,
  COST_CATEGORIES,
  COST_CATEGORY_LABEL,
  costChoiceKey,
  costRateChoices,
  defaultHourChoiceKey,
  emptyCostBlocks,
  type CostBlockKind,
  type CostCategory,
  type CostRateChoice,
  type PricedCostBlock,
  type PricedCostRow,
} from "@/lib/cost-blocks-core";
import {
  DEFAULT_PM_HOUR_DEFAULTS,
  HOUR_BASIS_GROUPS,
  autoHours,
  autoHoursAfterRate,
  autoHoursPrefill,
  autoHoursSentence,
  basisHoursOf,
  companyPmPct,
  costEditorCanLeave,
  costRowEditorCommand,
  defaultPmPctKey,
  formatDisplayHours,
  hourBasisOf,
  laborHourTotalsOf,
  parsePercentInput,
  percentInputOf,
  type CostEditorAction,
  type HourBasisId,
  type LaborHourTotals,
  type PmHourDefaults,
} from "@/lib/cost-hours-core";
import { ZERO_MANAGEMENT_RATES } from "@/lib/management-core";
import { formatMoney } from "@/lib/money";
import { ZERO_HOUR_RATES } from "@/lib/parts-labor";
import type { Job } from "@/lib/types";

type Draft = {
  id: number | null;
  rowKind: "hours" | "fixed";
  description: string;
  source: string;
  hours: string;
  category: CostCategory;
  amount: string;
  multiplier: string;
  bmPct: string;
  hoursMode: "manual" | "auto";
  hoursPct: string;
  hoursBasis: HourBasisId;
  hoursPctFollows: boolean;
};

function hourSource(kind: CostBlockKind, choices: CostRateChoice[]): string {
  const preferred = defaultHourChoiceKey(kind);
  if (choices.some((choice) => choice.key === preferred)) return preferred;
  return choices[0]?.key ?? "";
}

function blankDraft(rowKind: "hours" | "fixed", source: string, kind: CostBlockKind, company: PmHourDefaults): Draft {
  const prefill = autoHoursPrefill({ hourCode: null, kind, company });
  return {
    id: null,
    rowKind,
    description: "",
    source,
    hours: "",
    category: "labor",
    amount: "",
    multiplier: "1",
    bmPct: "0",
    hoursMode: "manual",
    hoursPct: prefill.percentText,
    hoursBasis: prefill.basis,
    hoursPctFollows: true,
  };
}

function draftFromRow(row: PricedCostRow, kind: CostBlockKind, company: PmHourDefaults): Draft {
  const prefill = autoHoursPrefill({ hourCode: row.hourCode, kind, company });
  const auto = row.hoursMode === "auto";
  return {
    id: row.id,
    rowKind: row.rowKind,
    description: row.description,
    source: costChoiceKey(row),
    hours: row.rowKind === "hours" ? String(row.hours) : "",
    category: row.pricedCategory,
    amount: row.rowKind === "fixed" ? String(row.amount) : "",
    multiplier: String(row.multiplier),
    bmPct: String(row.bmPct),
    hoursMode: auto ? "auto" : "manual",
    hoursPct: auto && row.hoursPct != null ? percentInputOf(row.hoursPct) : prefill.percentText,
    hoursBasis: hourBasisOf(row.hoursBasis) ?? prefill.basis,
    hoursPctFollows: auto && row.hoursPctFollows === true,
  };
}

function choiceHourCode(source: string, choices: CostRateChoice[]): string | null {
  return choices.find((choice) => choice.key === source)?.hourCode ?? null;
}

function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function countText(value: number): string {
  if (!Number.isFinite(value)) return "";
  return String(Math.round(value * 100) / 100);
}

/** Project costs and Field costs. Use and Spread save on change. A row saves with the bar. */
export function EstimateCostBlocks({
  job,
  locked,
  onSaved,
  kind,
  panel = false,
}: {
  job: Job;
  locked: boolean;
  onSaved: (job: Job) => void;
  /** One block, for its own estimate tab. Omit to show both. */
  kind?: CostBlockKind;
  /** Show the fields. The estimate tab is the heading. */
  panel?: boolean;
}) {
  const blocks = job.costBlocks ?? emptyCostBlocks();
  const choices = job.costRateChoices?.length
    ? job.costRateChoices
    : costRateChoices({
        frozen: false,
        hourRates: job.hourRates ?? ZERO_HOUR_RATES,
        management: job.managementRates ?? ZERO_MANAGEMENT_RATES,
        laborItems: [],
        links: [],
      });
  const kinds = kind ? [kind] : (["project", "field"] as const);
  return (
    <div className="space-y-2" data-testid={kind ? `${kind}-costs-panel` : "estimate-cost-blocks"}>
      {kinds.map((id) => (
        <CostBlockPanel key={id} kind={id} block={blocks[id]} job={job} choices={choices} locked={locked} onSaved={onSaved} panel={panel} />
      ))}
    </div>
  );
}

function CostBlockPanel({
  kind,
  block,
  job,
  choices,
  locked,
  onSaved,
  panel = false,
}: {
  kind: CostBlockKind;
  block: PricedCostBlock;
  job: Job;
  choices: CostRateChoice[];
  locked: boolean;
  onSaved: (job: Job) => void;
  panel?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(block.enabled);
  const [spread, setSpread] = useState(block.spread);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseline, setBaseline] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setEnabled(block.enabled);
    setSpread(block.spread);
  }, [block.enabled, block.spread]);
  const flags = `${enabled}:${spread}`;
  const flagSave = useAutoSave({
    value: flags,
    saved: `${block.enabled}:${block.spread}`,
    mode: "instant",
    enabled: !locked,
    onSave: async (next) => {
      const [useOn, spreadOn] = next.split(":");
      const saved = await saveEstimateCostFlags({
        data: { ref: job.number, kind, enabled: useOn === "true", spread: spreadOn === "true" },
      });
      onSaved(saved);
    },
  });
  const company = job.pmHourDefaults ?? DEFAULT_PM_HOUR_DEFAULTS;
  const laborHours = laborHourTotalsOf(job.items ?? []);
  const saveRow = useMutation({
    mutationFn: (next: Draft) => {
      const picked = choices.find((choice) => choice.key === next.source);
      const auto = next.rowKind === "hours" && next.hoursMode === "auto";
      return saveEstimateCostRow({
        data: {
          ref: job.number,
          kind,
          id: next.id ?? undefined,
          rowKind: next.rowKind,
          description: next.description,
          hourCode: next.rowKind === "hours" ? picked?.hourCode ?? null : null,
          tabItemId: next.rowKind === "hours" ? picked?.tabItemId ?? null : null,
          hours: Number(next.hours) || 0,
          category: next.rowKind === "fixed" ? next.category : null,
          amount: Number(next.amount) || 0,
          multiplier: Number(next.multiplier) || 0,
          bmPct: 0,
          hoursMode: auto ? "auto" : "manual",
          hoursPct: auto ? parsePercentInput(next.hoursPct) : null,
          hoursBasis: auto ? next.hoursBasis : null,
          hoursPctFollows: auto ? next.hoursPctFollows : false,
        },
      });
    },
    onSuccess: (saved) => {
      setError(null);
      setDraft(null);
      setBaseline(null);
      onSaved(saved);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save that row"),
  });
  const remove = useMutation({
    mutationFn: (id: number) => deleteEstimateCostRow({ data: { ref: job.number, id } }),
    onSuccess: (saved) => {
      setError(null);
      onSaved(saved);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not delete that row"),
  });
  const dirty = draft != null && baseline != null && !sameDraft(draft, baseline);
  const autoPct = draft?.hoursMode === "auto" ? parsePercentInput(draft.hoursPct) : null;
  const valid = draft != null
    && draft.description.trim().length > 0
    && (draft.rowKind === "fixed" || (draft.source !== "" && (draft.hoursMode !== "auto" || autoPct != null)));
  function runEditor(action: CostEditorAction) {
    const command = costRowEditorCommand(action, { pending: saveRow.isPending });
    if (command === "close") {
      setDraft(null);
      setBaseline(null);
      setError(null);
      return;
    }
    if (command === "revert") {
      setDraft(baseline);
      setError(null);
      return;
    }
    if (command === "save" && draft && dirty && valid) saveRow.mutate(draft);
  }
  const summary = block.enabled
    ? `${formatMoney(block.total)}${block.spread ? " · spread" : ""}`
    : "Not in the total";
  return (
    <section className={cn("rounded-md border border-border", panel && "bg-surface")} data-testid={`${kind}-costs-block`}>
      {panel ? null : (
      <div className={estimateDetailRowClass}>
        <JobCardToggle open={open} testId={`${kind}-costs-toggle`} controls={`${kind}-costs-body`} onClick={() => setOpen((on) => !on)}>
          {COST_BLOCK_LABEL[kind]}
        </JobCardToggle>
        <p className="min-w-0 flex-1 truncate text-sm text-muted" data-testid={`${kind}-costs-summary`}>{summary}</p>
      </div>
      )}
      <div id={`${kind}-costs-body`} hidden={!panel && !open} className={cn("space-y-3 p-3", panel ? "" : "border-t border-border")}>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-6 accent-primary"
              checked={enabled}
              disabled={locked}
              data-testid={`${kind}-costs-use`}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            Use
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-6 accent-primary"
              checked={spread}
              disabled={locked}
              data-testid={`${kind}-costs-spread`}
              onChange={(event) => setSpread(event.target.checked)}
            />
            Spread
          </label>
          <SaveStatus status={flagSave.status} onRetry={flagSave.retry} testId={`${kind}-costs-saved`} />
        </div>
        <p className="text-xs text-muted">
          {spread
            ? "Spread splits this block in equal dollars across the sections. The last section takes the leftover cents."
            : "With Spread off, this block is its own line on the estimate total."}
          {" "}Use off keeps the rows and leaves them out of the total. An hours row is the picked rate times hours times the multiplier. Auto % fills those hours from section labor hours. Rows in this block are not part of that total. A fixed row is the typed amount times the multiplier.
        </p>
        <div
          className="grid gap-x-3 gap-y-2 text-xs [grid-template-columns:repeat(auto-fit,minmax(min(100%,10.5rem),1fr))]"
          data-testid={`${kind}-costs-columns`}
        >
          <Column label="Engineering" amount={block.engineering} testId={`${kind}-costs-engineering`} />
          <Column label="Material" amount={block.material} testId={`${kind}-costs-material`} />
          <Column label="Labor" amount={block.labor} testId={`${kind}-costs-labor`} />
          <Column label="Total" amount={block.total} testId={`${kind}-costs-total`} />
        </div>
        {block.rows.length ? (
          <ul className="divide-y divide-border border-y border-border">
            {block.rows.map((row) => (
              <li key={row.id} className="flex items-start gap-2 py-2 text-sm" data-testid="cost-block-row">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{row.description}</p>
                  <p className="text-xs text-muted">
                    {row.rowKind === "hours"
                      ? row.hoursMode === "auto" && row.autoSentence
                        ? `${row.sourceLabel} · ${row.autoSentence} × ${formatMoney(row.rate)} × ${countText(row.multiplier)}`
                        : `${row.sourceLabel} · ${countText(row.hours)} h × ${formatMoney(row.rate)} × ${countText(row.multiplier)}`
                      : `${COST_CATEGORY_LABEL[row.pricedCategory]} · ${formatMoney(row.amount)} × ${countText(row.multiplier)}`}
                  </p>
                </div>
                <RevealMoney screen={120} amount={row.total} className="font-mono text-sm tabular-nums" />
                {locked ? null : (
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      className="h-8 rounded-sm px-2 text-xs text-muted hover:text-fg"
                      onClick={() => {
                        const next = draftFromRow(row, kind, company);
                        setDraft(next);
                        setBaseline(next);
                        setError(null);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="inline-flex size-8 items-center justify-center rounded-sm text-muted hover:text-fg"
                      aria-label={`Delete ${row.description}`}
                      data-testid="cost-block-delete"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(row.id)}
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No rows yet.</p>
        )}
        {locked ? null : (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid={`${kind}-costs-add-hours`}
              onClick={() => {
                const next = blankDraft("hours", hourSource(kind, choices), kind, company);
                setDraft(next);
                setBaseline(next);
                setError(null);
              }}
            >
              Add hours
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid={`${kind}-costs-add-fixed`}
              onClick={() => {
                const next = blankDraft("fixed", "", kind, company);
                setDraft(next);
                setBaseline(next);
                setError(null);
              }}
            >
              Add amount
            </Button>
          </div>
        )}
        {draft && !locked ? (
          <RowForm
            kind={kind}
            draft={draft}
            choices={choices}
            company={company}
            laborHours={laborHours}
            dirty={dirty}
            valid={valid}
            pending={saveRow.isPending}
            error={error}
            onChange={setDraft}
            onCommand={runEditor}
          />
        ) : null}
      </div>
    </section>
  );
}

function Column({ label, amount, testId }: { label: string; amount: number; testId: string }) {
  return (
    <div data-testid={testId} className="min-w-0">
      <p className="break-words text-[11px] uppercase leading-tight tracking-wide text-muted">{label}</p>
      <RevealMoney screen={120} amount={amount} className="mt-0.5 block font-mono text-sm tabular-nums" />
    </div>
  );
}

function RowForm({
  kind,
  draft,
  choices,
  company,
  laborHours,
  dirty,
  valid,
  pending,
  error,
  onChange,
  onCommand,
}: {
  kind: CostBlockKind;
  draft: Draft;
  choices: CostRateChoice[];
  company: PmHourDefaults;
  laborHours: LaborHourTotals;
  dirty: boolean;
  valid: boolean;
  pending: boolean;
  error: string | null;
  onChange: (next: Draft) => void;
  onCommand: (action: CostEditorAction) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const commandRef = useRef(onCommand);
  commandRef.current = onCommand;
  useEffect(() => {
    rootRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const root = rootRef.current;
      const active = document.activeElement;
      if (!root || (active && !root.contains(active))) return;
      event.preventDefault();
      commandRef.current("escape");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const auto = draft.rowKind === "hours" && draft.hoursMode === "auto";
  const pct = parsePercentInput(draft.hoursPct) ?? 0;
  const basisQty = basisHoursOf(laborHours, draft.hoursBasis);
  const previewHours = autoHours(basisQty, pct);
  const sentence = auto ? autoHoursSentence(pct, basisQty, draft.hoursBasis, previewHours) : "";
  const leave = costEditorCanLeave({ action: "cancel", dirty, pending });
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="space-y-2 rounded-md border border-border p-3 outline-none"
      data-testid="cost-block-editor"
    >
      <Input
        aria-label="Description"
        value={draft.description}
        onChange={(event) => onChange({ ...draft, description: event.target.value })}
      />
      {draft.rowKind === "hours" ? (
        <>
          <div role="radiogroup" aria-label="Hours mode" className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`hours-mode-${kind}-${draft.id ?? "new"}`}
                checked={draft.hoursMode !== "auto"}
                onChange={() => onChange({ ...draft, hoursMode: "manual" })}
              />
              Manual hours
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`hours-mode-${kind}-${draft.id ?? "new"}`}
                checked={draft.hoursMode === "auto"}
                onChange={() => {
                  const prefill = autoHoursPrefill({
                    hourCode: choiceHourCode(draft.source, choices),
                    kind,
                    company,
                  });
                  onChange({
                    ...draft,
                    hoursMode: "auto",
                    hoursBasis: prefill.basis,
                    hoursPct: prefill.percentText,
                    hoursPctFollows: true,
                  });
                }}
              />
              Auto % of hours
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Select
              aria-label="Rate"
              value={draft.source}
              onChange={(event) => {
                const source = event.target.value;
                if (draft.hoursMode !== "auto") {
                  onChange({ ...draft, source });
                  return;
                }
                const next = autoHoursAfterRate({
                  previousHourCode: choiceHourCode(draft.source, choices),
                  nextHourCode: choiceHourCode(source, choices),
                  kind,
                  basis: draft.hoursBasis,
                  followsCompany: draft.hoursPctFollows,
                  percentText: draft.hoursPct,
                  company,
                });
                onChange({
                  ...draft,
                  source,
                  hoursBasis: next.basis,
                  hoursPct: next.percentText,
                  hoursPctFollows: next.followsCompany,
                });
              }}
            >
              <option value="">Pick a rate</option>
              {draft.source && !choices.some((choice) => choice.key === draft.source) ? (
                <option value={draft.source}>Saved rate</option>
              ) : null}
              {choices.map((choice) => (
                <option key={choice.key} value={choice.key}>
                  {choice.label} · {formatMoney(choice.rate)}
                </option>
              ))}
            </Select>
            {auto ? (
              <Input
                aria-label="Hours"
                readOnly
                value={formatDisplayHours(previewHours)}
              />
            ) : (
              <Input
                aria-label="Hours"
                inputMode="decimal"
                value={draft.hours}
                onChange={(event) => onChange({ ...draft, hours: event.target.value })}
              />
            )}
          </div>
          {auto ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <Select
                aria-label="Hour basis"
                value={draft.hoursBasis}
                onChange={(event) => onChange({ ...draft, hoursBasis: hourBasisOf(event.target.value) ?? draft.hoursBasis })}
              >
                {HOUR_BASIS_GROUPS.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.label} — {group.detail}
                  </option>
                ))}
              </Select>
              <label className="block text-sm">
                <span className="text-xs text-muted">{draft.hoursPctFollows ? "Percent · company default" : "Percent · this row"}</span>
                <Input
                  aria-label="Percent"
                  inputMode="decimal"
                  data-testid="cost-block-percent"
                  value={draft.hoursPct}
                  onChange={(event) => {
                    const hoursPct = event.target.value;
                    const parsed = parsePercentInput(hoursPct);
                    const key = defaultPmPctKey(choiceHourCode(draft.source, choices), kind);
                    const follows = parsed != null && Math.abs(parsed - companyPmPct(company, key)) < 1e-8;
                    onChange({ ...draft, hoursPct, hoursPctFollows: follows });
                  }}
                />
              </label>
            </div>
          ) : null}
          {auto ? (
            <p className="text-xs text-muted" data-testid="cost-block-auto-hours">{sentence}</p>
          ) : null}
        </>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          <Select
            aria-label="Category"
            value={draft.category}
            onChange={(event) => onChange({ ...draft, category: event.target.value as CostCategory })}
          >
            {COST_CATEGORIES.map((category) => (
              <option key={category} value={category}>{COST_CATEGORY_LABEL[category]}</option>
            ))}
          </Select>
          <Input
            aria-label="Amount"
            inputMode="decimal"
            value={draft.amount}
            onChange={(event) => onChange({ ...draft, amount: event.target.value })}
          />
        </div>
      )}
      <Input
        aria-label="Multiplier"
        inputMode="decimal"
        value={draft.multiplier}
        onChange={(event) => onChange({ ...draft, multiplier: event.target.value })}
      />
      <StickySaveBar
        home="local"
        edge="inline"
        dirty={dirty}
        pending={pending}
        valid={valid}
        error={error}
        onSave={() => onCommand("save")}
        onDiscard={() => onCommand("discard")}
        extra={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="cost-block-cancel"
            disabled={!leave}
            onClick={() => onCommand("cancel")}
          >
            Cancel
          </Button>
        }
      />
    </div>
  );
}
