import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MajorStepUp } from "@/components/major-step-up";
import { cn } from "@/lib/cn";
import type { ImportKind, Mapping, SourceFormat } from "@/lib/accounting-import-core";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { discardImportBatch, getImportPreview, getImports, runImport, saveImportMapping, saveImportMappingTemplate, uploadImport } from "@/lib/accounting-import";
import { Card, Err } from "@/components/account-books-more";
import { btn, btnPrimary, input, td, th, usd } from "@/lib/account-ui";

/** Import: stage a file, map its columns, preview with validation, then commit. */

const KIND_LABEL: Record<ImportKind, string> = {
  accounts: "Chart of accounts",
  vendors: "Vendors",
  customers: "Customers",
  open_ap: "Open bills (AP)",
  open_ar: "Open invoices (AR)",
  opening_tb: "Opening trial balance",
};
const ORDER: ImportKind[] = ["accounts", "vendors", "customers", "open_ap", "open_ar", "opening_tb"];

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function ImportTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const d = useQuery({ queryKey: ["acct", "imports"], queryFn: () => getImports() });
  const [kind, setKind] = useState<ImportKind>("accounts");
  const [format, setFormat] = useState<SourceFormat>("qbo");
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [asOf, setAsOf] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [batchId, setBatchId] = useState<number | null>(null);
  const upload = useMutation({
    mutationFn: async () => uploadImport({ data: { kind, filename: file!.name, base64: await toBase64(file!), sourceFormat: format, templateId, asOf: asOf || null } }),
    onSuccess: (r) => { setBatchId(r.batchId); void qc.invalidateQueries({ queryKey: ["acct", "imports"] }); },
  });
  const templates = (d.data?.templates ?? []).filter((t) => t.kind === kind);
  return (
    <div className="space-y-4">
      {canEdit ? (
        <Card title="Import into the books">
          <p className="mb-3 text-sm text-muted">
            Bring in your old books in this order: chart of accounts, vendors, customers, open bills and invoices, then the opening trial balance.
            CSV, Excel and QuickBooks Desktop IIF files work. Nothing is saved until you click Import.
            Other modules (CRM, jobs, time, the roster) use Import on the Account menu.
          </p>
          <div className="flex flex-wrap items-end gap-2" data-help="account-import-file">
            <label className="text-xs text-muted">What
              <select className={cn(input, "mt-1 block")} value={kind} onChange={(e) => { setKind(e.target.value as ImportKind); setTemplateId(null); }}>
                {ORDER.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </label>
            <label className="text-xs text-muted">From
              <select className={cn(input, "mt-1 block")} value={format} onChange={(e) => setFormat(e.target.value as SourceFormat)}>
                {Object.entries(d.data?.formats ?? {}).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </label>
            <label className="text-xs text-muted">Mapping
              <select className={cn(input, "mt-1 block")} value={templateId ?? ""} onChange={(e) => setTemplateId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">Match columns by name</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            {kind === "opening_tb" ? (
              <label className="text-xs text-muted">Balances as of
                <input type="date" className={cn(input, "mt-1 block")} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
              </label>
            ) : null}
            <input type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.iif" className="text-sm text-muted file:mr-2 file:h-9 file:rounded-md file:border file:border-border file:bg-raised file:px-3 file:text-fg"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="File" />
            <button className={btnPrimary} disabled={!file || upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? "Reading…" : "Upload"}</button>
          </div>
          <Err error={upload.error} />
        </Card>
      ) : null}
      {batchId ? <BatchView key={batchId} batchId={batchId} canEdit={canEdit} onDone={() => qc.invalidateQueries({ queryKey: ["acct"] })} /> : null}
      <Card title="Imports">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-border text-left"><th className={th}>File</th><th className={th}>What</th><th className={cn(th, "text-right")}>Rows</th><th className={th}>Status</th><th className={th} /></tr></thead>
          <tbody>
            {(d.data?.batches ?? []).map((b) => (
              <tr key={b.id} className="border-b border-border">
                <td className={td}>{b.filename}</td><td className={cn(td, "text-muted")}>{KIND_LABEL[b.kind]}</td>
                <td className={cn(td, "text-right font-mono")}>{b.rowCount}</td>
                <td className={cn(td, b.status === "committed" ? "text-ok" : "text-muted")}>
                  {b.status === "committed" ? `Imported ${b.summary.imported ?? 0}, skipped ${b.summary.skipped ?? 0}${b.summary.errors ? `, ${b.summary.errors} with errors` : ""}` : b.status}
                </td>
                <td className={cn(td, "text-right")}>{b.status !== "discarded" ? <button className={btn} onClick={() => setBatchId(b.id)}>Open</button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Err error={d.error} />
      </Card>
    </div>
  );
}

function BatchView({ batchId, canEdit, onDone }: { batchId: number; canEdit: boolean; onDone: () => void }) {
  const qc = useQueryClient();
  const key = ["acct", "import", batchId];
  const d = useQuery({ queryKey: key, queryFn: () => getImportPreview({ data: { batchId } }) });
  const [draft, setDraft] = useState<Mapping | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [tplName, setTplName] = useState("");
  const [skipErrors, setSkipErrors] = useState(false);
  const [grant, setGrant] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const map = useMutation({ mutationFn: () => saveImportMapping({ data: { batchId, mapping: draft ?? d.data!.mapping, asOf } }), onSuccess: () => { setDraft(null); void refresh(); } });
  const tpl = useMutation({ mutationFn: () => saveImportMappingTemplate({ data: { batchId, name: tplName } }), onSuccess: () => { setTplName(""); void qc.invalidateQueries({ queryKey: ["acct", "imports"] }); } });
  const run = useMutation({
    mutationFn: () => runImport({ data: { batchId, skipErrors, grantId: grant ?? "" } }),
    onSuccess: (row) => {
      const noted = majorCommitNote(grant, row.proof, `Imported ${row.imported}, skipped ${row.skipped}.`);
      setGrant(null);
      setOutcome(noted);
      if (!noted.ok) return;
      void refresh();
      onDone();
    },
  });
  const discard = useMutation({ mutationFn: () => discardImportBatch({ data: { batchId } }), onSuccess: () => { void refresh(); onDone(); } });
  if (d.error) return <Card title="Import"><Err error={d.error} /></Card>;
  if (!d.data) return <Card title="Import"><p className="text-sm text-muted">Reading the file…</p></Card>;
  const p = d.data;
  const mapping = draft ?? p.mapping;
  const staged = p.batch.status === "staged" && canEdit;
  const dirty = draft !== null || asOf !== null;
  const o = p.opening;
  return (
    <>
      <Card title={`${KIND_LABEL[p.batch.kind]} · ${p.batch.filename}`} right={<span className="text-xs text-subtle">{p.batch.rowCount} rows · {p.batch.status}</span>}>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Columns</h3>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" data-help="account-import-map">
          {p.fields.map((f) => (
            <label key={f.key} className="flex items-center justify-between gap-2 text-sm">
              <span className={cn(f.required && mapping[f.key] == null ? "text-danger" : "text-fg")}>{f.label}{f.required ? " *" : ""}</span>
              <select className={cn(input, "w-48")} disabled={!staged} value={mapping[f.key] ?? ""} onChange={(e) => setDraft({ ...mapping, [f.key]: e.target.value === "" ? null : Number(e.target.value) })}>
                <option value="">Not in file</option>
                {p.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
              </select>
            </label>
          ))}
          {p.batch.kind === "opening_tb" ? (
            <label className="flex items-center justify-between gap-2 text-sm">
              <span className={cn(!(asOf ?? p.batch.asOf) && "text-danger")}>Balances as of *</span>
              <input type="date" className={cn(input, "w-48")} disabled={!staged} value={asOf ?? p.batch.asOf ?? ""} onChange={(e) => setAsOf(e.target.value)} />
            </label>
          ) : null}
        </div>
        {staged ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <button className={btnPrimary} disabled={!dirty || map.isPending} onClick={() => map.mutate()}>Check again</button>
            <input className={cn(input, "w-56")} placeholder="Save mapping as, e.g. QuickBooks A/R aging" value={tplName} onChange={(e) => setTplName(e.target.value)} />
            <button className={btn} disabled={!tplName || dirty || tpl.isPending} onClick={() => tpl.mutate()}>Save mapping</button>
          </div>
        ) : null}
        <Err error={map.error || tpl.error} />
      </Card>

      {o ? (
        <Card title="Opening balances (dry run)">
          <p className="mb-2 text-sm text-muted">
            This is what will post on {o.asOf ?? "the date above"}. Receivables and payables already carried by imported open invoices and bills are skipped here.
            Anything that doesn't balance goes to 3950 Opening balance equity.
          </p>
          <table className="w-full text-sm">
            <thead><tr className="border-b border-border text-left"><th className={th}>Account</th><th className={cn(th, "text-right")}>Debit</th><th className={cn(th, "text-right")}>Credit</th><th className={th} /></tr></thead>
            <tbody>
              {o.lines.map((l) => (
                <tr key={l.code} className={cn("border-b border-border", l.action !== "post" && "text-subtle")}>
                  <td className={td}><span className="mr-2 font-mono">{l.code}</span>{l.name}</td>
                  <td className={cn(td, "text-right font-mono")}>{l.debitCents ? usd(l.debitCents) : ""}</td>
                  <td className={cn(td, "text-right font-mono")}>{l.creditCents ? usd(l.creditCents) : ""}</td>
                  <td className={cn(td, "text-xs")}>{l.note}</td>
                </tr>
              ))}
              {o.offsetCents ? (
                <tr className="border-b border-border">
                  <td className={td}><span className="mr-2 font-mono">3950</span>Opening balance equity</td>
                  <td className={cn(td, "text-right font-mono")}>{o.offsetCents < 0 ? usd(-o.offsetCents) : ""}</td>
                  <td className={cn(td, "text-right font-mono")}>{o.offsetCents > 0 ? usd(o.offsetCents) : ""}</td>
                  <td className={cn(td, "text-xs text-muted")}>Balancing line</td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {o.controls.length ? (
            <div className="mt-3 text-sm">
              {o.controls.map((c) => (
                <p key={c.code} className={c.differenceCents ? "text-warn" : "text-muted"}>
                  {c.code} {c.name}: trial balance {usd(c.trialBalanceCents)}, open items {usd(c.openItemsCents)}
                  {c.differenceCents ? ` — off by ${usd(c.differenceCents)}; check the aging report.` : " — ties out."}
                </p>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card
        title="Preview"
        right={<span className="text-sm"><span className="text-ok">{p.counts.create} to import</span> · <span className="text-muted">{p.counts.skip} already on file</span> · <span className={p.counts.error ? "text-danger" : "text-muted"}>{p.counts.error} with errors</span></span>}
      >
        <div className="overflow-x-auto" data-help="account-import-preview">
          <table className="w-full text-xs">
            <thead><tr className="border-b border-border text-left"><th className={th}>Row</th>{p.fields.map((f) => <th key={f.key} className={th}>{f.label}</th>)}<th className={th}>Result</th></tr></thead>
            <tbody>
              {p.rows.map((r) => (
                <tr key={r.rowNo} className="border-b border-border">
                  <td className={cn(td, "font-mono text-muted")}>{r.rowNo}</td>
                  {p.fields.map((f) => <td key={f.key} className={td}>{r.values[f.key]}</td>)}
                  <td className={cn(td, r.action === "error" ? "text-danger" : r.action === "skip" ? "text-subtle" : "text-ok")}>
                    {r.action === "error" ? r.errors.join(" ") : r.action === "skip" ? r.note : "Import"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {staged ? (
          <div className="mt-3 grid max-w-xl gap-3" data-help="account-import-commit">
            {p.counts.error ? (
              <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={skipErrors} onChange={(e) => setSkipErrors(e.target.checked)} />Leave out the {p.counts.error} rows with errors</label>
            ) : null}
            <MajorStepUp action="accounting.import" scope={String(batchId)} onGrant={setGrant} idPrefix="acct-import" />
            <div className="flex flex-wrap items-center gap-3">
              <button className={btnPrimary} disabled={dirty || grant === null || run.isPending || (!!p.counts.error && !skipErrors) || (p.batch.kind === "opening_tb" && !p.batch.asOf)} onClick={() => run.mutate()}>
                {p.batch.kind === "opening_tb" ? "Post opening balances" : `Import ${p.counts.create} rows`}
              </button>
              <button className={btn} disabled={discard.isPending} onClick={() => discard.mutate()}>Discard</button>
            </div>
          </div>
        ) : null}
        {outcome ? <p className={outcome.ok ? "mt-2 text-sm text-ok" : "mt-2 text-sm text-danger"}>{outcome.text}</p> : null}
        <Err error={run.error || discard.error} />
      </Card>
    </>
  );
}
