import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PaneModal } from "@/components/ui/pane-frame";
import { cn } from "@/lib/cn";
import { PHONE_TAPS } from "@/lib/tap";
import { CATEGORY_ACCOUNT, fromCents, type JobCostLine } from "@/lib/accounting-core";
import { LaborCard, PaidWithPicker, ReimbursementsCard, ReportsTab, SettingsTab } from "@/components/account-books-more";
import { BillingTab } from "@/components/account-books-progress";
import { SalesTaxCard, TaxReportCard } from "@/components/account-books-tax";
import { ImportTab } from "@/components/account-books-import";
import { releaseSubRetainage } from "@/lib/accounting-books";
import {
  addBill,
  addBillPayment,
  addInvoice,
  addInvoicePayment,
  getBooksRights,
  getChart,
  getJobCostDetail,
  getJobCosts,
  getJournal,
  getOverhead,
  getOverview,
  getPayables,
  getReceivables,
  listBookJobs,
  makeCustomersFromJobs,
  releaseInvoiceRetainage,
  setReceiptCode,
  syncBookReceipts,
} from "@/lib/accounting";

export const BOOK_TABS = ["overview", "jobs", "overhead", "ap", "ar", "billing", "reports", "chart", "journal", "import", "settings"] as const;
export type BookTab = (typeof BOOK_TABS)[number];
const TAB_LABEL: Record<BookTab, string> = {
  overview: "Overview",
  jobs: "Job costs",
  overhead: "Overhead",
  ap: "AP",
  ar: "AR",
  billing: "Progress billing",
  reports: "Reports",
  chart: "Chart of accounts",
  journal: "Journal",
  import: "Import",
  settings: "Settings",
};
const CATEGORIES = Object.keys(CATEGORY_ACCOUNT);

export function usd(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

const input = "h-9 rounded-md border border-border bg-bg px-2 text-sm text-fg placeholder:text-subtle focus:border-border-strong focus:outline-none";
const btn = "h-9 rounded-md border border-border px-3 text-sm text-fg hover:bg-raised disabled:opacity-50";
const btnPrimary = "h-9 rounded-md bg-primary px-3 text-sm font-medium text-primary-fg hover:opacity-90 disabled:opacity-50";
const th = "py-2 pr-3 text-xs font-medium uppercase tracking-wide text-muted";
const td = "py-2 pr-3 align-top";

function Card({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="min-w-0 max-w-full rounded-lg border border-border bg-surface p-4">
      <div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-sm font-semibold text-fg">{title}</h2>
        {right ? <div className="min-w-0 break-words">{right}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, cents, note, tone }: { label: string; cents: number; note?: string; tone?: "ok" | "warn" }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-3">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p className={cn("mt-1 font-mono text-lg", tone === "warn" ? "text-warn" : tone === "ok" ? "text-ok" : "text-fg")}>{usd(cents)}</p>
      {note ? <p className="mt-0.5 text-xs text-subtle">{note}</p> : null}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-2xl overflow-auto rounded-lg border border-border-strong bg-surface p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-fg">{title}</h3>
          <button type="button" className={btn} onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        {children}
      </div>
    </PaneModal>
  );
}

function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="mt-2 text-sm text-danger">{error instanceof Error ? error.message : String(error)}</p>;
}

function fileUrl(documentId: number) {
  return `/api/acct-file?doc=${documentId}`;
}

