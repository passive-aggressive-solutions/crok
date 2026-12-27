import { useId, useState } from "react";
import { Popover } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import type { DonutSlice, FinancialChip, FinancialRow, JobFinancialsPanel, WeekPoint } from "@/lib/job-financials-core";

const SLICE_COLOR: Record<string, string> = {
  funds: "#0072B2",
  "labor-cost": "#E69F00",
  "nonlabor-cost": "#009E73",
  "labor-forecast": "#D55E00",
  "nonlabor-forecast": "#56B4E9",
};

function HelpMark({ label, text }: { label: string; text: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-border text-[10px] leading-none text-muted hover:text-fg"
        aria-label={`Help: ${label}`}
        title={label}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setAt({ x: rect.left, y: rect.bottom + 4 });
        }}
      >
        ?
      </button>
      {at ? (
        <Popover x={at.x} y={at.y} label={label} onClose={() => setAt(null)}>
          <p className="text-sm leading-5">{text}</p>
        </Popover>
      ) : null}
    </>
  );
}

function Value({ text, warn }: { text: string; warn?: string }) {
  return (
    <span className="font-mono text-xs tabular-nums text-fg" data-warn={warn || undefined}>
      {text}
    </span>
  );
}

function ChipRow({ chips }: { chips: FinancialChip[] }) {
  return (
    <div className="flex flex-wrap gap-1" data-testid="job-fin-chips">
      {chips.map((chip) => (
        <div
          key={chip.id}
          data-testid={`job-fin-chip-${chip.id}`}
          className={cn(
            "w-fit max-w-full rounded-md border bg-bg px-2 py-1",
            chip.highlight ? "border-fg border-2" : "border-border",
          )}
        >
          <div className="flex items-center justify-end gap-1">
            <span className="text-right text-[10px] font-medium uppercase tracking-wide text-muted">{chip.label}</span>
            {chip.highlight ? <span className="text-[10px] font-semibold uppercase text-fg">Key</span> : null}
            <HelpMark label={chip.label} text={chip.help} />
          </div>
          <div className="text-right">
            <Value text={chip.text} warn={chip.warn} />
          </div>
        </div>
      ))}
    </div>
  );
}

