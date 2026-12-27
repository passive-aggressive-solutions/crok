import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { JobCardToggle, estimateDetailRowClass, useJobCardOpen } from "@/components/job-card-toggle";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Input } from "@/components/ui/input";
import { patchJob } from "@/lib/jobs";
import { cn } from "@/lib/cn";
import { BUSINESS_MULTIPLIER_LABEL, markupRollupLine } from "@/lib/markup-copy";
import { managementMethodOf, type ManagementMethod } from "@/lib/management-core";
import type { LaborBasis } from "@/lib/parts-labor";
import { ProfitBasisFields } from "@/components/profit-basis-fields";
import type { Job } from "@/lib/types";

type Mode = "rate" | "fixed";

const MARKUP_HELP = "This estimate only. A rate of 0.10 is 10%. A fixed amount is dollars. 0 adds nothing.";

function snap(job: Job): string {
  return JSON.stringify({
    overheadMode: job.overheadMode ?? "rate",
    overheadPct: job.overheadPct,
    overheadAmount: job.overheadAmount ?? 0,
    profitMode: job.profitMode ?? "rate",
    profitPct: job.profitPct,
    profitAmount: job.profitAmount ?? 0,
    laborBasis: job.laborBasis === "hours" ? "hours" : "percent",
    laborProfitPct: job.laborProfitPct ?? job.profitPct,
    materialProfitPct: job.materialProfitPct ?? job.profitPct,
    miscPct: job.miscPct ?? 0,
    inhouseMethod: managementMethodOf(job.inhouseMethod),
    inhousePct: job.inhousePct ?? 0,
    fieldMethod: managementMethodOf(job.fieldMethod),
    fieldPct: job.fieldPct ?? 0,
    businessMode: job.businessMode ?? "rate",
    businessAmount: job.businessAmount ?? 0,
    taxPct: job.taxPct,
    taxExempt: job.taxExempt,
    taxMaterial: job.taxMaterial !== false,
    taxLabor: job.taxLabor === true,
  });
}

