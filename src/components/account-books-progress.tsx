import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/cn";
import { listBookJobs } from "@/lib/accounting";
import type { ProgressDocument, TemplateFormat, TemplateInput } from "@/lib/accounting-progress-core";
import {
  addJobSovLine,
  addPayApp,
  buildJobSov,
  getInvoiceTemplates,
  getPayAppDoc,
  getProgress,
  saveInvoiceTemplate,
  setCustomerInvoiceTemplate,
} from "@/lib/accounting-progress";
import { Card, Err } from "@/components/account-books-more";
import { PrintButton } from "@/components/print-button";
import { btn, btnPrimary, input, td, th, today, usd } from "@/lib/account-ui";

/** Progress billing: schedule of values per job, pay applications, AIA G702/G703 and other templates. */

const FORMAT_LABEL: Record<TemplateFormat, string> = { g702: "AIA G702/G703", simple: "Simple", detailed: "Detailed" };

export function BillingTab({ canEdit }: { canEdit: boolean }) {
  const jobs = useQuery({ queryKey: ["acct", "book-jobs"], queryFn: () => listBookJobs() });
  const [projectId, setProjectId] = useState<number>(0);
  const pid = projectId || jobs.data?.[0]?.id || 0;
  return (
    <div className="space-y-4">
      <Card
        title="Progress billing"
        right={
          <select className={input} value={pid} onChange={(e) => setProjectId(Number(e.target.value))} aria-label="Job">
            {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.number} {j.name}</option>)}
          </select>
        }
      >
        {pid ? <JobBilling projectId={pid} canEdit={canEdit} /> : <p className="text-sm text-muted">No jobs yet.</p>}
      </Card>
      <TemplatesCard canEdit={canEdit} />
    </div>
  );
}