function Card({ title, rows, testId }: { title: string; rows: FinancialRow[]; testId: string }) {
  return (
    <section data-testid={testId} className="w-fit max-w-full rounded-md border border-border bg-bg px-2 py-1.5">
      <h4 className="text-right text-[10px] font-semibold uppercase tracking-wide text-muted">{title}</h4>
      <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5">
        {rows.map((row) => (
          <div key={row.id} className="contents" data-testid={`job-fin-row-${row.id}`}>
            <dt className="flex items-center justify-end gap-1 text-right text-xs text-muted">
              <span>{row.label}</span>
              <HelpMark label={row.label} text={row.help} />
            </dt>
            <dd className="text-right">
              <Value text={row.text} warn={row.warn} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function arc(cx: number, cy: number, r: number, start: number, end: number): string {
  const a0 = start - Math.PI / 2;
  const a1 = end - Math.PI / 2;
  const large = end - start > Math.PI ? 1 : 0;
  const x0 = cx + r * Math.cos(a0);
  const y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1);
  const y1 = cy + r * Math.sin(a1);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

function Pattern({ id, kind, color }: { id: string; kind: DonutSlice["pattern"]; color: string }) {
  if (kind === "solid") {
    return (
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse">
        <rect width="6" height="6" fill={color} />
      </pattern>
    );
  }
  return (
    <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse">
      <rect width="6" height="6" fill={color} fillOpacity="0.35" />
      {kind === "stripe" ? <path d="M0 6 L6 0 M-1 1 L1 -1 M5 7 L7 5" stroke={color} strokeWidth="1.4" /> : null}
      {kind === "dots" ? <circle cx="3" cy="3" r="1.3" fill={color} /> : null}
      {kind === "diagonal" ? <path d="M0 0 L6 6 M-1 5 L1 7 M5 -1 L7 1" stroke={color} strokeWidth="1.4" /> : null}
      {kind === "cross" ? <path d="M0 3 H6 M3 0 V6" stroke={color} strokeWidth="1.2" /> : null}
    </pattern>
  );
}

function Donut({ panel }: { panel: JobFinancialsPanel["donut"] }) {
  const uid = useId().replace(/:/g, "");
  const drawn = panel.slices.filter((slice) => slice.share > 0);
  let cursor = 0;
  return (
    <section data-testid="job-fin-donut" className="min-w-0 rounded-md border border-border bg-bg p-2">
      <div className="flex items-center justify-end gap-1">
        <h4 className="text-right text-[10px] font-semibold uppercase tracking-wide text-muted">Budget</h4>
        <HelpMark label="Budget" text={panel.help} />
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <svg viewBox="0 0 160 160" className="h-36 w-36 shrink-0 text-fg" role="img" aria-label={`Contribution ${panel.centerText}`}>
          <title>{`Contribution ${panel.centerText}`}</title>
          {panel.slices.map((slice) => (
            <Pattern key={slice.id} id={`${uid}-${slice.id}`} kind={slice.pattern} color={SLICE_COLOR[slice.id] ?? "#0072B2"} />
          ))}
          <circle cx="80" cy="80" r="54" fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="18" />
          {drawn.map((slice) => {
            const start = cursor;
            const sweep = Math.min(Math.PI * 2 - 0.001, slice.share * Math.PI * 2);
            cursor += slice.share * Math.PI * 2;
            const end = start + sweep;
            return (
              <path
                key={slice.id}
                d={arc(80, 80, 54, start, end)}
                fill="none"
                stroke={`url(#${uid}-${slice.id})`}
                strokeWidth="18"
                strokeLinecap="butt"
              >
                <title>{`${slice.label} ${slice.text}`}</title>
              </path>
            );
          })}
          <text x="80" y="78" textAnchor="middle" fill="currentColor" fontSize={panel.centerText.length > 16 ? 8 : 11} fontWeight="700">
            {panel.centerText}
          </text>
          <text x="80" y="92" textAnchor="middle" fill="currentColor" opacity="0.7" fontSize="7">
            Contribution
          </text>
        </svg>
        <ul className="grid min-w-0 flex-1 grid-cols-[auto_auto_1fr] items-center justify-items-start gap-x-1 gap-y-0.5 text-xs">
          {panel.slices.map((slice) => (
            <li
              key={slice.id}
              data-testid={`job-fin-slice-${slice.id}`}
              className="col-span-3 grid grid-cols-subgrid items-center justify-start gap-x-1"
            >
              <svg width="14" height="10" aria-hidden className="shrink-0">
                <Pattern id={`${uid}-key-${slice.id}`} kind={slice.pattern} color={SLICE_COLOR[slice.id] ?? "#0072B2"} />
                <rect width="14" height="10" fill={`url(#${uid}-key-${slice.id})`} stroke="currentColor" strokeOpacity="0.4" />
              </svg>
              <span className="text-left text-muted">{slice.label}</span>
              <Value text={slice.text} warn={slice.warn} />
            </li>
          ))}
        </ul>
      </div>
      {panel.note ? <p className="mt-1 text-left text-[10px] text-muted">{panel.note}</p> : null}
    </section>
  );
}

function Trend({ trend }: { trend: JobFinancialsPanel["trend"] }) {
  const width = 320;
  const height = 132;
  const left = 28;
  const right = 118;
  const top = 16;
  const bottom = 108;
  const points = trend.weeks.map((week, index) => {
    const x = left + (index * (right - left)) / Math.max(1, trend.weeks.length - 1);
    return { ...week, x };
  });
  const values = points.map((point) => point.pct).filter((pct): pct is number => pct != null);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values, 0.01);
  const span = max - min || 1;
  const yOf = (pct: number) => bottom - ((pct - min) / span) * (bottom - top);
  const line = points
    .filter((point) => point.pct != null)
    .map((point) => `${point.x},${yOf(point.pct ?? 0)}`)
    .join(" ");
  return (
    <section data-testid="job-fin-trend" className="min-w-0 rounded-md border border-border bg-bg p-2">
      <div className="flex items-center justify-end gap-1">
        <h4 className="text-right text-[10px] font-semibold uppercase tracking-wide text-muted">Contribution</h4>
        <HelpMark label="Contribution trend" text={trend.help} />
      </div>
      <div className="mt-1 flex items-start gap-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-32 min-w-0 flex-1 text-fg" role="img" aria-label={`Contribution trend. Current ${trend.currentText}`}>
          <title>{`Current contribution ${trend.currentText}`}</title>
          <line x1={left} y1={top} x2={left} y2={bottom} stroke="currentColor" strokeOpacity="0.35" />
          <line x1={left} y1={bottom} x2={right} y2={bottom} stroke="currentColor" strokeOpacity="0.35" />
          <text x={left - 4} y={top + 4} textAnchor="end" fontSize="8" fill="currentColor" opacity="0.7">
            %
          </text>
          {trend.tracked && line ? (
            <polyline fill="none" stroke="#0072B2" strokeWidth="1.6" strokeDasharray="4 2" points={line} />
          ) : (
            <text x={(left + right) / 2} y={(top + bottom) / 2} textAnchor="middle" fontSize="9" fill="currentColor">
              Not tracked yet
            </text>
          )}
          {points.map((point) => (
            <g key={point.label}>
              {trend.tracked && point.pct != null ? (
                <>
                  <rect x={point.x - 2.5} y={yOf(point.pct) - 2.5} width="5" height="5" fill="#0072B2" />
                  <text x={point.x} y={yOf(point.pct) - 6} textAnchor="middle" fontSize="7" fill="currentColor">
                    {point.text}
                  </text>
                </>
              ) : null}
              <text x={point.x} y={bottom + 12} textAnchor="middle" fontSize="8" fill="currentColor" opacity="0.7">
                {point.label}
              </text>
            </g>
          ))}
        </svg>
        <p className="w-fit shrink-0 text-right" data-testid="job-fin-current">
          <span className="block text-[10px] uppercase tracking-wide text-muted">Current</span>
          <span className="font-mono text-lg font-semibold tabular-nums text-fg">{trend.currentText}</span>
        </p>
      </div>
    </section>
  );
}

/** Order, cost, and contribution for one job, plus the chip summary and charts. */
export function JobFinancialsPanel({ panel, summary = false }: { panel: JobFinancialsPanel; summary?: boolean }) {
  return (
    <div data-testid="job-financials" data-help="job-financials" className="flex flex-col gap-2">
      <ChipRow chips={panel.chips} />
      <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
        <Trend trend={panel.trend} />
        <Donut panel={panel.donut} />
      </div>
      {summary ? null : (
        <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
          <Card title="Order" rows={panel.order} testId="job-fin-order" />
          <Card title="Cost" rows={panel.cost} testId="job-fin-cost" />
          <Card title="Contribution" rows={panel.contribution} testId="job-fin-contribution" />
        </div>
      )}
    </div>
  );
}

export type { WeekPoint };
