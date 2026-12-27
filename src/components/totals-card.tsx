import type { ReactNode } from "react";
import { JobCardToggle, estimateDetailRowClass, useJobCardOpen } from "@/components/job-card-toggle";
import { RevealMoney } from "@/components/reveal";
import { cn } from "@/lib/cn";
import { BUSINESS_MULTIPLIER_LABEL } from "@/lib/markup-copy";
import { missingRateNote, PARTS_LABOR_NOTE, partsLaborOf, ZERO_HOUR_ADJUSTMENTS, ZERO_HOUR_RATES } from "@/lib/parts-labor";
import { sectionKey } from "@/lib/estimate-sections-core";
import { COST_BLOCK_LABEL } from "@/lib/cost-blocks-core";
import { formatPct } from "@/lib/money";
import { costCardBases, costFigureLabel } from "@/lib/totals";
import { useScreen } from "@/lib/use-access";
import type { Job, JobTotals } from "@/lib/types";

export function TotalsCard({ job, embedded = false }: { job: Job; embedded?: boolean }) {
  const t = job.totals;
  const isJob = job.status !== "estimate";
  const costOk = useScreen(120).mode("COST") === "show";
  const profitOk = useScreen(120).mode("PROFIT") === "show";
  const base = costCardBases(t);
  const rows: { label: string; amount: number; object: "COST" | "PROFIT"; strong?: boolean }[] = [
    { label: "Direct", amount: t.direct, object: "COST" },
    {
      label: costFigureLabel(BUSINESS_MULTIPLIER_LABEL, job.businessMode, t.business, base.business),
      amount: t.business,
      object: "PROFIT",
    },
    { label: costFigureLabel("Overhead", job.overheadMode, t.overhead, base.overhead), amount: t.overhead, object: "PROFIT" },
    {
      label: job.laborBasis === "hours" ? "Profit (price-list hours)" : costFigureLabel("Profit", job.profitMode, t.profit, base.profit),
      amount: t.profit,
      object: "PROFIT",
    },
    ...((t.misc ?? 0) !== 0
      ? [{ label: `MISC (${formatPct(job.miscPct ?? 0)})`, amount: t.misc ?? 0, object: "PROFIT" as const }]
      : []),
    { label: "Management", amount: t.management ?? 0, object: "COST" },
    ...(t.projectCostsUsed && !t.projectCostsSpread
      ? [{ label: COST_BLOCK_LABEL.project, amount: t.projectCosts ?? 0, object: "COST" as const }]
      : []),
    ...(t.fieldCostsUsed && !t.fieldCostsSpread
      ? [{ label: COST_BLOCK_LABEL.field, amount: t.fieldCosts ?? 0, object: "COST" as const }]
      : []),
    {
      label: job.taxExempt ? "Tax (exempt)" : costFigureLabel("Tax", "rate", t.tax, base.tax),
      amount: t.tax,
      object: "COST",
    },
    { label: isJob ? "Baseline" : "This revision", amount: t.baseline, object: "COST", strong: !isJob },
  ];
  if (isJob) {
    if (t.changes) rows.push({ label: "Changes", amount: t.changes, object: "COST" });
    rows.push({ label: "Revised", amount: t.revised, object: "COST", strong: true });
  }
  const headlineLabel = isJob ? "Revised" : "This revision";
  const headline = isJob ? t.revised : t.baseline;
  const figures = (
    <>
      <dl className={embedded ? "space-y-2" : "mt-4 space-y-2"}>
        {rows.map((r) => (
          <div key={r.label} data-testid="cost-figure" className="flex items-baseline gap-4 text-sm">
            <dt className={r.strong ? "text-fg" : "text-muted"}>{r.label}</dt>
            <dd>
              <RevealMoney
                screen={120}
                amount={r.amount}
                object={r.object}
                className={
                  r.strong
                    ? "font-display text-2xl font-semibold tabular-nums tracking-tight"
                    : "font-mono tabular-nums"
                }
              />
            </dd>
          </div>
        ))}
      </dl>
      {t.projectCostsSpread && (t.projectCosts ?? 0) > 0 ? (
        <p className="mt-2 text-xs text-muted" data-testid="project-costs-spread-note">Project costs are included in each section.</p>
      ) : null}
      {t.fieldCostsSpread && (t.fieldCosts ?? 0) > 0 ? (
        <p className="mt-2 text-xs text-muted" data-testid="field-costs-spread-note">Field costs are included in each section.</p>
      ) : null}
      <PartsLaborTotal job={job} />
      <SectionBreakdown job={job} totals={t} />
      {!costOk || !profitOk ? (
        <p className="mt-3 text-[11px] text-muted">Some figures are hidden for this role.</p>
      ) : null}
    </>
  );

  if (!embedded) {
    return (
      <aside className="rounded-xl border border-border bg-surface p-4" data-help="est-totals">
        <h2 className="font-display text-sm font-semibold uppercase tracking-wider text-muted">
          Cost
        </h2>
        {figures}
      </aside>
    );
  }

  return (
    <CostRollup headlineLabel={headlineLabel} headline={headline}>
      {figures}
    </CostRollup>
  );
}