function JobBilling({ projectId, canEdit }: { projectId: number; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ["acct", "progress", projectId];
  const d = useQuery({ queryKey: key, queryFn: () => getProgress({ data: { projectId } }) });
  const [amounts, setAmounts] = useState<Record<number, { work: string; stored: string }>>({});
  const [periodTo, setPeriodTo] = useState(today());
  const [extra, setExtra] = useState({ description: "", amount: "" });
  const [open, setOpen] = useState<number | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["acct"] });
  const build = useMutation({ mutationFn: () => buildJobSov({ data: { projectId } }), onSuccess: refresh });
  const add = useMutation({
    mutationFn: () => addJobSovLine({ data: { projectId, description: extra.description, amount: extra.amount, source: "change_order" } }),
    onSuccess: () => { setExtra({ description: "", amount: "" }); refresh(); },
  });
  const bill = useMutation({
    mutationFn: () => addPayApp({ data: { projectId, periodTo, lines: Object.entries(amounts).map(([id, a]) => ({ sovId: Number(id), work: a.work || 0, stored: a.stored || 0 })) } }),
    onSuccess: (r) => { setAmounts({}); setOpen(r.invoiceId); refresh(); },
  });
  const sov = d.data?.sov ?? [];
  const thisTotal = Object.values(amounts).reduce((a, x) => a + Math.round((Number(x.work) || 0) * 100) + Math.round((Number(x.stored) || 0) * 100), 0);
  return (
    <div className="space-y-4">
      {sov.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted">No schedule of values yet. Build it from the estimate's sections (marked up by overhead and profit) and approved change orders.</p>
          {canEdit ? <button className={btnPrimary} disabled={build.isPending} onClick={() => build.mutate()}>Build from estimate</button> : null}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-border text-left">
              <th className={th}>#</th><th className={th}>Description</th><th className={cn(th, "text-right")}>Scheduled</th>
              <th className={cn(th, "text-right")}>Billed to date</th><th className={cn(th, "text-right")}>Balance</th>
              {canEdit ? <><th className={cn(th, "text-right")}>Work this period</th><th className={cn(th, "text-right")}>Stored</th></> : null}
            </tr></thead>
            <tbody>
              {sov.map((s) => (
                <tr key={s.id} className="border-b border-border">
                  <td className={cn(td, "font-mono text-muted")}>{s.lineNo}</td>
                  <td className={td}>{s.description}{s.source === "change_order" ? <span className="ml-2 text-xs text-subtle">change order</span> : null}</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(s.scheduledCents)}</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(s.previousCents)}</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(s.balanceCents)}</td>
                  {canEdit ? (
                    <>
                      <td className={cn(td, "text-right")}>
                        <input className={cn(input, "w-28 text-right")} inputMode="decimal" placeholder="0.00" value={amounts[s.id]?.work ?? ""}
                          onChange={(e) => setAmounts({ ...amounts, [s.id]: { stored: amounts[s.id]?.stored ?? "", work: e.target.value } })} />
                      </td>
                      <td className={cn(td, "text-right")}>
                        <input className={cn(input, "w-24 text-right")} inputMode="decimal" placeholder="0.00" value={amounts[s.id]?.stored ?? ""}
                          onChange={(e) => setAmounts({ ...amounts, [s.id]: { work: amounts[s.id]?.work ?? "", stored: e.target.value } })} />
                      </td>
                    </>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {canEdit ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="text-xs text-muted">Period to <input type="date" className={input} value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} /></label>
              <span className="text-sm text-muted">This application: <span className="font-mono text-fg">{usd(thisTotal)}</span></span>
              <button className={btnPrimary} disabled={bill.isPending || thisTotal <= 0} onClick={() => bill.mutate()}>Create pay application</button>
              <span className="mx-2 h-6 w-px bg-border" />
              <input className={cn(input, "w-56")} placeholder="Change order, e.g. CO-3 Gutters" value={extra.description} onChange={(e) => setExtra({ ...extra, description: e.target.value })} />
              <input className={cn(input, "w-28")} inputMode="decimal" placeholder="Amount" value={extra.amount} onChange={(e) => setExtra({ ...extra, amount: e.target.value })} />
              <button className={btn} disabled={add.isPending || !extra.description} onClick={() => add.mutate()}>Add line</button>
            </div>
          ) : null}
        </div>
      )}
      <Err error={build.error || add.error || bill.error || d.error} />
      {(d.data?.apps ?? []).length ? (
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Pay applications</h3>
          <div className="flex flex-wrap gap-2">
            {d.data!.apps.map((a) => (
              <button key={a.invoiceId} className={cn(btn, open === a.invoiceId && "border-primary/40 bg-raised")} onClick={() => setOpen(open === a.invoiceId ? null : a.invoiceId)}>
                #{a.applicationNo} · {a.invoiceNo} · {usd(a.amountCents)} · {a.status}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {open ? <PayAppView invoiceId={open} /> : null}
    </div>
  );
}

function Row({ n, label, cents, strong }: { n: string; label: string; cents: number; strong?: boolean }) {
  return (
    <tr className="border-b border-border">
      <td className={cn(td, "w-8 font-mono text-muted")}>{n}</td>
      <td className={cn(td, strong && "font-medium")}>{label}</td>
      <td className={cn(td, "text-right font-mono", strong && "font-medium")}>{usd(cents)}</td>
    </tr>
  );
}

function PayAppView({ invoiceId }: { invoiceId: number }) {
  const d = useQuery({ queryKey: ["acct", "payapp", invoiceId], queryFn: () => getPayAppDoc({ data: { invoiceId } }) });
  if (d.error) return <Err error={d.error} />;
  if (!d.data) return <p className="text-sm text-muted">Loading…</p>;
  return <PayAppDocument doc={d.data} />;
}

export function PayAppDocument({ doc }: { doc: ProgressDocument }) {
  const t = doc.template;
  const g = doc.g702;
  return (
    <div className="rounded-lg border border-border bg-bg p-4 print:border-0">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted">{t.format === "g702" ? "Application and certificate for payment" : "Progress invoice"}</div>
          <div className="text-base font-semibold text-fg">{doc.customer} · {doc.jobNumber} {doc.project}</div>
        </div>
        <div className="text-right text-sm text-muted">
          <div>Application #{doc.applicationNo} · {doc.invoiceNo}</div>
          <div>Period to {doc.periodTo} · {FORMAT_LABEL[t.format]}</div>
        </div>
      </div>
      {t.format === "g702" ? (
        <table className="mb-4 w-full text-sm">
          <tbody>
            <Row n="1" label="Original contract sum" cents={g.originalCents} />
            <Row n="2" label="Net change by change orders" cents={g.changeOrderCents} />
            <Row n="3" label="Contract sum to date" cents={g.contractSumCents} />
            <Row n="4" label={`Total completed and stored to date (${g.percentComplete}%)`} cents={g.completedStoredCents} />
            <Row n="5" label={`Retainage (${doc.retainagePct}%)`} cents={g.retainageCents} />
            <Row n="6" label="Total earned less retainage" cents={g.earnedLessRetainageCents} />
            <Row n="7" label="Less previous certificates for payment" cents={g.previousCertificatesCents} />
            <Row n="8" label="Current payment due" cents={g.currentDueCents} strong />
            {doc.taxCents ? <Row n="" label="Sales tax this period" cents={doc.taxCents} /> : null}
            {doc.taxCents ? <Row n="" label="Total due with tax" cents={g.currentDueCents + doc.taxCents} strong /> : null}
            <Row n="9" label="Balance to finish, including retainage" cents={g.balanceToFinishCents} />
          </tbody>
        </table>
      ) : null}
      {t.format !== "simple" ? (
        <div className="overflow-x-auto">
          {t.format === "g702" ? <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Continuation sheet (G703)</div> : null}
          <table className="w-full text-xs">
            <thead><tr className="border-b border-border text-left">
              <th className={th}>Item</th><th className={th}>Description of work</th><th className={cn(th, "text-right")}>Scheduled value</th>
              {t.showPrevious ? <th className={cn(th, "text-right")}>Previous</th> : null}
              <th className={cn(th, "text-right")}>This period</th><th className={cn(th, "text-right")}>Stored</th>
              <th className={cn(th, "text-right")}>Completed &amp; stored</th><th className={cn(th, "text-right")}>%</th>
              <th className={cn(th, "text-right")}>Balance</th>{t.showRetainage ? <th className={cn(th, "text-right")}>Retainage</th> : null}
            </tr></thead>
            <tbody>
              {doc.rows.map((r) => (
                <tr key={r.lineNo} className="border-b border-border">
                  <td className={cn(td, "font-mono")}>{r.lineNo}</td><td className={td}>{r.description}</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(r.scheduledCents)}</td>
                  {t.showPrevious ? <td className={cn(td, "text-right font-mono")}>{usd(r.previousCents)}</td> : null}
                  <td className={cn(td, "text-right font-mono")}>{usd(r.workCents)}</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(r.storedCents)}</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(r.totalCents)}</td>
                  <td className={cn(td, "text-right font-mono")}>{r.percent}%</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(r.balanceCents)}</td>
                  {t.showRetainage ? <td className={cn(td, "text-right font-mono")}>{usd(r.retainageCents)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {t.format !== "g702" ? (
        <table className="mt-3 ml-auto text-sm">
          <tbody>
            <tr><td className={td}>This period</td><td className={cn(td, "text-right font-mono")}>{usd(doc.amountCents)}</td></tr>
            {t.showRetainage ? <tr><td className={td}>Less retainage ({doc.retainagePct}%)</td><td className={cn(td, "text-right font-mono")}>−{usd(doc.retainageThisCents)}</td></tr> : null}
            {doc.taxCents ? <tr><td className={td}>Sales tax</td><td className={cn(td, "text-right font-mono")}>{usd(doc.taxCents)}</td></tr> : null}
            <tr><td className={cn(td, "font-medium")}>Amount due</td><td className={cn(td, "text-right font-mono font-medium")}>{usd(doc.amountCents + doc.taxCents - doc.retainageThisCents)}</td></tr>
          </tbody>
        </table>
      ) : null}
      {t.footer ? <p className="mt-3 whitespace-pre-wrap text-xs text-muted">{t.footer}</p> : null}
      <div className="mt-3 print:hidden"><PrintButton /></div>
    </div>
  );
}

function TemplatesCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const d = useQuery({ queryKey: ["acct", "invoice-templates"], queryFn: () => getInvoiceTemplates() });
  const [form, setForm] = useState({ name: "", format: "detailed" as TemplateFormat, footer: "" });
  const refresh = () => qc.invalidateQueries({ queryKey: ["acct", "invoice-templates"] });
  const save = useMutation({
    mutationFn: (x: TemplateInput) => saveInvoiceTemplate({ data: x }),
    onSuccess: () => { setForm({ name: "", format: "detailed", footer: "" }); refresh(); },
  });
  const assign = useMutation({ mutationFn: (x: { customerId: number; templateId: number | null }) => setCustomerInvoiceTemplate({ data: x }), onSuccess: refresh });
  const templates = d.data?.templates ?? [];
  return (
    <Card title="Invoice templates">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-border text-left"><th className={th}>Name</th><th className={th}>Format</th><th className={th}>Shows</th><th className={th} /></tr></thead>
        <tbody>
          {templates.map((t) => (
            <tr key={t.id} className="border-b border-border">
              <td className={td}>{t.name}</td>
              <td className={cn(td, "text-muted")}>{FORMAT_LABEL[t.format]}</td>
              <td className={cn(td, "text-muted")}>{[t.showPrevious && "previous billed", t.showRetainage && "retainage"].filter(Boolean).join(", ") || "—"}</td>
              <td className={cn(td, "text-right")}>
                {t.isDefault ? <span className="text-xs text-subtle">Shop default</span> : canEdit ? (
                  <button className={btn} onClick={() => save.mutate({ id: t.id, name: t.name, format: t.format, showPrevious: t.showPrevious, showRetainage: t.showRetainage, footer: t.footer, isDefault: true })}>Make default</button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <input className={cn(input, "w-56")} placeholder="Template name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <select className={input} value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value as TemplateFormat })}>
            {(Object.keys(FORMAT_LABEL) as TemplateFormat[]).map((f) => <option key={f} value={f}>{FORMAT_LABEL[f]}</option>)}
          </select>
          <input className={cn(input, "min-w-0 flex-1")} placeholder="Footer, e.g. remit-to and terms" value={form.footer} onChange={(e) => setForm({ ...form, footer: e.target.value })} />
          <button className={btnPrimary} disabled={!form.name || save.isPending} onClick={() => save.mutate(form)}>Add template</button>
        </div>
      ) : null}
      {(d.data?.customers ?? []).length ? (
        <div className="mt-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Template per customer</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {d.data!.customers.map((c) => (
              <label key={c.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate">{c.name}</span>
                <select className={input} disabled={!canEdit} value={c.templateId ?? ""} onChange={(e) => assign.mutate({ customerId: c.id, templateId: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">Shop default</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            ))}
          </div>
        </div>
      ) : null}
      <Err error={save.error || assign.error || d.error} />
    </Card>
  );
}
