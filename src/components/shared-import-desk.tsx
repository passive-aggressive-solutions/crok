import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MajorStepUp } from "@/components/major-step-up";
import { StepConfirm } from "@/components/step-confirm";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { cn } from "@/lib/cn";
import { input } from "@/lib/account-ui";
import {
  discardSharedImport,
  getSharedImportPreview,
  getSharedImports,
  runSharedImport,
  saveSharedImportMapping,
  undoSharedImport,
  uploadSharedImport,
} from "@/lib/shared-import";
import {
  SHARED_FIELDS,
  SHARED_FORMATS,
  SHARED_KIND_LABEL,
  SHARED_KINDS,
  type SharedFormat,
  type SharedKind,
} from "@/lib/shared-import-meta";

type Step = "choose" | "file" | "map" | "preview" | "done";

const STEPS: Step[] = ["choose", "file", "map", "preview", "done"];

function message(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function sameMap(a: Record<string, number | null>, b: Record<string, number | null>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if ((a[key] ?? null) !== (b[key] ?? null)) return false;
  return true;
}

/** One step on screen at a time. Upload, Import and Undo are their own verbs. Mapping uses the save bar. */
export function SharedImportDesk({ onLive, onEstimating, openBatchId }: { onLive?: () => void; onEstimating?: () => void; openBatchId?: number | null }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["shared-import"], queryFn: () => getSharedImports() });
  const [step, setStep] = useState<Step>("choose");
  const [kind, setKind] = useState<SharedKind>("crm_companies");
  const [format, setFormat] = useState<SharedFormat>("crok");
  const [file, setFile] = useState<File | null>(null);
  const [projectNumber, setProjectNumber] = useState("");
  const [jobNumber, setJobNumber] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [recruitJob, setRecruitJob] = useState("");
  const [extra, setExtra] = useState<File | null>(null);
  const [codeTarget, setCodeTarget] = useState<"job" | "template">("job");
  const [batchId, setBatchId] = useState<number | null>(null);
  const [savedMap, setSavedMap] = useState<Record<string, number | null>>({});
  const [draftMap, setDraftMap] = useState<Record<string, number | null>>({});
  const [headers, setHeaders] = useState<string[]>([]);
  const [grant, setGrant] = useState<string | null>(null);
  const [undoAsk, setUndoAsk] = useState(false);
  const [doneNote, setDoneNote] = useState("");

  useEffect(() => {
    if (openBatchId == null) return;
    let cancel = false;
    setBatchId(openBatchId);
    setStep("preview");
    void getSharedImportPreview({ data: { batchId: openBatchId } }).then((pv) => {
      if (cancel) return;
      setHeaders(pv.headers);
      setSavedMap(pv.mapping);
      setDraftMap(pv.mapping);
    });
    return () => {
      cancel = true;
    };
  }, [openBatchId]);

  const preview = useQuery({
    queryKey: ["shared-import", "preview", batchId],
    queryFn: () => getSharedImportPreview({ data: { batchId: batchId! } }),
    enabled: batchId != null && (step === "preview" || step === "map"),
  });

  const upload = useMutation({
    mutationFn: async () => {
      const options =
        kind === "cost_codes"
          ? codeTarget === "job"
            ? { jobNumber }
            : { templateName }
          : kind === "estimate_lines" || kind === "takeoff_lines" || kind === "expenses"
            ? { projectNumber }
            : kind === "candidates"
              ? { recruitJob }
              : {};
      return uploadSharedImport({
        data: {
          kind,
          filename: file!.name,
          base64: await toBase64(file!),
          sourceFormat: format,
          options,
          attachmentName: extra?.name,
          attachmentBase64: extra ? await toBase64(extra) : undefined,
        },
      });
    },
    onSuccess: async (r) => {
      setBatchId(r.batchId);
      const pv = await getSharedImportPreview({ data: { batchId: r.batchId } });
      setHeaders(pv.headers);
      setSavedMap(pv.mapping);
      setDraftMap(pv.mapping);
      setStep("map");
    },
  });

  const saveMap = useMutation({
    mutationFn: () => saveSharedImportMapping({ data: { batchId: batchId!, mapping: draftMap } }),
    onSuccess: async () => {
      setSavedMap(draftMap);
      await qc.invalidateQueries({ queryKey: ["shared-import", "preview", batchId] });
    },
  });

  const run = useMutation({
    mutationFn: () => runSharedImport({ data: { batchId: batchId!, grantId: grant ?? "" } }),
    onSuccess: async (row) => {
      const noted = majorCommitNote(
        grant,
        row.proof,
        `Imported ${row.imported}. Skipped ${row.skipped}. Flagged ${row.flagged}.`,
      );
      setDoneNote(noted.text);
      setGrant(null);
      if (!noted.ok) return;
      await qc.invalidateQueries({ queryKey: ["shared-import"] });
      setStep("done");
    },
  });

  const undo = useMutation({
    mutationFn: (grantId: string) => undoSharedImport({ data: { batchId: batchId!, grantId } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["shared-import"] });
    },
  });

  const dirty = useMemo(() => !sameMap(draftMap, savedMap), [draftMap, savedMap]);
  const fields = SHARED_FIELDS[kind];
  const n = STEPS.indexOf(step) + 1;

  if (list.isError) {
    return (
      <div className="mx-auto max-w-3xl p-4">
        <h1 className="text-xl font-semibold text-fg">Import</h1>
        <p className="mt-3 text-sm text-danger" role="alert">{message(list.error)}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4" data-help="import-wizard">
      <header>
        <p className="text-xs text-muted">Step {n} of {STEPS.length}</p>
        <h1 className="text-xl font-semibold text-fg">Import</h1>
      </header>

      {step === "choose" ? (
        <section className="space-y-3" data-testid="import-step-choose">
          <p className="text-sm text-muted">Pick what is in the file and which system it came from. Nothing is saved on this step.</p>
          <label className="block text-sm text-fg">What
            <select className={cn(input, "mt-1 block w-full")} value={kind} onChange={(e) => setKind(e.target.value as SharedKind)}>
              {SHARED_KINDS.map((k) => <option key={k} value={k}>{SHARED_KIND_LABEL[k]}</option>)}
            </select>
          </label>
          <label className="block text-sm text-fg">From
            <select className={cn(input, "mt-1 block w-full")} value={format} onChange={(e) => setFormat(e.target.value as SharedFormat)}>
              {Object.entries(SHARED_FORMATS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => setStep("file")}>Next</Button>
            {onEstimating ? <Button type="button" variant="secondary" onClick={onEstimating}>Estimating workbook</Button> : null}
            {onLive ? <Button type="button" variant="secondary" data-help="import-live-link" onClick={onLive}>Live connections</Button> : null}
          </div>
        </section>
      ) : null}

      {step === "file" ? (
        <section className="space-y-3" data-testid="import-step-file">
          <p className="text-sm text-muted">
            {SHARED_KIND_LABEL[kind]} from {SHARED_FORMATS[format]}. CSV, Excel, IIF, or a QuickBooks Online export zip.
          </p>
          {kind === "estimate_lines" || kind === "takeoff_lines" ? (
            <label className="block text-sm text-fg">Estimate number
              <input className={cn(input, "mt-1 block w-full")} value={projectNumber} onChange={(e) => setProjectNumber(e.target.value)} />
            </label>
          ) : null}
          {kind === "expenses" ? (
            <label className="block text-sm text-fg">Job or estimate number
              <input className={cn(input, "mt-1 block w-full")} value={projectNumber} onChange={(e) => setProjectNumber(e.target.value)} />
            </label>
          ) : null}
          {kind === "candidates" ? (
            <label className="block text-sm text-fg">Recruit job
              <input className={cn(input, "mt-1 block w-full")} value={recruitJob} onChange={(e) => setRecruitJob(e.target.value)} placeholder="Title of the job these people apply to" />
            </label>
          ) : null}
          {kind === "cost_codes" ? (
            <fieldset className="space-y-2">
              <legend className="text-sm text-fg">Where the codes go</legend>
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="code-target" checked={codeTarget === "job"} onChange={() => setCodeTarget("job")} /> Onto one job</label>
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="code-target" checked={codeTarget === "template"} onChange={() => setCodeTarget("template")} /> Save as a template</label>
              {codeTarget === "job" ? (
                <label className="block text-sm text-fg">Job number
                  <input className={cn(input, "mt-1 block w-full")} value={jobNumber} onChange={(e) => setJobNumber(e.target.value)} />
                </label>
              ) : (
                <label className="block text-sm text-fg">Template name
                  <input className={cn(input, "mt-1 block w-full")} value={templateName} onChange={(e) => setTemplateName(e.target.value)} />
                </label>
              )}
            </fieldset>
          ) : null}
          <input
            type="file"
            accept=".csv,.tsv,.txt,.xlsx,.xls,.xlsm,.iif,.zip"
            aria-label="File"
            className="block w-full text-sm text-muted file:mr-2 file:h-11 file:rounded-md file:border file:border-border file:bg-raised file:px-3 file:text-fg"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          {kind === "candidates" ? (
            <label className="block text-sm text-fg">Resumes (zip, PDF, or Word)
              <input
                type="file"
                accept=".zip,.pdf,.docx"
                aria-label="Resumes"
                className="mt-1 block w-full text-sm text-muted file:mr-2 file:h-11 file:rounded-md file:border file:border-border file:bg-raised file:px-3 file:text-fg"
                onChange={(e) => setExtra(e.target.files?.[0] ?? null)}
              />
            </label>
          ) : null}
          {kind === "expenses" ? (
            <label className="block text-sm text-fg">Receipt images (zip or one image)
              <input
                type="file"
                accept=".zip,.jpg,.jpeg,.png,.gif,.webp,.pdf"
                aria-label="Receipts"
                className="mt-1 block w-full text-sm text-muted file:mr-2 file:h-11 file:rounded-md file:border file:border-border file:bg-raised file:px-3 file:text-fg"
                onChange={(e) => setExtra(e.target.files?.[0] ?? null)}
              />
            </label>
          ) : null}
          {upload.isError ? <p className="text-sm text-danger" role="alert">{message(upload.error)}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setStep("choose")}>Back</Button>
            <Button
              type="button"
              disabled={!file || upload.isPending || (kind === "expenses" && !projectNumber.trim()) || (kind === "candidates" && !!extra && !recruitJob.trim())}
              onClick={() => upload.mutate()}
            >{upload.isPending ? "Reading…" : "Upload"}</Button>
          </div>
        </section>
      ) : null}

      {step === "map" ? (
        <section className="space-y-3" data-testid="import-step-map">
          <StickySaveBar
            dirty={dirty}
            pending={saveMap.isPending}
            error={saveMap.isError ? message(saveMap.error) : null}
            onSave={() => saveMap.mutate()}
            onDiscard={() => setDraftMap(savedMap)}
            edge="top"
          />
          <p className="text-sm text-muted">Match each field to a column. Save, then preview.</p>
          <div className="space-y-2">
            {fields.map((f) => (
              <label key={f.key} className="block text-sm text-fg">{f.label}{f.required ? " (required)" : ""}
                <select
                  className={cn(input, "mt-1 block w-full")}
                  value={draftMap[f.key] ?? ""}
                  onChange={(e) => setDraftMap((m) => ({ ...m, [f.key]: e.target.value === "" ? null : Number(e.target.value) }))}
                >
                  <option value="">Don't import</option>
                  {headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setStep("file")}>Back</Button>
            <Button type="button" variant="secondary" disabled={dirty || preview.isFetching} onClick={() => setStep("preview")}>Preview</Button>
          </div>
        </section>
      ) : null}

      {step === "preview" ? (
        <section className="space-y-3" data-testid="import-step-preview">
          {preview.isLoading ? <p className="text-sm text-muted">Checking rows…</p> : null}
          {preview.data ? (
            <>
              <p className="text-sm text-fg">
                {preview.data.counts.create} to add, {preview.data.counts.flag} flagged, {preview.data.counts.skip} already there, {preview.data.counts.error} with errors.
              </p>
              {preview.data.fileNotes?.length ? (
                <ul className="space-y-1 text-sm text-danger">
                  {preview.data.fileNotes.map((note) => <li key={note}>{note}</li>)}
                </ul>
              ) : null}
              <ul className="divide-y divide-border rounded-md border border-border">
                {preview.data.rows.slice(0, 40).map((row) => (
                  <li key={row.rowNo} className="px-3 py-2 text-sm">
                    <p className="text-fg">Row {row.rowNo} · {row.action}</p>
                    <p className="text-muted">{row.errors.join(" ") || row.note || Object.values(row.values).filter(Boolean).slice(0, 3).join(" · ")}</p>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {preview.isError ? <p className="text-sm text-danger" role="alert">{message(preview.error)}</p> : null}
          {run.isError ? <p className="text-sm text-danger" role="alert">{message(run.error)}</p> : null}
          {doneNote && step === "preview" ? <p className="text-sm text-danger" role="alert">{doneNote}</p> : null}
          {preview.data && preview.data.counts.error === 0 && batchId != null ? (
            <MajorStepUp key={batchId} action="shared.import" scope={String(batchId)} onGrant={setGrant} idPrefix="shared-import" />
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setStep("map")}>Back</Button>
            <Button
              type="button"
              disabled={!preview.data || preview.data.counts.error > 0 || grant === null || run.isPending}
              onClick={() => run.mutate()}
            >
              {run.isPending ? "Importing…" : "Import"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => { if (batchId) void discardSharedImport({ data: { batchId } }).then(() => setStep("choose")); }}>Discard</Button>
          </div>
        </section>
      ) : null}

      {step === "done" && run.data ? (
        <section className="space-y-3" data-testid="import-step-done">
          <p className="text-sm text-fg">
            {doneNote || `Imported ${run.data.imported}. Skipped ${run.data.skipped}. Flagged ${run.data.flagged}.`}
          </p>
          {undo.isSuccess ? <p className="text-sm text-muted">That batch was undone.</p> : null}
          {undo.isError ? <p className="text-sm text-danger" role="alert">{message(undo.error)}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={undo.isPending || undo.isSuccess || batchId == null} onClick={() => setUndoAsk(true)}>
              {undo.isPending ? "Undoing…" : "Undo this import"}
            </Button>
            <Button type="button" onClick={() => { setStep("choose"); setFile(null); setExtra(null); setBatchId(null); }}>Import another</Button>
          </div>
          <h2 className="text-sm font-medium text-fg">Log</h2>
          <ul className="space-y-1 text-sm text-muted">
            {(list.data?.log ?? []).slice(0, 8).map((row) => (
              <li key={row.id}>{row.action} · {row.detail}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {undoAsk && batchId != null ? (
        <StepConfirm
          title="Undo this import?"
          label="Confirm undo"
          action="shared.undo"
          scope={String(batchId)}
          idPrefix="shared-undo"
          busy={undo.isPending}
          danger
          confirmLabel="Undo this import"
          pendingLabel="Undoing…"
          onCancel={() => setUndoAsk(false)}
          onConfirm={(grantId) => {
            setUndoAsk(false);
            undo.mutate(grantId);
          }}
        >
          <p className="text-xs text-muted">This removes the rows that import wrote.</p>
        </StepConfirm>
      ) : null}
    </div>
  );
}