/** The scanned receipt behind a ledger line: photo inline (PDF opens in a new tab), plus the posting detail. */
function ReceiptPopup({
  line,
  codes,
  canEdit,
  onClose,
}: {
  line: JobCostLine;
  codes?: { id: number; code: string; description: string }[];
  canEdit: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const isPdf = /\.pdf$/i.test(line.filename);
  const setCode = useMutation({
    mutationFn: (costCodeId: number | null) => setReceiptCode({ data: { expenseId: line.expenseId!, costCodeId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["books"] }),
  });
  return (
    <Modal title={`${line.vendor || "Receipt"} · ${usd(line.amountCents)}`} onClose={onClose}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <dt className="text-muted">Date</dt>
        <dd className="font-mono">{line.date}</dd>
        <dt className="text-muted">Account</dt>
        <dd>
          <span className="font-mono">{line.accountCode}</span> {line.accountName}
        </dd>
        <dt className="text-muted">Category</dt>
        <dd>{line.category || "—"}</dd>
        <dt className="text-muted">Cost code</dt>
        <dd>
          {canEdit && codes && line.expenseId ? (
            <select
              className={cn(input, "h-8")}
              value={line.costCodeId ?? ""}
              disabled={setCode.isPending}
              onChange={(e) => setCode.mutate(e.target.value ? Number(e.target.value) : null)}
              aria-label="Cost code"
            >
              <option value="">None</option>
              {codes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} {c.description}
                </option>
              ))}
            </select>
          ) : (
            <span className="font-mono">{line.costCode || "—"}</span>
          )}
        </dd>
      </dl>
      <ErrorLine error={setCode.error} />
      <PaidWithPicker line={line} canEdit={canEdit} />
      <div className="mt-4 rounded-md border border-border bg-bg p-2">
        {line.documentId ? (
          isPdf ? (
            <a className={btn + " inline-flex items-center"} href={fileUrl(line.documentId)} target="_blank" rel="noreferrer">
              Open {line.filename}
            </a>
          ) : (
            <a href={fileUrl(line.documentId)} target="_blank" rel="noreferrer" title="Open full size">
              <img src={fileUrl(line.documentId)} alt={line.filename} className="mx-auto max-h-[60vh] rounded object-contain" />
            </a>
          )
        ) : (
          <p className="p-3 text-sm text-muted">No scan on this line (entered by hand).</p>
        )}
      </div>
    </Modal>
  );
}

function LineTable({ lines, onOpen, showCode = true }: { lines: JobCostLine[]; onOpen: (l: JobCostLine) => void; showCode?: boolean }) {
  return (
    <div className="min-w-0 max-w-full">
      <ul className="space-y-2 sm:hidden">
        {lines.map((l) => (
          <li key={l.lineId}>
            <button type="button" className="flex min-h-11 w-full min-w-0 flex-col items-start gap-0.5 rounded-md border border-border px-3 py-2 text-left" onClick={() => onOpen(l)}>
              <span className="w-full break-words text-sm font-medium">{l.vendor || l.memo || "Receipt"}</span>
              <span className="w-full break-words font-mono text-xs text-muted">
                {l.date} · {usd(l.amountCents)}
                {showCode && l.costCode ? ` · ${l.costCode}` : ""}
                {l.category ? ` · ${l.category}` : ""}
              </span>
              <span className="text-xs text-muted">{l.documentId ? "View receipt" : l.accountCode}</span>
            </button>
          </li>
        ))}
        {!lines.length ? <li className="py-3 text-sm text-muted">Nothing posted yet.</li> : null}
      </ul>
      <div className="hidden overflow-x-auto sm:block">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className={th}>Date</th>
            <th className={th}>Vendor</th>
            {showCode ? <th className={th}>Cost code</th> : null}
            <th className={th}>Category</th>
            <th className={th}>Account</th>
            <th className={cn(th, "text-right")}>Amount</th>
            <th className={th}>Receipt</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.lineId} className="cursor-pointer border-b border-border hover:bg-raised" onClick={() => onOpen(l)}>
              <td className={cn(td, "font-mono")}>{l.date}</td>
              <td className={td}>{l.vendor || l.memo}</td>
              {showCode ? <td className={cn(td, "font-mono")}>{l.costCode || <span className="text-subtle">—</span>}</td> : null}
              <td className={td}>{l.category}</td>
              <td className={cn(td, "font-mono text-muted")}>{l.accountCode}</td>
              <td className={cn(td, "text-right font-mono")}>{usd(l.amountCents)}</td>
              <td className={td}>{l.documentId ? <span className="text-trace">View</span> : <span className="text-subtle">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!lines.length ? <p className="py-3 text-sm text-muted">Nothing posted yet.</p> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- tabs

function OverviewTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const o = useQuery({ queryKey: ["books", "overview"], queryFn: () => getOverview() });
  const sync = useMutation({ mutationFn: () => syncBookReceipts(), onSuccess: () => qc.invalidateQueries({ queryKey: ["books"] }) });
  const d = o.data;
  return (
    <div className="space-y-4">
      <ErrorLine error={o.error} />
      {d ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Cash" cents={d.cashCents} />
            <Stat label="Owed to us (AR)" cents={d.arCents} note={d.retainageArCents ? `+ ${usd(d.retainageArCents)} retainage held` : undefined} />
            <Stat label="We owe (AP)" cents={d.apCents} tone={d.apCents ? "warn" : undefined} />
            <Stat label="Receipts to clear" cents={d.receiptsClearingCents} note="Card, cash and reimbursements" />
            <Stat label="Job cost" cents={d.jobCostCents} />
            <Stat label="Overhead" cents={d.overheadCents} />
            <Stat label="Revenue" cents={d.revenueCents} />
            <Stat label="Net" cents={d.netCents} tone={d.netCents >= 0 ? "ok" : "warn"} />
          </div>
          <Card
            title="Receipts"
            right={
              canEdit ? (
                <button type="button" className={btnPrimary} disabled={sync.isPending || !d.unpostedReceipts} onClick={() => sync.mutate()}>
                  {sync.isPending ? "Posting…" : `Post ${d.unpostedReceipts} receipt${d.unpostedReceipts === 1 ? "" : "s"}`}
                </button>
              ) : null
            }
          >
            <p className="text-sm text-muted">
              {d.unpostedReceipts
                ? `${d.unpostedReceipts} accepted receipt${d.unpostedReceipts === 1 ? " is" : "s are"} not in the books yet. New receipts post on their own when Expense accepts them.`
                : "Every accepted receipt is in the books."}
            </p>
            {sync.data ? <p className="mt-2 text-sm text-ok">Posted {sync.data.posted}{sync.data.failed ? `, ${sync.data.failed} need a look` : ""}.</p> : null}
            <ErrorLine error={sync.error} />
          </Card>
          <LaborCard canEdit={canEdit} />
          <p className={cn("text-xs", d.balanced ? "text-ok" : "text-danger")}>
            {d.balanced ? "Books balance: total debits equal total credits." : "Books are out of balance. Tell the developer."}
          </p>
        </>
      ) : o.isLoading ? (
        <p className="text-sm text-muted">Loading the books…</p>
      ) : null}
    </div>
  );
}