/** Overhead, profit, and tax for this estimate only. Shop settings are the starting copy. */
export function EstimateMarkupCard({
  job,
  locked,
  onSaved,
  embedded = false,
}: {
  job: Job;
  locked: boolean;
  onSaved: (job: Job) => void;
  /** Inside Estimate Details: same roll-up as Job info and Schedule. */
  embedded?: boolean;
}) {
  const [overheadMode, setOverheadMode] = useState<Mode>(job.overheadMode === "fixed" ? "fixed" : "rate");
  const [overhead, setOverhead] = useState(String(job.overheadMode === "fixed" ? job.overheadAmount ?? 0 : job.overheadPct));
  const [profitMode, setProfitMode] = useState<Mode>(job.profitMode === "fixed" ? "fixed" : "rate");
  const [profit, setProfit] = useState(String(job.profitMode === "fixed" ? job.profitAmount ?? 0 : job.profitPct));
  const [laborBasis, setLaborBasis] = useState<LaborBasis>(job.laborBasis === "hours" ? "hours" : "percent");
  const [laborMargin, setLaborMargin] = useState(String(job.laborProfitPct ?? job.profitPct));
  const [materialMargin, setMaterialMargin] = useState(String(job.materialProfitPct ?? job.profitPct));
  const [misc, setMisc] = useState(String(job.miscPct ?? 0));
  const [inhouseMethod, setInhouseMethod] = useState<ManagementMethod>(managementMethodOf(job.inhouseMethod));
  const [inhousePct, setInhousePct] = useState(String(job.inhousePct ?? 0));
  const [fieldMethod, setFieldMethod] = useState<ManagementMethod>(managementMethodOf(job.fieldMethod));
  const [fieldPct, setFieldPct] = useState(String(job.fieldPct ?? 0));
  const [businessMode, setBusinessMode] = useState<Mode>(job.businessMode === "fixed" ? "fixed" : "rate");
  const [business, setBusiness] = useState(String(job.businessAmount ?? 0));
  const [tax, setTax] = useState(String(job.taxPct));
  const [exempt, setExempt] = useState(job.taxExempt);
  const [taxMaterial, setTaxMaterial] = useState(job.taxMaterial !== false);
  const [taxLabor, setTaxLabor] = useState(job.taxLabor === true);
  const [baseline, setBaseline] = useState(snap(job));
  const rolled = useJobCardOpen("markup");

  useEffect(() => {
    setOverheadMode(job.overheadMode === "fixed" ? "fixed" : "rate");
    setOverhead(String(job.overheadMode === "fixed" ? job.overheadAmount ?? 0 : job.overheadPct));
    setProfitMode(job.profitMode === "fixed" ? "fixed" : "rate");
    setProfit(String(job.profitMode === "fixed" ? job.profitAmount ?? 0 : job.profitPct));
    setLaborBasis(job.laborBasis === "hours" ? "hours" : "percent");
    setLaborMargin(String(job.laborProfitPct ?? job.profitPct));
    setMaterialMargin(String(job.materialProfitPct ?? job.profitPct));
    setMisc(String(job.miscPct ?? 0));
    setInhouseMethod(managementMethodOf(job.inhouseMethod));
    setInhousePct(String(job.inhousePct ?? 0));
    setFieldMethod(managementMethodOf(job.fieldMethod));
    setFieldPct(String(job.fieldPct ?? 0));
    setBusinessMode(job.businessMode === "fixed" ? "fixed" : "rate");
    setBusiness(String(job.businessAmount ?? 0));
    setTax(String(job.taxPct));
    setExempt(job.taxExempt);
    setTaxMaterial(job.taxMaterial !== false);
    setTaxLabor(job.taxLabor === true);
    setBaseline(snap(job));
  }, [job]);

  const current = JSON.stringify({
    overheadMode,
    overheadPct: overheadMode === "rate" ? Number(overhead) || 0 : job.overheadPct,
    overheadAmount: overheadMode === "fixed" ? Number(overhead) || 0 : job.overheadAmount ?? 0,
    profitMode,
    profitPct: profitMode === "rate" ? Number(profit) || 0 : job.profitPct,
    profitAmount: profitMode === "fixed" ? Number(profit) || 0 : job.profitAmount ?? 0,
    laborBasis,
    laborProfitPct: Number(laborMargin) || 0,
    materialProfitPct: Number(materialMargin) || 0,
    miscPct: Number(misc) || 0,
    inhouseMethod,
    inhousePct: Number(inhousePct) || 0,
    fieldMethod,
    fieldPct: Number(fieldPct) || 0,
    businessMode,
    businessAmount: businessMode === "fixed" ? Number(business) || 0 : 0,
    taxPct: Number(tax) || 0,
    taxExempt: exempt,
    taxMaterial,
    taxLabor,
  });
  const dirty = current !== baseline;
  const laborPct = Number(laborMargin) || 0;
  const materialPct = Number(materialMargin) || 0;
  const sameMargins = laborBasis === "percent" && profitMode === "rate" && laborPct === materialPct;
  const save = useMutation({
    mutationFn: () =>
      patchJob({
        data: {
          ref: job.number,
          overheadMode,
          overheadPct: overheadMode === "rate" ? Number(overhead) || 0 : job.overheadPct,
          overheadAmount: overheadMode === "fixed" ? Number(overhead) || 0 : job.overheadAmount ?? 0,
          profitMode,
          profitPct: sameMargins ? laborPct : job.profitPct,
          profitAmount: profitMode === "fixed" ? Number(profit) || 0 : job.profitAmount ?? 0,
          laborBasis,
          laborProfitPct: laborPct,
          materialProfitPct: materialPct,
          miscPct: Number(misc) || 0,
          inhouseMethod,
          inhousePct: Number(inhousePct) || 0,
          fieldMethod,
          fieldPct: Number(fieldPct) || 0,
          businessMode,
          businessAmount: businessMode === "fixed" ? Number(business) || 0 : 0,
          taxPct: Number(tax) || 0,
          taxExempt: exempt,
          taxScope: "lines",
          taxMaterial,
          taxLabor,
        },
      }),
    onSuccess: (next) => {
      setBaseline(snap(next));
      onSaved(next);
    },
  });

  const saveBar = locked ? null : (
    <StickySaveBar
      edge="inline"
      home="local"
      dirty={dirty}
      pending={save.isPending}
      error={save.isError ? (save.error instanceof Error ? save.error.message : "Save failed") : null}
      onSave={() => save.mutate()}
      onDiscard={() => {
        const saved = JSON.parse(baseline) as ReturnType<typeof JSON.parse>;
        setOverheadMode(saved.overheadMode);
        setOverhead(String(saved.overheadMode === "fixed" ? saved.overheadAmount : saved.overheadPct));
        setProfitMode(saved.profitMode);
        setProfit(String(saved.profitMode === "fixed" ? saved.profitAmount : saved.profitPct));
        setLaborBasis(saved.laborBasis === "hours" ? "hours" : "percent");
        setLaborMargin(String(saved.laborProfitPct));
        setMaterialMargin(String(saved.materialProfitPct));
        setMisc(String(saved.miscPct));
        setInhouseMethod(managementMethodOf(saved.inhouseMethod));
        setInhousePct(String(saved.inhousePct));
        setFieldMethod(managementMethodOf(saved.fieldMethod));
        setFieldPct(String(saved.fieldPct));
        setBusinessMode(saved.businessMode);
        setBusiness(String(saved.businessAmount));
        setTax(String(saved.taxPct));
        setExempt(saved.taxExempt);
        setTaxMaterial(saved.taxMaterial);
        setTaxLabor(saved.taxLabor);
      }}
    />
  );
  const fields = (
    <div className="mt-3 space-y-3">
      <MoneyMode label="Overhead" mode={overheadMode} value={overhead} onMode={setOverheadMode} onValue={setOverhead} disabled={locked} />
      <ProfitBasisFields
        name={`estimate-profit-${job.id}`}
        basis={laborBasis}
        labor={laborMargin}
        material={materialMargin}
        mode={profitMode}
        fixedValue={profit}
        disabled={locked}
        onBasis={setLaborBasis}
        onLabor={setLaborMargin}
        onMaterial={setMaterialMargin}
        onMode={setProfitMode}
        onFixed={setProfit}
        inhouseMethod={inhouseMethod}
        inhousePct={inhousePct}
        fieldMethod={fieldMethod}
        fieldPct={fieldPct}
        onInhouseMethod={setInhouseMethod}
        onInhousePct={setInhousePct}
        onFieldMethod={setFieldMethod}
        onFieldPct={setFieldPct}
        misc={misc}
        onMisc={setMisc}
      />
      <MoneyMode label={BUSINESS_MULTIPLIER_LABEL} mode={businessMode} value={business} onMode={setBusinessMode} onValue={setBusiness} disabled={locked} fixedOnly />
      <label className="block text-sm text-fg">Tax rate
        <Input className="mt-1" inputMode="decimal" value={tax} disabled={locked || exempt} onChange={(e) => setTax(e.target.value)} />
      </label>
      <label className="flex items-center gap-2 text-sm text-fg">
        <input type="checkbox" className="size-6 accent-primary" checked={exempt} disabled={locked} onChange={(e) => setExempt(e.target.checked)} />
        Tax exempt
      </label>
      <fieldset className="space-y-1" data-testid="estimate-tax-applies">
        <legend className="text-xs font-medium uppercase tracking-wide text-muted">Tax applies to</legend>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" className="size-6 accent-primary" checked={taxMaterial} disabled={locked || exempt} onChange={(e) => setTaxMaterial(e.target.checked)} />
          Material
        </label>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" className="size-6 accent-primary" checked={taxLabor} disabled={locked || exempt} onChange={(e) => setTaxLabor(e.target.checked)} />
          Labor
        </label>
      </fieldset>
    </div>
  );

  if (!embedded) {
    return (
      <section className="mt-3 rounded-xl border border-border bg-surface p-4" data-testid="estimate-markup">
        <h2 className="font-display text-sm font-semibold uppercase tracking-wider text-muted">Markup</h2>
        <p className="mt-1 text-xs text-muted">{MARKUP_HELP}</p>
        {saveBar}
        {fields}
      </section>
    );
  }

  return (
    <section data-testid="estimate-markup" className="rounded-md border border-border">
      <div className={estimateDetailRowClass}>
        <JobCardToggle open={rolled.open} testId="estimate-markup-toggle" controls="estimate-markup-body" onClick={rolled.toggle}>
          Markup
        </JobCardToggle>
        <p className="min-w-0 flex-1 truncate text-sm text-muted" data-testid="estimate-markup-summary">{markupRollupLine(job)}</p>
      </div>
      {!rolled.open && dirty ? <div className="border-t border-border px-3">{saveBar}</div> : null}
      <div id="estimate-markup-body" hidden={!rolled.open} className="border-t border-border p-3">
        <p className="text-xs text-muted">{MARKUP_HELP}</p>
        {rolled.open ? saveBar : null}
        {fields}
      </div>
    </section>
  );
}

function MoneyMode({
  label,
  mode,
  value,
  onMode,
  onValue,
  disabled,
  fixedOnly,
}: {
  label: string;
  mode: Mode;
  value: string;
  onMode: (mode: Mode) => void;
  onValue: (value: string) => void;
  disabled: boolean;
  fixedOnly?: boolean;
}) {
  return (
    <div className="grid grid-cols-[1fr_5.5rem] gap-2">
      <label className="block text-sm text-fg">{label}
        <Input className="mt-1" inputMode="decimal" value={fixedOnly && mode === "rate" ? "per section" : value} disabled={disabled || (fixedOnly && mode === "rate")} onChange={(e) => onValue(e.target.value)} />
      </label>
      <label className="block text-sm text-fg">Mode
        <select
          className={cn("mt-1 h-10 w-full rounded-md border border-border bg-surface px-2 text-sm")}
          value={mode}
          disabled={disabled}
          onChange={(e) => onMode(e.target.value === "fixed" ? "fixed" : "rate")}
        >
          <option value="rate">{fixedOnly ? "Section" : "Rate"}</option>
          <option value="fixed">Fixed $</option>
        </select>
      </label>
    </div>
  );
}