function PartsLaborTotal({ job }: { job: Job }) {
  const priced = partsLaborOf(job.items, job.hourRates ?? ZERO_HOUR_RATES, job.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS);
  const note = missingRateNote(priced.missing);
  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="parts-labor-total">
      <div className="flex items-baseline gap-4 text-sm">
        <span className="text-fg">Parts & labor</span>
        <RevealMoney screen={120} amount={job.totals.partsLabor} object="COST" className="font-mono tabular-nums" />
      </div>
      <p className="mt-1 text-[11px] text-muted">{PARTS_LABOR_NOTE}</p>
      {note ? <p className="mt-1 text-[11px] text-muted" data-testid="parts-labor-missing">{note}</p> : null}
    </div>
  );
}

function SectionBreakdown({ job, totals }: { job: Job; totals: JobTotals }) {
  const entries = Object.entries(totals.byGroup);
  if (entries.length === 0) return null;
  return (
    <div className="mt-5 border-t border-border pt-4">
      <p className="mb-2 text-xs font-medium text-muted" data-testid="cost-by-section">By section</p>
      <table className="w-full text-xs" data-testid="cost-by-section-list">
        <thead>
          <tr className="text-[11px] font-medium text-muted">
            <th className="pb-1 pr-4 text-left font-medium">Section</th>
            <th className="pb-1 pr-4 text-right font-medium">Subtotal</th>
            <th className="pb-1 text-right font-medium">Parts & labor</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(([g, v], index) => {
            const lines = job.items.filter((item) => sectionKey(item, []) === g);
            const parts = partsLaborOf(lines, job.hourRates ?? ZERO_HOUR_RATES, job.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS);
            return (
              <tr
                key={g}
                data-testid="section-price-row"
                className={cn(index % 2 === 1 && "bg-raised")}
              >
                <td className="px-1.5 py-1 text-left text-muted">{g}</td>
                <td className="px-1.5 py-1 text-right">
                  <RevealMoney screen={120} amount={v} className="font-mono text-xs tabular-nums" />
                </td>
                <td className="px-1.5 py-1 text-right" data-testid="section-rollup-parts-labor">
                  <RevealMoney screen={120} amount={parts.total} className="font-mono text-xs tabular-nums" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CostRollup({
  headlineLabel,
  headline,
  children,
}: {
  headlineLabel: string;
  headline: number;
  children: ReactNode;
}) {
  const rolled = useJobCardOpen("cost");
  return (
    <section data-help="est-totals" data-testid="estimate-cost" className="rounded-md border border-border">
      <div className={estimateDetailRowClass}>
        <JobCardToggle open={rolled.open} testId="estimate-cost-toggle" controls="estimate-cost-body" onClick={rolled.toggle}>
          Cost
        </JobCardToggle>
        <p className="min-w-0 truncate text-sm text-muted" data-testid="estimate-cost-summary">
          {headlineLabel}{" "}
          <RevealMoney screen={120} amount={headline} object="COST" className="font-mono tabular-nums" />
        </p>
      </div>
      <div id="estimate-cost-body" hidden={!rolled.open} className="border-t border-border p-3">
        {children}
      </div>
    </section>
  );
}