function JobsTab({ canEdit }: { canEdit: boolean }) {
  const jobs = useQuery({ queryKey: ["books", "jobs"], queryFn: () => getJobCosts() });
  const allJobs = useQuery({ queryKey: ["books", "job-list"], queryFn: () => listBookJobs() });
  const [picked, setPicked] = useState<number | null>(null);
  const projectId = picked ?? jobs.data?.[0]?.projectId ?? null;
  const detail = useQuery({
    queryKey: ["books", "job", projectId],
    queryFn: () => getJobCostDetail({ data: { projectId: projectId! } }),
    enabled: projectId !== null,
  });
  const [open, setOpen] = useState<JobCostLine | null>(null);
  const groups = useMemo(() => {
    const m = new Map<string, { label: string; cents: number; lines: JobCostLine[] }>();
    for (const l of detail.data?.lines ?? []) {
      const key = `${l.costCode || "~"}|${l.category}`;
      const cc = detail.data?.codes.find((c) => c.id === l.costCodeId);
      const label = `${l.costCode ? `${l.costCode}${cc?.description ? ` · ${cc.description}` : ""}` : "No cost code"} — ${l.category || "Uncategorized"}`;
      const g = m.get(key) ?? { label, cents: 0, lines: [] };
      g.cents += l.amountCents;
      g.lines.push(l);
      m.set(key, g);
    }
    return [...m.values()].sort((a, b) => b.cents - a.cents);
  }, [detail.data]);
  const jobRows = jobs.data ?? [];
  const extra = (allJobs.data ?? []).filter((j) => !jobRows.some((r) => r.projectId === j.id));
  const current = jobRows.find((j) => j.projectId === projectId);
  const total = (detail.data?.lines ?? []).reduce((s, l) => s + l.amountCents, 0);
  return (
    <div className="grid min-w-0 max-w-full gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <Card title="Jobs">
        <ErrorLine error={jobs.error} />
        <ul className="space-y-1">
          {jobRows.map((j) => (
            <li key={j.projectId}>
              <button
                type="button"
                onClick={() => setPicked(j.projectId)}
                className={cn("flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-sm", j.projectId === projectId ? "border-primary/40 bg-raised" : "border-transparent hover:bg-raised")}
              >
                <span className="min-w-0">
                  <span className="block font-mono text-xs text-muted">{j.number}</span>
                  <span className="block truncate" title={j.name}>{j.name}</span>
                </span>
                <span className="shrink-0 font-mono text-xs">{usd(j.costCents)}</span>
              </button>
            </li>
          ))}
        </ul>
        {extra.length ? (
          <select className={cn(input, "mt-3 w-full")} value="" onChange={(e) => e.target.value && setPicked(Number(e.target.value))} aria-label="Other jobs">
            <option value="">Other jobs (no costs yet)…</option>
            {extra.map((j) => (
              <option key={j.id} value={j.id}>
                {j.number} {j.name}
              </option>
            ))}
          </select>
        ) : null}
        {!jobRows.length && !extra.length ? <p className="text-sm text-muted">No job costs yet.</p> : null}
      </Card>
      <div className="min-w-0 max-w-full space-y-4">
        {projectId ? (
          <>
            <Card title={current ? `${current.number} · ${current.name}` : "Job"} right={<span className="font-mono text-sm">{usd(total)} cost{current?.billedCents ? ` · ${usd(current.billedCents)} billed` : ""}</span>}>
              {groups.map((g) => (
                <details key={g.label} open className="mb-3 rounded-md border border-border">
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0 break-words">{g.label}</span>
                    <span className="shrink-0 font-mono">{usd(g.cents)}</span>
                  </summary>
                  <div className="px-3 pb-2">
                    <LineTable lines={g.lines} onOpen={setOpen} showCode={false} />
                  </div>
                </details>
              ))}
              {!groups.length && !detail.isLoading ? <p className="text-sm text-muted">No costs on this job yet.</p> : null}
              <ErrorLine error={detail.error} />
            </Card>
            <Card title="Cost codes">
              <p className="mb-2 text-xs text-muted">Cost codes are made on the Job screen (1–10 letters, numbers, dashes or dots). Open a receipt here to put it on a code.</p>
              <ul className="flex flex-wrap gap-2">
                {(detail.data?.codes ?? []).map((c) => (
                  <li key={c.id} className="rounded-md border border-border px-2 py-1 text-sm">
                    <span className="font-mono">{c.code}</span> <span className="text-muted">{c.description}</span>
                  </li>
                ))}
                {!detail.data?.codes.length ? <li className="text-sm text-subtle">None on this job yet.</li> : null}
              </ul>
            </Card>
          </>
        ) : null}
      </div>
      {open ? <ReceiptPopup line={open} codes={detail.data?.codes} canEdit={canEdit} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function OverheadTab({ canEdit }: { canEdit: boolean }) {
  const lines = useQuery({ queryKey: ["books", "overhead"], queryFn: () => getOverhead() });
  const [open, setOpen] = useState<JobCostLine | null>(null);
  const byAcct = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines.data ?? []) m.set(`${l.accountCode} ${l.accountName}`, (m.get(`${l.accountCode} ${l.accountName}`) ?? 0) + l.amountCents);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [lines.data]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {byAcct.map(([k, c]) => (
          <Stat key={k} label={k.replace(/^\d+ Overhead: /, "")} cents={c} />
        ))}
      </div>
      <Card title="Overhead (costs with no job)">
        <ErrorLine error={lines.error} />
        <LineTable lines={lines.data ?? []} onOpen={setOpen} showCode={false} />
      </Card>
      {open ? <ReceiptPopup line={open} canEdit={canEdit} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function JobSelect({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const jobs = useQuery({ queryKey: ["books", "job-list"], queryFn: () => listBookJobs() });
  return (
    <select className={input} value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} aria-label="Job">
      <option value="">No job (overhead)</option>
      {(jobs.data ?? []).map((j) => (
        <option key={j.id} value={j.id}>
          {j.number} {j.name}
        </option>
      ))}
    </select>
  );
}

function ApTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const ap = useQuery({ queryKey: ["books", "ap"], queryFn: () => getPayables() });
  const blank = { vendorName: "", billNo: "", billDate: today(), projectId: null as number | null, category: "Material", amount: "", retainage: "" };
  const [f, setF] = useState(blank);
  const [paying, setPaying] = useState<{ id: number; amount: string; ref: string } | null>(null);
  const done = () => qc.invalidateQueries({ queryKey: ["books"] });
  const add = useMutation({ mutationFn: () => addBill({ data: { ...f, retainage: f.retainage || 0 } }), onSuccess: () => { setF(blank); void done(); } });
  const pay = useMutation({
    mutationFn: () => addBillPayment({ data: { billId: paying!.id, amount: paying!.amount, reference: paying!.ref, paidOn: today() } }),
    onSuccess: () => { setPaying(null); void done(); },
  });
  const releaseSub = useMutation({ mutationFn: (billId: number) => releaseSubRetainage({ data: { billId } }), onSuccess: done });
  const bills = ap.data?.bills ?? [];
  const now = today();
  return (
    <div className="space-y-4">
      {canEdit ? (
        <Card title="Enter a bill">
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
            <input className={cn(input, "min-w-40 flex-1")} placeholder="Vendor" list="acct-vendors" value={f.vendorName} onChange={(e) => setF({ ...f, vendorName: e.target.value })} aria-label="Vendor" />
            <datalist id="acct-vendors">{(ap.data?.vendors ?? []).map((v) => <option key={v.id} value={v.name} />)}</datalist>
            <input className={cn(input, "w-28")} placeholder="Bill #" value={f.billNo} onChange={(e) => setF({ ...f, billNo: e.target.value })} aria-label="Bill number" />
            <input className={cn(input, "w-40")} type="date" value={f.billDate} onChange={(e) => setF({ ...f, billDate: e.target.value })} aria-label="Bill date" />
            <JobSelect value={f.projectId} onChange={(projectId) => setF({ ...f, projectId })} />
            <select className={input} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} aria-label="Category">
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
            <input className={cn(input, "w-28 text-right font-mono")} inputMode="decimal" placeholder="Amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} aria-label="Amount" />
            <input className={cn(input, "w-28 text-right font-mono")} inputMode="decimal" placeholder="Retainage" value={f.retainage} onChange={(e) => setF({ ...f, retainage: e.target.value })} aria-label="Retainage held" />
            <button type="submit" className={btnPrimary} disabled={!f.vendorName || !f.amount || add.isPending}>Add bill</button>
          </form>
          <ErrorLine error={add.error} />
        </Card>
      ) : null}
      <Card title="Bills" right={<span className="font-mono text-sm">{usd(bills.reduce((s, b) => s + b.openCents, 0))} open</span>}>
        <ErrorLine error={ap.error} />
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className={th}>Vendor</th><th className={th}>Bill</th><th className={th}>Due</th><th className={th}>Job</th>
                <th className={cn(th, "text-right")}>Amount</th><th className={cn(th, "text-right")}>Retainage</th><th className={cn(th, "text-right")}>Open</th><th className={th} />
              </tr>
            </thead>
            <tbody>
              {bills.map((b) => (
                <tr key={b.id} className="border-b border-border">
                  <td className={td}>{b.vendor}</td>
                  <td className={cn(td, "font-mono")}>{b.billNo || `#${b.id}`}{b.documentId ? <a className="ml-2 text-trace" href={fileUrl(b.documentId)} target="_blank" rel="noreferrer">scan</a> : null}</td>
                  <td className={cn(td, "font-mono", b.status === "open" && b.dueDate < now ? "text-danger" : "")}>{b.dueDate}</td>
                  <td className={cn(td, "font-mono text-muted")}>{b.jobNumber || "—"}</td>
                  <td className={cn(td, "text-right font-mono")}>{usd(b.amountCents)}</td>
                  <td className={cn(td, "text-right font-mono text-muted")}>{b.retainageCents ? usd(b.retainageCents) : "—"}</td>
                  <td className={cn(td, "text-right font-mono")}>{b.status === "paid" ? <span className="text-ok">Paid</span> : usd(b.openCents)}</td>
                  <td className={cn(td, "text-right")}>
                    {canEdit && b.status === "open" && b.openCents > 0 ? (
                      <button type="button" className={btn} onClick={() => setPaying({ id: b.id, amount: fromCents(b.openCents), ref: "" })}>Pay</button>
                    ) : null}
                    {canEdit && b.status === "open" && b.openCents === 0 && b.retainageCents > b.retainageReleasedCents ? (
                      <button type="button" className={btn} disabled={releaseSub.isPending} onClick={() => releaseSub.mutate(b.id)}>Release retainage</button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!bills.length ? <p className="py-3 text-sm text-muted">No bills yet.</p> : null}
        </div>
      </Card>
      <ReimbursementsCard canEdit={canEdit} />
      <Card title="Vendors">
        <ul className="grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {(ap.data?.vendors ?? []).map((v) => (
            <li key={v.id} className="flex justify-between gap-2 rounded-md border border-border px-2 py-1">
              <span className="truncate">{v.name}{v.is1099 ? <span className="ml-1 text-xs text-warn">1099</span> : null}</span>
              <span className="font-mono text-muted">{v.openCents ? usd(v.openCents) : ""}</span>
            </li>
          ))}
        </ul>
      </Card>
      {paying ? (
        <Modal title="Pay bill" onClose={() => setPaying(null)}>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); pay.mutate(); }}>
            <input className={cn(input, "w-32 text-right font-mono")} value={paying.amount} onChange={(e) => setPaying({ ...paying, amount: e.target.value })} aria-label="Payment amount" />
            <input className={cn(input, "w-40")} placeholder="Check # / ref" value={paying.ref} onChange={(e) => setPaying({ ...paying, ref: e.target.value })} aria-label="Reference" />
            <button type="submit" className={btnPrimary} disabled={pay.isPending}>Record payment from checking</button>
          </form>
          <ErrorLine error={pay.error} />
        </Modal>
      ) : null}
    </div>
  );
}

function ArTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const ar = useQuery({ queryKey: ["books", "ar"], queryFn: () => getReceivables() });
  const blank = { customerName: "", projectId: null as number | null, kind: "progress" as "standard" | "progress", invoiceDate: today(), amount: "", retainagePct: "10", materialsBase: "" };
  const [f, setF] = useState(blank);
  const [paying, setPaying] = useState<{ id: number; amount: string; ref: string } | null>(null);
  const done = () => qc.invalidateQueries({ queryKey: ["books"] });
  const fromJobs = useMutation({ mutationFn: () => makeCustomersFromJobs(), onSuccess: done });
  const add = useMutation({ mutationFn: () => addInvoice({ data: { ...f, materialsBase: f.materialsBase || undefined } }), onSuccess: () => { setF(blank); void done(); } });
  const pay = useMutation({
    mutationFn: () => addInvoicePayment({ data: { invoiceId: paying!.id, amount: paying!.amount, reference: paying!.ref, receivedOn: today() } }),
    onSuccess: () => { setPaying(null); void done(); },
  });
  const release = useMutation({ mutationFn: (invoiceId: number) => releaseInvoiceRetainage({ data: { invoiceId } }), onSuccess: done });
  const invoices = ar.data?.invoices ?? [];
  const now = today();
  return (
    <div className="space-y-4">
      {canEdit ? (
        <Card title="New invoice" right={<button type="button" className={btn} disabled={fromJobs.isPending} onClick={() => fromJobs.mutate()}>Add customers from jobs</button>}>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
            <input className={cn(input, "min-w-40 flex-1")} placeholder="Customer" list="acct-customers" value={f.customerName} onChange={(e) => setF({ ...f, customerName: e.target.value })} aria-label="Customer" />
            <datalist id="acct-customers">{(ar.data?.customers ?? []).map((c) => <option key={c.id} value={c.name} />)}</datalist>
            <JobSelect value={f.projectId} onChange={(projectId) => setF({ ...f, projectId })} />
            <select className={input} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as "standard" | "progress" })} aria-label="Kind">
              <option value="progress">Progress billing</option>
              <option value="standard">Standard</option>
            </select>
            <input className={cn(input, "w-40")} type="date" value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} aria-label="Invoice date" />
            <input className={cn(input, "w-28 text-right font-mono")} inputMode="decimal" placeholder="Amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} aria-label="Amount" />
            <input className={cn(input, "w-32 text-right font-mono")} inputMode="decimal" placeholder="Materials part" title="For sales tax on materials or labor only" value={f.materialsBase} onChange={(e) => setF({ ...f, materialsBase: e.target.value })} aria-label="Materials part" />
            <label className="flex items-center gap-1 text-sm text-muted">
              <input className={cn(input, "w-16 text-right font-mono")} inputMode="decimal" value={f.retainagePct} onChange={(e) => setF({ ...f, retainagePct: e.target.value })} aria-label="Retainage percent" />% retainage
            </label>
            <button type="submit" className={btnPrimary} disabled={!f.customerName || !f.amount || add.isPending}>Create invoice</button>
          </form>
          {fromJobs.data ? <p className="mt-2 text-sm text-ok">Added {fromJobs.data.made} customer{fromJobs.data.made === 1 ? "" : "s"}.</p> : null}
          <ErrorLine error={add.error ?? fromJobs.error} />
        </Card>
      ) : null}
      <Card title="Invoices" right={<span className="font-mono text-sm">{usd(invoices.reduce((s, i) => s + i.openCents, 0))} due · {usd(invoices.reduce((s, i) => s + i.retainageCents - i.retainageReleasedCents, 0))} retainage held</span>}>
        <ErrorLine error={ar.error ?? release.error} />
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className={th}>Invoice</th><th className={th}>Customer</th><th className={th}>Job</th><th className={th}>Due</th>
                <th className={cn(th, "text-right")}>Amount</th><th className={cn(th, "text-right")}>Retainage</th><th className={cn(th, "text-right")}>Due now</th><th className={th} />
              </tr>
            </thead>
            <tbody>
              {invoices.map((i) => {
                const held = i.retainageCents - i.retainageReleasedCents;
                return (
                  <tr key={i.id} className="border-b border-border">
                    <td className={cn(td, "font-mono")}>{i.invoiceNo}{i.kind === "progress" ? <span className="ml-1 text-xs text-subtle">progress</span> : null}</td>
                    <td className={td}>{i.customer}</td>
                    <td className={cn(td, "font-mono text-muted")}>{i.jobNumber || "—"}</td>
                    <td className={cn(td, "font-mono", i.openCents > 0 && i.dueDate < now ? "text-danger" : "")}>{i.dueDate}</td>
                    <td className={cn(td, "text-right font-mono")}>{usd(i.amountCents)}</td>
                    <td className={cn(td, "text-right font-mono text-muted")}>{i.retainageCents ? `${usd(i.retainageCents)}${held ? " held" : " released"}` : "—"}</td>
                    <td className={cn(td, "text-right font-mono")}>{i.status === "paid" ? <span className="text-ok">Paid</span> : usd(i.openCents)}</td>
                    <td className={cn(td, "whitespace-nowrap text-right")}>
                      {canEdit && i.openCents > 0 ? <button type="button" className={btn} onClick={() => setPaying({ id: i.id, amount: fromCents(i.openCents), ref: "" })}>Receive</button> : null}
                      {canEdit && held > 0 && i.openCents === 0 ? <button type="button" className={cn(btn, "ml-1")} disabled={release.isPending} onClick={() => release.mutate(i.id)}>Release retainage</button> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!invoices.length ? <p className="py-3 text-sm text-muted">No invoices yet.</p> : null}
        </div>
      </Card>
      {paying ? (
        <Modal title="Receive payment" onClose={() => setPaying(null)}>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); pay.mutate(); }}>
            <input className={cn(input, "w-32 text-right font-mono")} value={paying.amount} onChange={(e) => setPaying({ ...paying, amount: e.target.value })} aria-label="Payment amount" />
            <input className={cn(input, "w-40")} placeholder="Check # / ref" value={paying.ref} onChange={(e) => setPaying({ ...paying, ref: e.target.value })} aria-label="Reference" />
            <button type="submit" className={btnPrimary} disabled={pay.isPending}>Deposit to checking</button>
          </form>
          <ErrorLine error={pay.error} />
        </Modal>
      ) : null}
    </div>
  );
}

