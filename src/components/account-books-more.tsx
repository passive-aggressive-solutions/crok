import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/cn";
import { fromCents, type JobCostLine } from "@/lib/accounting-core";
import type { BookSettings, ReportLine } from "@/lib/accounting-books-core";
import {
  getBookSettings,
  getReimbursements,
  getReports,
  payBackEmployee,
  postLaborCost,
  saveBookSettings,
  saveLaborWage,
  savePaySource,
  setReceiptPaidWith,
} from "@/lib/accounting-books";

import { btn, btnPrimary, input, td, th, today, usd } from "@/lib/account-ui";

/** Phase-2 Account pieces: reports, settings, payment sources, reimbursements, labor. */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];


export function Card({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Err({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="mt-2 text-sm text-danger">{error instanceof Error ? error.message : String(error)}</p>;
}

function Section({ title, lines, total, negative }: { title: string; lines: ReportLine[]; total: number; negative?: boolean }) {
  return (
    <>
      <tr>
        <td colSpan={2} className="pt-4 pb-1 text-xs font-semibold uppercase tracking-wide text-muted">{title}</td>
      </tr>
      {lines.map((l) => (
        <tr key={`${l.code}${l.name}`} className="border-b border-border">
          <td className={td}><span className="mr-2 font-mono text-muted">{l.code}</span>{l.name}</td>
          <td className={cn(td, "text-right font-mono")}>{usd(negative ? -l.cents : l.cents)}</td>
        </tr>
      ))}
      <tr>
        <td className={cn(td, "font-medium")}>Total {title.toLowerCase()}</td>
        <td className={cn(td, "text-right font-mono font-medium")}>{usd(negative ? -total : total)}</td>
      </tr>
    </>
  );
}

export function ReportsTab() {
  const [range, setRange] = useState<{ from?: string; to?: string; basis?: "accrual" | "cash" }>({});
  const r = useQuery({ queryKey: ["books", "reports", range], queryFn: () => getReports({ data: range }) });
  const d = r.data;
  return (
    <div className="space-y-4">
      <Card title="Period">
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" className={cn(input, "w-40")} value={range.from ?? d?.pl.from ?? ""} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
          <span className="text-muted">to</span>
          <input type="date" className={cn(input, "w-40")} value={range.to ?? d?.pl.to ?? ""} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
          <div role="radiogroup" aria-label="Basis" className="flex overflow-hidden rounded-md border border-border">
            {(["accrual", "cash"] as const).map((b) => (
              <button key={b} type="button" role="radio" aria-checked={(range.basis ?? d?.shopBasis) === b} onClick={() => setRange({ ...range, basis: b })}
                className={cn("h-9 px-3 text-sm", (range.basis ?? d?.shopBasis) === b ? "bg-raised text-fg" : "text-muted hover:text-fg")}>
                {b === "accrual" ? "Accrual" : "Cash"}
              </button>
            ))}
          </div>
          <button type="button" className={btn} onClick={() => setRange({})}>{d ? `${d.fiscalYear.label} to date` : "This fiscal year"}</button>
          {d ? <span className="text-xs text-subtle">Shop reports on {d.shopBasis} basis. The books are kept on accrual; cash reports are worked out from them. On cash basis, card and other receipts count as paid on the charge date (standard), and labor on the work date.</span> : null}
        </div>
        <Err error={r.error} />
      </Card>
      {d ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card title={`Profit and loss · ${d.pl.basis} · ${d.pl.from} to ${d.pl.to}`}>
            <table className="w-full text-left text-sm">
              <tbody>
                <Section title="Income" lines={d.pl.income} total={d.pl.incomeCents} />
                <Section title="Job cost" lines={d.pl.jobCost} total={d.pl.jobCostCents} />
                <tr className="border-y border-border-strong"><td className={cn(td, "font-semibold")}>Gross profit</td><td className={cn(td, "text-right font-mono font-semibold")}>{usd(d.pl.grossProfitCents)}</td></tr>
                <Section title="Overhead" lines={d.pl.overhead} total={d.pl.overheadCents} />
                {d.pl.otherExpense.length ? <Section title="Other expense" lines={d.pl.otherExpense} total={d.pl.otherExpenseCents} /> : null}
                <tr className="border-t border-border-strong"><td className={cn(td, "font-semibold")}>Net income</td><td className={cn(td, "text-right font-mono font-semibold", d.pl.netCents < 0 ? "text-warn" : "text-ok")}>{usd(d.pl.netCents)}</td></tr>
              </tbody>
            </table>
          </Card>
          <Card title={`Balance sheet · ${d.bs.basis} · as of ${d.bs.asOf}`} right={<span className={cn("text-xs", d.bs.balanced ? "text-ok" : "text-danger")}>{d.bs.balanced ? "Balances" : "Out of balance"}</span>}>
            <table className="w-full text-left text-sm">
              <tbody>
                <Section title="Assets" lines={d.bs.assets} total={d.bs.assetsCents} />
                <Section title="Liabilities" lines={d.bs.liabilities} total={d.bs.liabilitiesCents} />
                <Section title="Equity" lines={d.bs.equity} total={d.bs.equityCents} />
                <tr className="border-t border-border-strong"><td className={cn(td, "font-semibold")}>Liabilities + equity</td><td className={cn(td, "text-right font-mono font-semibold")}>{usd(d.bs.liabilitiesCents + d.bs.equityCents)}</td></tr>
              </tbody>
            </table>
          </Card>
        </div>
      ) : null}
    </div>
  );
}

export function SettingsTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ["books", "settings"], queryFn: () => getBookSettings() });
  const done = () => qc.invalidateQueries({ queryKey: ["books"] });
  const save = useMutation({ mutationFn: (data: Partial<BookSettings>) => saveBookSettings({ data }), onSuccess: done });
  const [src, setSrc] = useState({ name: "", kind: "card" as "card" | "cash" | "personal" | "bank", accountCode: "2061", last4: "" });
  const addSrc = useMutation({ mutationFn: () => savePaySource({ data: src }), onSuccess: () => { setSrc({ ...src, name: "", last4: "" }); void done(); } });
  const setDefault = useMutation({
    mutationFn: (x: { id: number; name: string; kind: "card" | "cash" | "personal" | "bank"; accountCode: string; last4: string }) => savePaySource({ data: { ...x, isDefault: true } }),
    onSuccess: done,
  });
  const [wage, setWage] = useState<{ userId: string; wage: string; burdenPct: string } | null>(null);
  const saveWage = useMutation({
    mutationFn: () => saveLaborWage({ data: { userId: wage!.userId, wage: wage!.wage, burdenPct: wage!.burdenPct === "" ? null : wage!.burdenPct } }),
    onSuccess: () => { setWage(null); void done(); },
  });
  const st = s.data?.settings;
  if (!st) return <Err error={s.error} />;
  const field = "flex flex-col gap-1 text-xs text-muted";
  return (
    <div className="space-y-4">
      <Card title="Books">
        <fieldset disabled={!canEdit || save.isPending} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className={field}>Reporting basis
            <select className={input} value={st.basis} onChange={(e) => save.mutate({ basis: e.target.value as "accrual" | "cash" })}>
              <option value="accrual">Accrual</option>
              <option value="cash">Cash</option>
            </select>
          </label>
          <label className={field}>Fiscal year starts
            <select className={input} value={st.fiscalYearStartMonth} onChange={(e) => save.mutate({ fiscalYearStartMonth: Number(e.target.value) })}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
          </label>
          <label className={field}>Retainage on invoices (%)
            <input className={cn(input, "font-mono")} type="number" min={0} max={50} step={0.5} defaultValue={st.retainageArPct} onBlur={(e) => save.mutate({ retainageArPct: Number(e.target.value) })} />
          </label>
          <label className={field}>Retainage held from subs (%)
            <input className={cn(input, "font-mono")} type="number" min={0} max={50} step={0.5} defaultValue={st.retainageApPct} onBlur={(e) => save.mutate({ retainageApPct: Number(e.target.value) })} />
          </label>
          <label className={field}>Labor burden (%)
            <input className={cn(input, "font-mono")} type="number" min={0} max={300} step={0.5} defaultValue={st.laborBurdenPct} onBlur={(e) => save.mutate({ laborBurdenPct: Number(e.target.value) })} />
          </label>
          <label className={field}>Owner time on jobs
            <select className={input} value={st.ownerTime} onChange={(e) => save.mutate({ ownerTime: e.target.value as "exclude" | "rate" })}>
              <option value="exclude">Leave out of job cost</option>
              <option value="rate">Charge at an hourly rate</option>
            </select>
          </label>
          {st.ownerTime === "rate" ? (
            <label className={field}>Owner rate ($/h)
              <input className={cn(input, "font-mono")} type="number" min={0} step={1} defaultValue={st.ownerRate} onBlur={(e) => save.mutate({ ownerRate: Number(e.target.value) })} />
            </label>
          ) : null}
        </fieldset>
        <p className="mt-2 text-xs text-subtle">Retainage can also be set per customer, vendor, job and on each invoice or bill. The most specific one wins.</p>
        <Err error={save.error} />
      </Card>
      <Card title="Payment sources">
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b border-border"><th className={th}>Name</th><th className={th}>Kind</th><th className={th}>Account</th><th className={th}>Last 4</th><th className={th} /></tr></thead>
          <tbody>
            {(s.data?.sources ?? []).map((x) => (
              <tr key={x.id} className="border-b border-border">
                <td className={td}>{x.name}</td>
                <td className={cn(td, "text-muted")}>{x.kind === "personal" ? "Personal (reimburse)" : x.kind}</td>
                <td className={cn(td, "font-mono text-muted")}>{x.accountCode}</td>
                <td className={cn(td, "font-mono")}>{x.last4 || "—"}</td>
                <td className={cn(td, "text-right")}>
                  {x.isDefault ? <span className="text-xs text-ok">Default for receipts</span> : canEdit && x.kind !== "personal" ? (
                    <button type="button" className={btn} onClick={() => setDefault.mutate({ id: x.id, name: x.name, kind: x.kind, accountCode: x.accountCode, last4: x.last4 })}>Make default</button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {canEdit ? (
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); addSrc.mutate(); }}>
            <input className={cn(input, "min-w-40 flex-1")} placeholder="Name, e.g. Company card 2" value={src.name} onChange={(e) => setSrc({ ...src, name: e.target.value })} aria-label="Source name" />
            <select className={input} value={src.kind} onChange={(e) => {
              const kind = e.target.value as typeof src.kind;
              setSrc({ ...src, kind, accountCode: kind === "card" ? "2061" : kind === "cash" ? "1020" : kind === "personal" ? "2100" : "1000" });
            }} aria-label="Kind">
              <option value="card">Card</option><option value="cash">Cash</option><option value="personal">Personal (reimburse)</option><option value="bank">Bank</option>
            </select>
            <input className={cn(input, "w-24 font-mono")} placeholder="Account" value={src.accountCode} onChange={(e) => setSrc({ ...src, accountCode: e.target.value })} aria-label="GL account" />
            <input className={cn(input, "w-20 font-mono")} placeholder="Last 4" maxLength={4} value={src.last4} onChange={(e) => setSrc({ ...src, last4: e.target.value.replace(/\D/g, "") })} aria-label="Last 4" />
            <button type="submit" className={btnPrimary} disabled={!src.name || addSrc.isPending}>Add source</button>
          </form>
        ) : null}
        <Err error={addSrc.error ?? setDefault.error} />
      </Card>
      <Card title="Labor rates">
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b border-border"><th className={th}>Person</th><th className={cn(th, "text-right")}>Wage</th><th className={cn(th, "text-right")}>Burden</th><th className={th} /></tr></thead>
          <tbody>
            {(s.data?.people ?? []).map((p) => (
              <tr key={p.userId} className="border-b border-border">
                <td className={td}>{p.name}{p.isOwner ? <span className="ml-2 text-xs text-subtle">owner · {st.ownerTime === "rate" ? `$${st.ownerRate}/h` : "left out"}</span> : null}</td>
                <td className={cn(td, "text-right font-mono")}>{p.isOwner ? "—" : p.wage === null ? <span className="text-warn">not set</span> : `$${p.wage.toFixed(2)}/h`}</td>
                <td className={cn(td, "text-right font-mono text-muted")}>{p.isOwner ? "—" : p.burdenPct === null ? `${st.laborBurdenPct}% (shop)` : `${p.burdenPct}%`}</td>
                <td className={cn(td, "text-right")}>
                  {canEdit && !p.isOwner ? <button type="button" className={btn} onClick={() => setWage({ userId: p.userId, wage: p.wage === null ? "" : String(p.wage), burdenPct: p.burdenPct === null ? "" : String(p.burdenPct) })}>Set</button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {wage ? (
          <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); saveWage.mutate(); }}>
            <input className={cn(input, "w-28 text-right font-mono")} placeholder="$/hour" value={wage.wage} onChange={(e) => setWage({ ...wage, wage: e.target.value })} aria-label="Wage per hour" />
            <input className={cn(input, "w-28 text-right font-mono")} placeholder="Burden % (blank = shop)" value={wage.burdenPct} onChange={(e) => setWage({ ...wage, burdenPct: e.target.value })} aria-label="Burden percent" />
            <button type="submit" className={btnPrimary} disabled={saveWage.isPending}>Save rate</button>
            <button type="button" className={btn} onClick={() => setWage(null)}>Cancel</button>
          </form>
        ) : null}
        <Err error={saveWage.error} />
      </Card>
    </div>
  );
}

/** Overview card: post job labor from time entries. */
export function LaborCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const run = useMutation({ mutationFn: () => postLaborCost({ data: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ["books"] }) });
  const r = run.data;
  return (
    <Card title="Labor" right={canEdit ? <button type="button" className={btnPrimary} disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? "Posting…" : "Post labor from time"}</button> : null}>
      <p className="text-sm text-muted">Job time × wage × (1 + burden), by job, cost code and category. Changed hours are updated on the next run.</p>
      {r ? (
        <p className="mt-2 text-sm">
          <span className="text-ok">Posted {r.posted}, updated {r.updated}.</span>
          {r.skippedOwner ? <span className="text-muted"> Owner time left out: {r.skippedOwner}.</span> : null}
          {r.noJob ? <span className="text-muted"> Not on a job: {r.noJob}.</span> : null}
          {r.missingRate.length ? <span className="text-warn"> No wage set for {r.missingRate.length} {r.missingRate.length === 1 ? "person" : "people"} (Settings).</span> : null}
        </p>
      ) : null}
      <Err error={run.error} />
    </Card>
  );
}

