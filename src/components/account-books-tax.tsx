import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/cn";
import type { AppliesTo } from "@/lib/accounting-tax-core";
import { getTaxReport, getTaxSetup, saveCustomerExemption, saveSalesTaxRate, saveTaxSetup } from "@/lib/accounting-tax";
import { Card, Err } from "@/components/account-books-more";
import { btn, btnPrimary, input, td, th, today, usd } from "@/lib/account-ui";

/** Sales tax: what the shop taxes, rates by jurisdiction, customer exemptions, and the tax report. */

const APPLIES: Record<AppliesTo, string> = { all: "Whole invoice", materials: "Materials only", labor: "Labor only" };

export function SalesTaxCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const d = useQuery({ queryKey: ["acct", "tax"], queryFn: () => getTaxSetup() });
  const refresh = () => qc.invalidateQueries({ queryKey: ["acct", "tax"] });
  const setup = useMutation({ mutationFn: (x: { collectOnInvoices?: boolean; trackOnPurchases?: boolean }) => saveTaxSetup({ data: x }), onSuccess: refresh });
  const [rate, setRate] = useState({ name: "", jurisdiction: "", ratePct: "", appliesTo: "all" as AppliesTo, isDefault: true });
  const addRate = useMutation({ mutationFn: () => saveSalesTaxRate({ data: rate }), onSuccess: () => { setRate({ ...rate, name: "", jurisdiction: "", ratePct: "" }); refresh(); } });
  const [editing, setEditing] = useState<{ customerId: number; taxExempt: boolean; certNo: string; expires: string } | null>(null);
  const exempt = useMutation({ mutationFn: () => saveCustomerExemption({ data: { ...editing!, expires: editing!.expires || null } }), onSuccess: () => { setEditing(null); refresh(); } });
  const s = d.data?.settings;
  const now = today();
  return (
    <Card title="Sales tax">
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" disabled={!canEdit} checked={!!s?.collectOnInvoices} onChange={(e) => setup.mutate({ collectOnInvoices: e.target.checked })} />
          Charge sales tax on invoices
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" disabled={!canEdit} checked={!!s?.trackOnPurchases} onChange={(e) => setup.mutate({ trackOnPurchases: e.target.checked })} />
          Track tax paid on materials
        </label>
      </div>
      <table className="mt-3 w-full text-sm">
        <thead><tr className="border-b border-border text-left"><th className={th}>Rate</th><th className={th}>Jurisdiction</th><th className={cn(th, "text-right")}>%</th><th className={th}>Applies to</th><th className={th} /></tr></thead>
        <tbody>
          {(d.data?.rates ?? []).map((r) => (
            <tr key={r.id} className={cn("border-b border-border", !r.active && "opacity-50")}>
              <td className={td}>{r.name}</td><td className={cn(td, "text-muted")}>{r.jurisdiction || "—"}</td>
              <td className={cn(td, "text-right font-mono")}>{r.ratePct}</td><td className={cn(td, "text-muted")}>{APPLIES[r.appliesTo]}</td>
              <td className={cn(td, "text-right text-xs text-subtle")}>{r.isDefault ? "Default" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <input className={cn(input, "w-40")} placeholder="Name, e.g. Texas" value={rate.name} onChange={(e) => setRate({ ...rate, name: e.target.value })} />
          <input className={cn(input, "w-36")} placeholder="Jurisdiction" value={rate.jurisdiction} onChange={(e) => setRate({ ...rate, jurisdiction: e.target.value })} />
          <input className={cn(input, "w-20 text-right")} inputMode="decimal" placeholder="%" value={rate.ratePct} onChange={(e) => setRate({ ...rate, ratePct: e.target.value })} />
          <select className={input} value={rate.appliesTo} onChange={(e) => setRate({ ...rate, appliesTo: e.target.value as AppliesTo })}>
            {(Object.keys(APPLIES) as AppliesTo[]).map((k) => <option key={k} value={k}>{APPLIES[k]}</option>)}
          </select>
          <label className="flex items-center gap-1 text-sm text-muted"><input type="checkbox" checked={rate.isDefault} onChange={(e) => setRate({ ...rate, isDefault: e.target.checked })} />Default</label>
          <button className={btnPrimary} disabled={!rate.name || !rate.ratePct || addRate.isPending} onClick={() => addRate.mutate()}>Add rate</button>
        </div>
      ) : null}
      <h3 className="mt-4 mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Exempt customers</h3>
      <table className="w-full text-sm">
        <thead><tr className="border-b border-border text-left"><th className={th}>Customer</th><th className={th}>Certificate</th><th className={th}>Expires</th><th className={th} /></tr></thead>
        <tbody>
          {(d.data?.customers ?? []).map((c) => editing?.customerId === c.id ? (
            <tr key={c.id} className="border-b border-border">
              <td className={td}><label className="flex items-center gap-2"><input type="checkbox" checked={editing.taxExempt} onChange={(e) => setEditing({ ...editing, taxExempt: e.target.checked })} />{c.name}</label></td>
              <td className={td}><input className={cn(input, "w-36")} placeholder="Cert no." value={editing.certNo} onChange={(e) => setEditing({ ...editing, certNo: e.target.value })} /></td>
              <td className={td}><input className={input} type="date" value={editing.expires} onChange={(e) => setEditing({ ...editing, expires: e.target.value })} /></td>
              <td className={cn(td, "text-right")}><button className={btnPrimary} disabled={exempt.isPending} onClick={() => exempt.mutate()}>Save</button></td>
            </tr>
          ) : (
            <tr key={c.id} className="border-b border-border">
              <td className={td}>{c.name}</td>
              <td className={cn(td, c.taxExempt ? "text-fg" : "text-subtle")}>{c.taxExempt ? c.certNo : "Taxable"}</td>
              <td className={cn(td, "font-mono", c.taxExempt && c.expires && c.expires < now ? "text-danger" : "text-muted")}>{c.taxExempt ? c.expires ?? "No expiry" : ""}</td>
              <td className={cn(td, "text-right")}>{canEdit ? <button className={btn} onClick={() => setEditing({ customerId: c.id, taxExempt: c.taxExempt, certNo: c.certNo, expires: c.expires ?? "" })}>Edit</button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Err error={d.error || setup.error || addRate.error || exempt.error} />
    </Card>
  );
}

export function TaxReportCard() {
  const [range, setRange] = useState({ from: today().slice(0, 8) + "01", to: today() });
  const d = useQuery({ queryKey: ["acct", "tax-report", range], queryFn: () => getTaxReport({ data: range }) });
  const r = d.data;
  return (
    <Card
      title="Sales tax by jurisdiction"
      right={
        <div className="flex gap-2">
          <input type="date" className={input} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
          <input type="date" className={input} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
        </div>
      }
    >
      <table className="w-full text-sm">
        <thead><tr className="border-b border-border text-left">
          <th className={th}>Jurisdiction</th><th className={cn(th, "text-right")}>Rate</th><th className={cn(th, "text-right")}>Taxable</th>
          <th className={cn(th, "text-right")}>Billed</th><th className={cn(th, "text-right")}>Collected</th>
        </tr></thead>
        <tbody>
          {(r?.lines ?? []).map((l) => (
            <tr key={`${l.jurisdiction}${l.ratePct}`} className="border-b border-border">
              <td className={td}>{l.jurisdiction || "—"}</td><td className={cn(td, "text-right font-mono")}>{l.ratePct}%</td>
              <td className={cn(td, "text-right font-mono")}>{usd(l.taxableCents)}</td><td className={cn(td, "text-right font-mono")}>{usd(l.taxCents)}</td>
              <td className={cn(td, "text-right font-mono")}>{usd(l.collectedCents)}</td>
            </tr>
          ))}
          <tr>
            <td className={cn(td, "font-medium")} colSpan={3}>Total</td>
            <td className={cn(td, "text-right font-mono font-medium")}>{usd(r?.billedCents ?? 0)}</td>
            <td className={cn(td, "text-right font-mono font-medium")}>{usd(r?.collectedCents ?? 0)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-xs text-subtle">Exempt sales {usd(r?.exemptSalesCents ?? 0)} · Tax paid on purchases {usd(r?.paidOnPurchasesCents ?? 0)}. Billed is by invoice date (accrual); collected is the tax share of payments received (cash).</p>
      <Err error={d.error} />
    </Card>
  );
}