const TYPE_ORDER = ["asset", "liability", "equity", "income", "expense"] as const;
const TYPE_LABEL: Record<string, string> = { asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses" };

function ChartTab() {
  const chart = useQuery({ queryKey: ["books", "chart"], queryFn: () => getChart() });
  const rows = chart.data ?? [];
  return (
    <Card title="Chart of accounts">
      <ErrorLine error={chart.error} />
      <div className="overflow-x-auto">
        <table className="w-full max-w-4xl text-left text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className={th}>Code</th><th className={th}>Account</th><th className={th}>Kind</th>
              <th className={cn(th, "text-right")}>Debits</th><th className={cn(th, "text-right")}>Credits</th><th className={cn(th, "text-right")}>Balance</th>
            </tr>
          </thead>
          {TYPE_ORDER.map((t) => (
            <tbody key={t}>
              <tr><td colSpan={6} className="pt-4 pb-1 text-xs font-semibold uppercase tracking-wide text-muted">{TYPE_LABEL[t]}</td></tr>
              {rows.filter((r) => r.type === t).map((r) => (
                <tr key={r.id} className="border-b border-border">
                  <td className={cn(td, "font-mono")}>{r.code}</td>
                  <td className={td}>{r.name}</td>
                  <td className={cn(td, "text-xs text-subtle")}>{r.subtype.replace(/_/g, " ")}</td>
                  <td className={cn(td, "text-right font-mono text-muted")}>{r.debitCents ? usd(r.debitCents) : ""}</td>
                  <td className={cn(td, "text-right font-mono text-muted")}>{r.creditCents ? usd(r.creditCents) : ""}</td>
                  <td className={cn(td, "text-right font-mono")}>{r.debitCents || r.creditCents ? usd(r.balanceCents) : ""}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </Card>
  );
}

function JournalTab() {
  const j = useQuery({ queryKey: ["books", "journal"], queryFn: () => getJournal() });
  return (
    <Card title="Journal (read-only, newest first)">
      <ErrorLine error={j.error} />
      <div className="space-y-3">
        {(j.data ?? []).map((e) => (
          <div key={e.id} className="rounded-md border border-border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-sm">
              <span><span className="font-mono text-muted">#{e.id} · {e.date}</span> {e.memo}</span>
              <span className="text-xs text-subtle">{e.source.replace(/_/g, " ")}</span>
            </div>
            <table className="w-full text-left text-sm">
              <tbody>
                {e.lines.map((l, i) => (
                  <tr key={i}>
                    <td className={cn(td, "pl-3 font-mono", l.creditCents ? "pl-8" : "")}>{l.accountCode}</td>
                    <td className={td}>{l.accountName}</td>
                    <td className={cn(td, "font-mono text-xs text-muted")}>{[l.jobNumber, l.costCode, l.category].filter(Boolean).join(" · ")}</td>
                    <td className={cn(td, "text-right font-mono")}>{l.debitCents ? usd(l.debitCents) : ""}</td>
                    <td className={cn(td, "pr-3 text-right font-mono")}>{l.creditCents ? usd(l.creditCents) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {!j.data?.length && !j.isLoading ? <p className="text-sm text-muted">No entries yet.</p> : null}
      </div>
    </Card>
  );
}

export function AccountBooks({ tab, onTab }: { tab: BookTab; onTab: (t: BookTab) => void }) {
  const rights = useQuery({ queryKey: ["books", "rights"], queryFn: () => getBooksRights() });
  const canEdit = Boolean(rights.data?.canEdit);
  if (rights.data && !rights.data.ready) {
    return (
      <div className="rounded-lg border border-warn/40 bg-surface p-4 text-sm" data-help="account-books" role="status">
        <p className="font-semibold text-warn">Accounting tables not ready</p>
        <p className="mt-1 text-muted">The books are not set up on this deployment yet. They are created when this change reaches production.</p>
      </div>
    );
  }
  if (rights.isError) return <p className="text-sm text-warn">{rights.error instanceof Error ? rights.error.message : "Books did not load."}</p>;
  return (
    <div className={cn("space-y-4", PHONE_TAPS)} data-help="account-books">
      <div role="tablist" aria-label="Accounting" className="flex gap-2 overflow-x-auto pb-1">
        {BOOK_TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => onTab(t)}
            className={cn("h-9 shrink-0 rounded-md border px-3 text-sm whitespace-nowrap", tab === t ? "border-primary/40 bg-raised text-fg" : "border-border text-muted hover:text-fg")}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
        {!canEdit && rights.data ? <span className="ml-auto self-center text-xs text-subtle">View only</span> : null}
      </div>
      {tab === "overview" ? <OverviewTab canEdit={canEdit} /> : null}
      {tab === "jobs" ? <JobsTab canEdit={canEdit} /> : null}
      {tab === "overhead" ? <OverheadTab canEdit={canEdit} /> : null}
      {tab === "ap" ? <ApTab canEdit={canEdit} /> : null}
      {tab === "ar" ? <ArTab canEdit={canEdit} /> : null}
      {tab === "billing" ? <BillingTab canEdit={canEdit} /> : null}
      {tab === "reports" ? <ReportsTab /> : null}
      {tab === "reports" ? <TaxReportCard /> : null}
      {tab === "settings" ? <SettingsTab canEdit={canEdit} /> : null}
      {tab === "settings" ? <SalesTaxCard canEdit={canEdit} /> : null}
      {tab === "chart" ? <ChartTab /> : null}
      {tab === "journal" ? <JournalTab /> : null}
      {tab === "import" ? <ImportTab canEdit={canEdit} /> : null}
    </div>
  );
}