export function ReimbursementsCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const owed = useQuery({ queryKey: ["books", "owed"], queryFn: () => getReimbursements() });
  const [pay, setPay] = useState<{ employeeId: number; amount: string; ref: string } | null>(null);
  const run = useMutation({
    mutationFn: () => payBackEmployee({ data: { employeeId: pay!.employeeId, amount: pay!.amount, reference: pay!.ref, paidOn: today() } }),
    onSuccess: () => { setPay(null); void qc.invalidateQueries({ queryKey: ["books"] }); },
  });
  const rows = owed.data ?? [];
  return (
    <Card title="Owed to employees" right={<span className="font-mono text-sm">{usd(rows.reduce((t, r) => t + r.owedCents, 0))}</span>}>
      <Err error={owed.error} />
      <ul className="space-y-1 text-sm">
        {rows.map((r) => (
          <li key={r.employeeId ?? 0} className="flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1">
            <span>{r.name}</span>
            <span className="flex items-center gap-2">
              <span className="font-mono">{usd(r.owedCents)}</span>
              {canEdit && r.employeeId ? <button type="button" className={btn} onClick={() => setPay({ employeeId: r.employeeId!, amount: fromCents(r.owedCents), ref: "" })}>Pay back</button> : null}
            </span>
          </li>
        ))}
        {!rows.length ? <li className="text-muted">Nobody is owed for receipts.</li> : null}
      </ul>
      {pay ? (
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
          <input className={cn(input, "w-32 text-right font-mono")} value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} aria-label="Amount" />
          <input className={cn(input, "w-40")} placeholder="Check # / ref" value={pay.ref} onChange={(e) => setPay({ ...pay, ref: e.target.value })} aria-label="Reference" />
          <button type="submit" className={btnPrimary} disabled={run.isPending}>Pay from checking</button>
          <button type="button" className={btn} onClick={() => setPay(null)}>Cancel</button>
        </form>
      ) : null}
      <Err error={run.error} />
    </Card>
  );
}

/** "Paid with" picker in the receipt pop-up. */
export function PaidWithPicker({ line, canEdit }: { line: JobCostLine; canEdit: boolean }) {
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ["books", "settings"], queryFn: () => getBookSettings(), enabled: canEdit });
  const set = useMutation({
    mutationFn: (sourceId: number) =>
      setReceiptPaidWith({ data: line.expenseId ? { expenseId: line.expenseId, sourceId } : { accountItemId: line.accountItemId!, sourceId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["books"] }),
  });
  if (!canEdit || (!line.expenseId && !line.accountItemId)) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">Paid with</span>
      <select className={cn(input, "h-8")} defaultValue="" disabled={set.isPending} onChange={(e) => e.target.value && set.mutate(Number(e.target.value))} aria-label="Paid with">
        <option value="">Change…</option>
        {(s.data?.sources ?? []).filter((x) => x.active).map((x) => (
          <option key={x.id} value={x.id}>{x.name}{x.last4 ? ` ····${x.last4}` : ""}</option>
        ))}
      </select>
      {set.isSuccess ? <span className="text-xs text-ok">Saved</span> : null}
      <Err error={set.error} />
    </div>
  );
}
