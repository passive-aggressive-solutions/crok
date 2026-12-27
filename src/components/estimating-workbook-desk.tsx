import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { dialogHost } from "@/lib/ui/pane-frame";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUploadPick } from "@/components/file-upload-pick";
import { SheetPicker } from "@/components/estimating-sheet-picker";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { MajorStepUp } from "@/components/major-step-up";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { Button } from "@/components/ui/button";
import { displayHours } from "@/lib/catalog-editor";
import { cn } from "@/lib/cn";
import { input } from "@/lib/account-ui";
import { formatDeviceDateTime } from "@/lib/clock-time";
import {
  NAMED_CATALOGS,
  blockingIssue,
  emptyMapping,
  committingPreview,
  estimatingBatchActions,
  showEstimatingUndo,
  IMPORT_STOPPED,
  normalizeCatalogs,
  type EstimatingMapping,
  type EstimatingView,
  type NamedCatalogName,
  type RateKind,
} from "@/lib/estimating-workbook-core";
import { importCommittedText } from "@/lib/line-hours-core";
import { ACCEPTED_ESTIMATE_LOCK } from "@/lib/accepted-estimate-lock";
import { isClientAbort } from "@/lib/client-abort";
import { deskFollow, showEstimatingUpload, UPLOAD_STATUS_POLL_MS } from "@/lib/estimating-desk-follow";
import { COMMIT_CLIENT_MS, commitConfirmed, commitPhaseLabel, commitProgress, committedAssemblyCount, runCommitLoop } from "@/lib/estimating-commit-loop";
import { estimatingPreviewFlight, estimatingPreviewQuery } from "@/lib/estimating-preview-flight";
import {
  clearEstimatingHistory,
  clearEstimatingUpload,
  commitEstimatingImport,
  discardEstimatingImport,
  estimatingUploadStatus,
  finishEstimatingUpload,
  getEstimatingDesk,
  getEstimatingPreview,
  putEstimatingChunk,
  removeEstimatingHistory,
  retireStaleEstimatingLists,
  saveEstimatingMapping,
  startEstimatingUpload,
  undoEstimatingImport,
} from "@/lib/estimating-workbook";

const CHUNK = 1_200_000;
const TABS = ["Sheets", "Parts", "Assemblies", "Unresolved", "Rates", "Customer prices", "Reconciliation"] as const;
type Tab = (typeof TABS)[number];

function message(err: unknown): string {
  if (isClientAbort(err)) return "The workbook page did not finish loading. Open it again.";
  if (typeof err === "string" && err.trim()) return err;
  return err instanceof Error ? err.message : "Something went wrong.";
}

function DeviceTime({ iso }: { iso: string | null | undefined }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  if (!ready || !iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return formatDeviceDateTime(d);
}

async function chunkBase64(file: File, start: number, end: number): Promise<string> {
  const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
  let raw = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(raw);
}

function withKinds(mapping: EstimatingMapping, rates: EstimatingView["rates"]): EstimatingMapping {
  const rateKinds = { ...mapping.rateKinds };
  for (const rate of rates) {
    if (!rateKinds[String(rate.row)]) rateKinds[String(rate.row)] = rate.kind;
  }
  return {
    ...mapping,
    rateKinds,
    catalogs: normalizeCatalogs(mapping.catalogs),
    fallbackColumns: { ...emptyMapping().fallbackColumns, ...mapping.fallbackColumns },
  };
}

/** Estimating workbook import. Mapping uses the save bar. Upload, Import, and Undo stay their own verbs. */
export function EstimatingWorkbookDesk({ onShop }: { onShop: () => void }) {
  const qc = useQueryClient();
  const desk = useQuery({
    queryKey: ["estimating-import"],
    queryFn: () => getEstimatingDesk(),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
  });
  const [batchId, setBatchId] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>("Sheets");
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [partFilter, setPartFilter] = useState<"priced" | "duplicates" | "missing">("priced");
  const [sending, setSending] = useState<string | null>(null);
  const [draft, setDraft] = useState<EstimatingMapping | null>(null);
  const [baseline, setBaseline] = useState("");
  const [templateName, setTemplateName] = useState("Estimating workbook");
  const [note, setNote] = useState<string | null>(null);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const previewKey = ["estimating-preview", batchId, tab, page, query, partFilter] as const;
  const preview = useQuery({
    queryKey: previewKey,
    queryFn: async () => {
      try {
        return await estimatingPreviewFlight.load({ batchId: batchId!, tab, page, query, partFilter }, async (signal) => {
          const loaded = await getEstimatingPreview({
            data: { batchId: batchId!, tab, page, query, partFilter },
            signal,
          });
          if (loaded && typeof loaded === "object" && loaded.batchId != null) return loaded;
          return committingPreview({ batchId: batchId!, tab, page, query, partFilter });
        });
      } catch (err) {
        if (!isClientAbort(err)) throw err;
        const cached = qc.getQueryData(previewKey);
        if (cached) return cached as Awaited<ReturnType<typeof getEstimatingPreview>>;
        throw new Error("The workbook page did not finish loading. Open it again.");
      }
    },
    enabled: batchId != null,
    ...estimatingPreviewQuery,
  });

  const drafted = useRef<number | null>(null);
  useEffect(() => {
    const data = preview.data;
    if (!data?.view || data.batchId !== batchId) return;
    if (drafted.current === batchId) return;
    drafted.current = batchId;
    const next = withKinds(data.view.mapping, data.view.rates);
    setDraft(next);
    setBaseline(JSON.stringify(next));
  }, [batchId, preview.data]);

  const dirty = draft != null && JSON.stringify(draft) !== baseline;
  const viewBlock = useMemo(() => {
    const view = preview.data?.view;
    if (!view || !draft) return null;
    return blockingIssue({ ...view, mapping: draft, preferred: [], fallback: [] } as never);
  }, [preview.data, draft]);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const total = Math.max(1, Math.ceil(file.size / CHUNK));
      const started = await startEstimatingUpload({ data: { filename: file.name, totalChunks: total } });
      if (!started?.id) throw new Error("Could not read that workbook.");
      for (let seq = 0; seq < total; seq += 1) {
        setSending(`Sending ${seq + 1} of ${total}…`);
        const base64 = await chunkBase64(file, seq * CHUNK, Math.min(file.size, (seq + 1) * CHUNK));
        await putEstimatingChunk({ data: { id: started.id, seq, base64 } });
      }
      setSending("Scanning…");
      const finished = await finishEstimatingUpload({ data: { id: started.id } });
      if (!finished?.id) throw new Error("Could not read that workbook.");
      return finished.id;
    },
    onSuccess: async (id) => {
      setSending(null);
      setProblem(null);
      setNote(null);
      setUploadId(id);
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
    },
    onError: () => setSending(null),
  });

  const uploadStatus = useQuery({
    queryKey: ["estimating-upload", uploadId],
    queryFn: () => estimatingUploadStatus({ data: { id: uploadId! } }),
    enabled: uploadId != null,
    refetchInterval: (query) => (query.state.data?.state === "staging" ? UPLOAD_STATUS_POLL_MS : false),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (batchId == null || !draft) throw new Error("Nothing to save.");
      await saveEstimatingMapping({
        data: { batchId, mapping: draft, templateName: templateName.trim() || null },
      });
    },
    onSuccess: async () => {
      if (draft) setBaseline(JSON.stringify(draft));
      setNote(null);
      await qc.invalidateQueries({ queryKey: ["estimating-preview", batchId] });
    },
  });

  const [stepAsk, setStepAsk] = useState<
    | { action: "workbook.import"; batchId: number }
    | { action: "workbook.history"; batchId: number | null }
    | { action: "estimating.undo"; batchId: number }
    | null
  >(null);
  const stepTarget = stepAsk?.action === "workbook.import" ? stepAsk.batchId : null;
  const stepOpen = stepAsk != null;
  const [commitWatch, setCommitWatch] = useState<{ phase: string; progress: number | null } | null>(null);
  const commitGate = useRef<number | null>(null);
  const actionGate = useRef<"import" | "undo" | "discard" | "resume" | null>(null);
  const handledUploads = useRef(new Set<string>());
  const commit = useMutation({
    mutationFn: async (input: { id: number; grantId: string }) => {
      const target = input.id;
      setNote(null);
      setCommitWatch({ phase: "lists", progress: null });
      return runCommitLoop({
        pull: () => commitEstimatingImport({ data: { batchId: target, grantId: input.grantId }, signal: AbortSignal.timeout(COMMIT_CLIENT_MS) }),
        onStep: (step) => setCommitWatch({ phase: step.phase, progress: commitProgress(step) }),
      });
    },
    onSuccess: async (step, input) => {
      if (commitConfirmed(step)) {
        const noted = majorCommitNote(
          input.grantId,
          step.proof,
          importCommittedText(committedAssemblyCount(step), { parts: step.parts, lists: step.lists }),
        );
        setNote(noted.text);
      }
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
      await qc.invalidateQueries({ queryKey: ["estimating-preview", batchId] });
    },
    onError: async () => {
      setNote(null);
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
      await qc.invalidateQueries({ queryKey: ["estimating-preview", batchId] });
    },
    onSettled: () => {
      setCommitWatch(null);
      commitGate.current = null;
      actionGate.current = null;
    },
  });

  const undo = useMutation({
    mutationFn: async (input: { id?: number; grantId: string }) => {
      const target = input.id ?? batchId;
      if (target == null) throw new Error("Nothing to undo.");
      let guard = 0;
      let step = await undoEstimatingImport({ data: { batchId: target, grantId: input.grantId } });
      while (!step.done && guard < 200) {
        guard += 1;
        step = await undoEstimatingImport({ data: { batchId: target, grantId: input.grantId } });
      }
      if (!step.done) throw new Error("Undo stopped early. Run it again to finish.");
      const noted = majorCommitNote(input.grantId, step.proof, "That workbook import was undone.");
      if (!noted.ok) throw new Error(noted.text);
      return target;
    },
    onSuccess: async (target) => {
      if (target == null || target === batchId) {
        setBatchId(null);
        setDraft(null);
        drafted.current = null;
      }
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
      await qc.invalidateQueries({ queryKey: ["estimating-preview", target ?? batchId] });
    },
    onSettled: () => {
      actionGate.current = null;
    },
  });

  const discard = useMutation({
    mutationFn: async (id?: number) => {
      const target = id ?? batchId;
      if (target == null) return target;
      await discardEstimatingImport({ data: { batchId: target } });
      return target;
    },
    onSuccess: async (target) => {
      if (target == null || target === batchId) {
        setBatchId(null);
        setDraft(null);
        drafted.current = null;
      }
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
    },
    onSettled: () => {
      actionGate.current = null;
    },
  });

  const retire = useMutation({
    mutationFn: async (id: number) => {
      await retireStaleEstimatingLists({ data: { batchId: id } });
      return id;
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
      await qc.invalidateQueries({ queryKey: ["price-lists"] });
    },
  });

  const removeHistory = useMutation({
    mutationFn: async (input: { batchId: number | null; grantId: string }) => {
      if (input.batchId == null) {
        const cleared = await clearEstimatingHistory({ data: { grantId: input.grantId } });
        return { target: null as number | null, proof: cleared.proof };
      }
      const removed = await removeEstimatingHistory({ data: { batchId: input.batchId, grantId: input.grantId } });
      return { target: input.batchId, proof: removed.proof };
    },
    onSuccess: async (row, input) => {
      const noted = majorCommitNote(input.grantId, row.proof, "Old import history was removed.");
      setNote(noted.text);
      if (!noted.ok) return;
      const target = row.target;
      if (target == null || target === batchId) {
        setBatchId(null);
        setDraft(null);
        drafted.current = null;
      }
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
      await qc.invalidateQueries({ queryKey: ["estimating-preview", target ?? batchId] });
    },
  });

  useEffect(() => {
    const parsingIds = (desk.data?.uploads ?? []).flatMap((row) => (row.phase === "parsing" ? [row.id] : []));
    const action = deskFollow({
      uploadId,
      status: uploadStatus.data,
      parsingIds,
      handled: handledUploads.current,
      uploadPending: upload.isPending,
      commitPending: commit.isPending,
      stepUpOpen: stepOpen,
    });
    if (action.adoptId) {
      setUploadId(action.adoptId);
      return;
    }
    if (!action.handleId) return;
    handledUploads.current.add(action.handleId);
    setUploadId((cur) => (cur === action.handleId ? null : cur));
    if (action.fail) {
      setProblem(action.fail);
      return;
    }
    if (action.openBatchId != null) {
      drafted.current = null;
      setPage(0);
      setQuery("");
      setTab("Sheets");
      setBatchId(action.openBatchId);
      setProblem(null);
    }
    if (action.invalidateDesk) void qc.invalidateQueries({ queryKey: ["estimating-import"] });
  }, [desk.data, uploadId, uploadStatus.data, upload.isPending, commit.isPending, stepOpen, qc]);

  const ready = preview.data?.tab === tab && preview.data.batchId === batchId ? preview.data : null;
  const view = ready?.view;
  const previewRef = batchId == null ? "" : `WB-${batchId} ${tab} p${page + 1}`;
  const openBatch = desk.data?.batches.find((batch) => batch.id === batchId);
  const openStatus = ready?.status ?? openBatch?.status ?? "";
  const actions = estimatingBatchActions(openStatus);
  const canUndo = showEstimatingUndo(openStatus, openBatch?.undoSafe ?? false);
  const clearUpload = useMutation({
    mutationFn: async (id: string) => {
      await clearEstimatingUpload({ data: { id } });
      return id;
    },
    onSuccess: async (id) => {
      if (id === uploadId) setUploadId(null);
      await qc.invalidateQueries({ queryKey: ["estimating-import"] });
    },
  });

  const err = problem || upload.error || uploadStatus.error || save.error || commit.error || undo.error || discard.error || retire.error || removeHistory.error || clearUpload.error || preview.error;
  const patch = (next: Partial<EstimatingMapping>) => setDraft((cur) => (cur ? { ...cur, ...next } : cur));
  const actionPending = commit.isPending || undo.isPending || discard.isPending || retire.isPending || removeHistory.isPending;
  const showUpload = showEstimatingUpload({
    batchId,
    previewPending: batchId != null && !draft && preview.isPending,
    hasReview: Boolean(draft || view),
    needsReupload: Boolean(preview.data?.needsReupload) && !actions.stopped,
    stopped: actions.stopped,
  });
  const askImport = (id: number) => {
    if (actionPending || stepOpen || commitGate.current != null) return;
    setStepAsk({ action: "workbook.import", batchId: id });
  };
  const runRetire = (id: number) => {
    if (actionPending || stepOpen) return;
    if (!window.confirm("Retire the old price lists on this import? Parts stay on the catalog. Undo stays off.")) return;
    retire.mutate(id);
  };
  const askHistory = (id: number | null) => {
    if (actionPending || stepOpen) return;
    setStepAsk({ action: "workbook.history", batchId: id });
  };
  const runUndo = (id: number) => {
    if (actionPending || actionGate.current || stepOpen) return;
    setStepAsk({ action: "estimating.undo", batchId: id });
  };
  const runDiscard = (id: number) => {
    if (actionPending || actionGate.current) return;
    actionGate.current = "discard";
    discard.mutate(id);
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-fg">Estimating workbook</h1>
          <p className="text-sm text-muted">Parts, price lists, assemblies, rates, and one customer’s prices. The file stays on this server.</p>
        </div>
        <Button type="button" variant="secondary" onClick={onShop}>Other imports</Button>
      </header>
      {stepAsk != null && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="presentation" onClick={() => { setStepAsk(null); actionGate.current = null; }}>
              <div
                role="dialog"
                aria-modal="true"
                aria-label={stepAsk.action === "workbook.import" ? "Confirm import" : stepAsk.action === "estimating.undo" ? "Confirm undo" : "Confirm removing import history"}
                data-testid="workbook-step-up"
                className="w-full max-w-xl space-y-2 rounded-lg border border-border bg-surface px-3 py-3"
                onClick={(event) => event.stopPropagation()}
              >
                <p className="text-sm text-fg">
                  {stepAsk.action === "workbook.import"
                    ? "Confirm this import with your default sign-in method."
                    : stepAsk.action === "estimating.undo"
                      ? "Confirm undoing this workbook import. It removes the rows that import wrote."
                      : "Confirm removing this import history. Parts and the current lists stay."}
                </p>
                <MajorStepUp
                  action={stepAsk.action}
                  scope={stepAsk.batchId == null ? "history" : String(stepAsk.batchId)}
                  idPrefix={stepAsk.action === "workbook.import" ? "workbook-import" : stepAsk.action === "estimating.undo" ? "estimating-undo" : "workbook-history"}
                  onGrant={(grantId) => {
                    if (grantId == null || commit.isPending || removeHistory.isPending || undo.isPending || commitGate.current != null) return;
                    const asked = stepAsk;
                    if (asked.action === "estimating.undo") {
                      setStepAsk(null);
                      actionGate.current = "undo";
                      undo.mutate({ id: asked.batchId, grantId });
                      return;
                    }
                    if (asked.action === "workbook.history") {
                      setStepAsk(null);
                      removeHistory.mutate({ batchId: asked.batchId, grantId });
                      return;
                    }
                    commitGate.current = asked.batchId;
                    actionGate.current = "import";
                    setStepAsk(null);
                    commit.mutate({ id: asked.batchId, grantId });
                  }}
                />
                <Button type="button" variant="ghost" onClick={() => { setStepAsk(null); actionGate.current = null; }}>Cancel</Button>
              </div>
            </div>,
            dialogHost() ?? document.body,
          )
        : null}

      {showUpload ? (
        <section className="space-y-3" data-testid="estimating-upload">
          <p className="text-sm text-muted">Use .xlsx when you can. .xlsb is accepted when the formulas can be read here.</p>
          <FileUploadPick
            accept=".xlsx,.xlsb"
            pending={upload.isPending}
            pendingLabel={sending || "Scanning…"}
            disabled={uploadId != null || actionPending}
            onPick={(files) => {
              if (upload.isPending || uploadId != null || actionPending) return;
              const file = files[0];
              if (file) upload.mutate(file);
            }}
          />
          {uploadId ? <p className="text-sm text-muted" role="status">Reading the workbook…</p> : null}
          <Unfinished
            uploads={desk.data?.uploads ?? []}
            onClear={(id) => {
              if (!window.confirm("Remove this unfinished upload from the server?")) return;
              clearUpload.mutate(id);
            }}
          />
          <Recent
            batches={desk.data?.batches ?? []}
            uploads={desk.data?.uploads ?? []}
            historyReady={Boolean(desk.data?.historyReady)}
            onOpen={(id) => {
              drafted.current = null;
              setPage(0);
              setQuery("");
              setTab("Sheets");
              setBatchId(id);
            }}
            pending={actionPending || stepOpen}
            onDiscard={(id) => {
              if (actionPending || stepOpen) return;
              if (!window.confirm("Discard this staged import? The workbook is removed from this server.")) return;
              runDiscard(id);
            }}
            onUndo={(id) => runUndo(id)}
            onRetire={(id) => runRetire(id)}
            onRemove={(id) => askHistory(id)}
            onClear={() => askHistory(null)}
            onResume={(id) => {
              if (actionPending || stepOpen) return;
              drafted.current = null;
              setPage(0);
              setQuery("");
              setTab("Sheets");
              setBatchId(id);
              askImport(id);
            }}
          />
        </section>
      ) : null}

      {batchId != null && preview.data?.needsReupload && !actions.stopped ? (
        <section className="space-y-3">
          <p className="text-sm text-fg">Re-upload or Discard.</p>
          <p className="text-sm text-muted">This staged workbook was saved before the extract. Open does not read it.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setBatchId(null)}>Back</Button>
            <Button type="button" variant="ghost" disabled={actionPending} onClick={() => runDiscard(batchId)}>Discard</Button>
          </div>
        </section>
      ) : null}

      {batchId != null && actions.stopped && !(draft || view) ? <StoppedBar pending={actionPending || stepOpen} allowUndo={canUndo} undoPending={actionPending} onBack={() => setBatchId(null)} onResume={() => askImport(batchId)} onUndo={() => runUndo(batchId)} /> : null}

      {batchId != null && !draft && preview.isPending ? <p className="text-sm text-muted">Reading the workbook…</p> : null}

      {batchId != null && (draft || view) ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
            <span>{preview.data?.fileName || "Workbook"} · <DeviceTime iso={preview.data?.createdAt} /></span>
            <span className="capitalize">{preview.data?.status}</span>
          </div>
          {actions.stopped ? <StoppedBar pending={actionPending || stepOpen} allowUndo={canUndo} undoPending={actionPending} onBack={() => setBatchId(null)} onResume={() => askImport(batchId)} onUndo={() => runUndo(batchId)} /> : null}
          {openStatus === "staged" ? (
            <StickySaveBar
              dirty={dirty}
              pending={save.isPending}
              error={save.isError ? message(save.error) : null}
              onSave={() => save.mutate()}
              onDiscard={() => {
                if (!baseline) return;
                setDraft(JSON.parse(baseline) as EstimatingMapping);
              }}
              help="Named price lists, sheet roles, columns, the customer, rate kinds, unresolved parts, and assembly codes that match part numbers."
            />
          ) : null}
          <div role="tablist" aria-label="Import preview" className="flex flex-wrap gap-1">
            {TABS.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                className={cn(
                  "h-9 rounded-md px-3 text-sm",
                  tab === name ? "bg-primary text-primary-fg" : "bg-raised text-fg",
                )}
                onClick={() => {
                  setTab(name);
                  setPage(0);
                  setQuery("");
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <label className="block max-w-xs text-sm text-fg">Search this tab
            <input
              className={cn(input, "mt-1 block w-full")}
              value={query}
              maxLength={80}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
            />
          </label>
          {preview.isFetching && !view ? <p className="text-sm text-muted" role="status">Loading {tab}…</p> : null}
          {preview.error ? (
            <p className="text-sm text-danger" role="alert">
              Could not load this page. Ref {previewRef}. {message(preview.error)}
            </p>
          ) : null}
          {view && draft && tab === "Sheets" ? (
            <SheetsTab
              view={view}
              draft={draft}
              templateName={templateName}
              onTemplate={setTemplateName}
              onChange={patch}
              customers={ready?.customers ?? []}
              page={ready?.page ?? 0}
              pageSize={ready?.pageSize ?? 100}
            />
          ) : null}
          {view && tab === "Parts" ? (
            <PartsTab
              view={view}
              filter={partFilter}
              onFilter={(next) => {
                setPartFilter(next);
                setPage(0);
              }}
            />
          ) : null}
          {view && tab === "Assemblies" ? <AssembliesTab view={view} /> : null}
          {view && draft && tab === "Unresolved" ? <UnresolvedTab view={view} draft={draft} onChange={patch} /> : null}
          {view && draft && tab === "Rates" ? <RatesTab view={view} draft={draft} onChange={patch} /> : null}
          {view && tab === "Customer prices" ? <CustomerTab view={view} /> : null}
          {view && tab === "Reconciliation" ? <ReconcileTab view={view} /> : null}
          {commit.isPending ? <CommitProgress phase={commitWatch?.phase ?? "lists"} progress={commitWatch?.progress ?? null} /> : null}
          {view && draft && (view.counts.assemblyPartHits ?? 0) > 0 ? (
            <div className="space-y-2 text-sm">
              <p className="text-fg">{view.counts.assemblyPartHits} assembly codes match a part number.</p>
              {openStatus === "staged" ? (
                <label className="block text-fg">Those parts
                  <select
                    className={cn(input, "mt-1 block w-full max-w-xs")}
                    value={draft.assemblyPartConflict === "stop" ? "stop" : "promote"}
                    onChange={(e) => patch({ assemblyPartConflict: e.target.value === "stop" ? "stop" : "promote" })}
                  >
                    <option value="promote">Import as assemblies</option>
                    <option value="stop">Stop the import</option>
                  </select>
                </label>
              ) : null}
              {draft.assemblyPartConflict === "stop" ? (
                <p className="text-muted">The import stays off until those assemblies are imported.</p>
              ) : (
                <p className="text-muted">Each matching part becomes an assembly and keeps its member lines. Catalog prices stay on their price lists.</p>
              )}
            </div>
          ) : null}
          {view?.ambiguous?.length ? (
            <p className="text-sm text-muted" data-testid="ambiguous-match">
              Ambiguous match: {view.ambiguous.map((row) => row.partNumber).join(", ")}. Nothing new was created for these.
            </p>
          ) : null}
          {view && view.issues.length ? (
            <ul className="text-sm text-muted">
              {view.issues.map((issue) => (
                <li key={issue.type}>{issue.type.split("_").join(" ")}: {issue.count}</li>
              ))}
            </ul>
          ) : null}
          <Pager
            page={ready?.page ?? 0}
            pageCount={ready?.pageCount ?? 1}
            pageSize={ready?.pageSize ?? 100}
            total={ready?.matchCount ?? 0}
            onPage={setPage}
          />
          <div className="flex flex-wrap gap-2">
            {actions.stopped ? null : <Button type="button" variant="secondary" onClick={() => setBatchId(null)}>Back</Button>}
            {actions.discard ? (
              <Button type="button" variant="ghost" disabled={actionPending} onClick={() => runDiscard(batchId)}>Discard</Button>
            ) : null}
            {actions.import ? (
              <Button
                type="button"
                disabled={dirty || actionPending || stepOpen || Boolean(viewBlock)}
                onClick={() => askImport(batchId)}
              >
                {commit.isPending ? "Importing…" : "Import"}
              </Button>
            ) : null}
            {canUndo && !actions.stopped ? (
              <Button type="button" variant="danger" disabled={actionPending} onClick={() => runUndo(batchId)}>
                {undo.isPending ? "Undoing…" : "Undo"}
              </Button>
            ) : null}
            {openBatch?.retireLists ? (
              <Button type="button" variant="secondary" disabled={actionPending || stepOpen} onClick={() => runRetire(batchId)}>
                {retire.isPending ? "Retiring…" : "Retire lists"}
              </Button>
            ) : null}
            {openBatch?.remove ? (
              <Button type="button" variant="ghost" disabled={actionPending || stepOpen} onClick={() => askHistory(batchId)}>
                Remove
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {err && message(err) !== ACCEPTED_ESTIMATE_LOCK ? <p className="text-sm text-danger" role="alert">{message(err)}</p> : null}
      {note ? <p className="text-sm text-ok" role="status" data-testid="import-committed">{note}</p> : null}
    </div>
  );
}

function StoppedBar({
  pending,
  allowUndo,
  undoPending,
  onBack,
  onResume,
  onUndo,
}: {
  pending: boolean;
  allowUndo: boolean;
  undoPending: boolean;
  onBack: () => void;
  onResume: () => void;
  onUndo: () => void;
}) {
  return (
    <section className="space-y-3" data-testid="import-stopped">
      <p className="text-sm text-fg">{IMPORT_STOPPED}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={onBack}>Back</Button>
        <Button type="button" disabled={pending} onClick={onResume}>{pending ? "Importing…" : "Resume"}</Button>
        {allowUndo ? <Button type="button" variant="danger" disabled={undoPending} onClick={onUndo}>{undoPending ? "Undoing…" : "Undo"}</Button> : null}
      </div>
    </section>
  );
}

function CommitProgress({ phase, progress }: { phase: string; progress: number | null }) {
  const label = commitPhaseLabel(phase);
  return (
    <div className="space-y-1" role="status" data-testid="import-progress">
      {progress == null ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <span className="inline-block size-3 animate-spin rounded-full border-2 border-muted border-t-fg" aria-hidden />
          {label}…
        </p>
      ) : (
        <>
          <div className="h-2 overflow-hidden rounded-sm bg-raised" aria-hidden>
            <div className="h-2 bg-fg" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <p className="text-sm text-muted">{label} · {Math.round(progress * 100)}%</p>
        </>
      )}
    </div>
  );
}

function Unfinished({
  uploads,
  onClear,
}: {
  uploads: { id: string; createdAt: string; phase: string; chunks: number }[];
  onClear: (id: string) => void;
}) {
  if (!uploads.length) return null;
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {uploads.map((upload) => (
        <li key={upload.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <span className="text-fg">{upload.phase === "parsing" ? "Reading" : "Unfinished upload"}</span>
          <DeviceTime iso={upload.createdAt} />
          <span className="text-muted">{upload.chunks} parts</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => onClear(upload.id)}>Clear</Button>
        </li>
      ))}
    </ul>
  );
}

function Recent({
  batches,
  uploads,
  historyReady,
  pending,
  onOpen,
  onDiscard,
  onUndo,
  onRetire,
  onRemove,
  onClear,
  onResume,
}: {
  batches: {
    id: number;
    status: string;
    createdAt: string;
    counts: Record<string, unknown>;
    note?: string;
    undoSafe: boolean;
    retireLists: boolean;
    remove: boolean;
  }[];
  uploads: { id: string; createdAt: string; phase: string; chunks: number }[];
  historyReady: boolean;
  pending: boolean;
  onOpen: (id: number) => void;
  onDiscard: (id: number) => void;
  onUndo: (id: number) => void;
  onRetire: (id: number) => void;
  onRemove: (id: number) => void;
  onClear: () => void;
  onResume: (id: number) => void;
}) {
  const reading = uploads.filter((row) => row.phase === "parsing");
  if (!batches.length && !reading.length && !historyReady) return null;
  return (
    <div className="space-y-2" data-testid="import-history">
      {historyReady ? (
        <div className="flex justify-end">
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onClear}>Clear old history</Button>
        </div>
      ) : null}
      <div className="max-h-72 overflow-auto rounded-md border border-border">
      <table className="w-full border-collapse text-left text-sm">
        <thead className="sticky top-0 z-10 bg-surface">
          <tr className="border-b border-border text-xs uppercase tracking-wide text-muted">
            <th className="px-3 py-1.5 font-medium">Status</th>
            <th className="px-3 py-1.5 font-medium">When</th>
            <th className="px-3 py-1.5 text-right font-medium">Assemblies</th>
            <th className="px-3 py-1.5 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {reading.map((upload) => (
            <tr key={upload.id} className="border-b border-border">
              <td className="px-3 py-1.5 text-fg">Reading</td>
              <td className="px-3 py-1.5"><DeviceTime iso={upload.createdAt} /></td>
              <td className="px-3 py-1.5 text-right tabular-nums text-muted">—</td>
              <td className="px-3 py-1.5 text-right text-muted">{upload.chunks} parts</td>
            </tr>
          ))}
          {batches.map((batch) => {
            const row = estimatingBatchActions(batch.status);
            const canOpen = batch.status === "staged" || batch.status === "committed" || batch.status === "committing";
            const undo = showEstimatingUndo(batch.status, batch.undoSafe);
            const refMatch = (batch.note ?? "").match(/Ref\s+([0-9a-f]{8})/i);
            const detail = batch.note ?? "";
            const blocked = (batch.status === "committed" || batch.status === "committing") && !undo;
            return (
              <Fragment key={batch.id}>
              <tr className="border-b border-border">
                <td className="px-3 py-1.5 text-fg">
                  <span className="inline-flex items-center gap-2 whitespace-nowrap capitalize" title={blocked ? "Undo is off. A later import still uses this one." : detail || undefined}>
                    {batch.status}
                    {refMatch ? <span className="font-mono text-xs normal-case text-muted">Ref {refMatch[1]}</span> : null}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-1.5"><DeviceTime iso={batch.createdAt} /></td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted">{Number(batch.counts.assemblies ?? 0)}</td>
                <td className="px-3 py-1.5">
                  <div className="flex justify-end gap-2 whitespace-nowrap">
                    {canOpen ? <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => onOpen(batch.id)}>Open</Button> : null}
                    {row.resume ? <Button type="button" size="sm" disabled={pending} onClick={() => onResume(batch.id)}>Resume</Button> : null}
                    {undo ? <Button type="button" variant="danger" size="sm" disabled={pending} onClick={() => onUndo(batch.id)}>Undo</Button> : null}
                    {batch.retireLists ? <Button type="button" variant="secondary" size="sm" disabled={pending} data-testid={`retire-lists-${batch.id}`} onClick={() => onRetire(batch.id)}>Retire lists</Button> : null}
                    {batch.remove ? <Button type="button" variant="ghost" size="sm" disabled={pending} data-testid={`remove-history-${batch.id}`} onClick={() => onRemove(batch.id)}>Remove</Button> : null}
                    {row.discard ? <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => onDiscard(batch.id)}>Discard</Button> : null}
                  </div>
                </td>
              </tr>
              {detail ? (
                <tr className="border-b border-border">
                  <td colSpan={4} className="px-3 pb-1.5 text-xs text-muted" title={detail}>{detail}</td>
                </tr>
              ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      </div>
    </div>
  );
}

function Pager({
  page,
  pageCount,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
  const start = page * pageSize + 1;
  const end = Math.min(total, (page + 1) * pageSize);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Button type="button" variant="secondary" size="sm" disabled={page <= 0} onClick={() => onPage(page - 1)}>Previous</Button>
      <span className="text-muted">Showing {start}–{end} of {total}</span>
      <Button type="button" variant="secondary" size="sm" disabled={page + 1 >= pageCount} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

function SheetsTab({
  view,
  draft,
  templateName,
  onTemplate,
  onChange,
  customers,
  page,
  pageSize,
}: {
  view: EstimatingView;
  draft: EstimatingMapping;
  templateName: string;
  onTemplate: (name: string) => void;
  onChange: (next: Partial<EstimatingMapping>) => void;
  customers: { id: string; name: string }[];
  page: number;
  pageSize: number;
}) {
  const options = view.sheets.map((sheet) => ({ index: sheet.index, name: sheet.name, role: sheet.role }));
  const pick = (
    key: "preferredSheet" | "fallbackSheet" | "summarySheet" | "ratesSheet" | "customerSheet",
    sheet: number | null,
  ) => {
    onChange({ [key]: sheet });
  };
  const pickCatalog = (name: NamedCatalogName, sheet: number | null) => {
    onChange({
      catalogs: draft.catalogs.map((slot) => (slot.name === name ? { ...slot, sheet } : slot)),
    });
  };
  const role = (key: "preferredSheet" | "fallbackSheet" | "summarySheet" | "ratesSheet" | "customerSheet", label: string) => (
    <SheetPicker label={label} options={options} value={draft[key]} onChange={(sheet) => pick(key, sheet)} />
  );
  const col = (key: keyof EstimatingMapping["fallbackColumns"], label: string) => (
    <label className="block text-sm text-fg">{label}
      <input
        className={cn(input, "mt-1 block w-full")}
        value={draft.fallbackColumns[key]}
        maxLength={3}
        onChange={(e) => onChange({ fallbackColumns: { ...draft.fallbackColumns, [key]: e.target.value.toUpperCase() } })}
      />
    </label>
  );
  return (
    <div className="grid max-h-[32rem] gap-3 overflow-y-auto sm:grid-cols-2">
      {NAMED_CATALOGS.map((name) => (
        <SheetPicker
          key={name}
          label={name}
          options={options}
          value={draft.catalogs.find((slot) => slot.name === name)?.sheet ?? null}
          onChange={(sheet) => pickCatalog(name, sheet)}
        />
      ))}
      {role("preferredSheet", "Preferred parts")}
      {role("fallbackSheet", "Fallback parts")}
      {role("summarySheet", "Assembly index")}
      {role("ratesSheet", "Rates")}
      {role("customerSheet", "Customer prices")}
      <label className="block text-sm text-fg">Customer
        <select className={cn(input, "mt-1 block w-full")} value={draft.customerId ?? ""} onChange={(e) => onChange({ customerId: e.target.value || null })}>
          <option value="">Choose</option>
          {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="block text-sm text-fg">Prices as of
        <input className={cn(input, "mt-1 block w-full")} type="date" value={draft.priceDate ?? ""} onChange={(e) => onChange({ priceDate: e.target.value || null })} />
      </label>
      <label className="block text-sm text-fg">Template name
        <input className={cn(input, "mt-1 block w-full")} value={templateName} maxLength={80} onChange={(e) => onTemplate(e.target.value)} />
      </label>
      <label className="block text-sm text-fg">Last row to scan
        <input
          className={cn(input, "mt-1 block w-full")}
          type="number"
          min={195}
          max={2000}
          step={1}
          value={draft.lineBlockLimit}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (!Number.isInteger(n)) return;
            onChange({ lineBlockLimit: Math.min(2000, Math.max(195, n)) });
          }}
        />
      </label>
      <div className="sm:col-span-2 grid gap-3 sm:grid-cols-3">
        <p className="sm:col-span-3 text-sm text-muted">Fallback list columns</p>
        {col("partNumber", "Part number")}
        {col("manufacturer", "Manufacturer")}
        {col("description", "Description")}
        {col("supplier", "Supplier")}
        {col("price", "Price")}
        {col("hours", "Hours")}
        {col("priceDate", "Price date")}
      </div>
      <ul className="sm:col-span-2 text-sm text-muted">
        {view.sheets.map((sheet) => (
          <li key={sheet.index}>{sheet.name} · {sheet.catalog ?? sheet.role} · {sheet.rows} rows{sheet.hiddenRows ? ` · ${sheet.hiddenRows} hidden` : ""}{sheet.hasTable ? " · table" : ""}</li>
        ))}
      </ul>
    </div>
  );
}

function templateHourLine(rows: { code: string; column: string; hours: number }[] | undefined): string {
  const list = rows ?? [];
  const eng = list.find((row) => row.code === "eng" || row.column === "DA");
  const shop = list.find((row) => row.code === "shop" || row.column === "DC");
  const rest = list.filter((row) => row !== eng && row !== shop && row.hours > 0);
  return [
    `Eng ${eng?.column ?? "DA"} ${displayHours(eng?.hours ?? 0)}`,
    `Shop ${shop?.column ?? "DC"} ${displayHours(shop?.hours ?? 0)}`,
    ...rest.map((row) => `${row.column} ${displayHours(row.hours)}`),
  ].join(" · ");
}

function AssemblyMiss({ miss }: { miss?: { uMissing: number; uTemplate: number; vwMatch: number; refRow: number; matchArg?: number; sig: Record<string, number> } }) {
  if (!miss) return null;
  const total = miss.uMissing + miss.uTemplate + miss.vwMatch + miss.refRow;
  if (total <= 0) return null;
  const sigs = Object.entries(miss.sig)
    .filter(([key, count]) => count > 0 && /^[UVW]:(?:[A-Z]+(?:\+[A-Z]+)?|OTHER)$/.test(key))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([key, count]) => `${key.replace(":", " ")} ${count}`);
  return (
    <p className="text-sm text-muted">
      Unrecognized formulas: U missing {miss.uMissing}, U not the template {miss.uTemplate}, V/W not MATCH {miss.vwMatch}, row mismatch {miss.refRow}, non-zero MATCH {miss.matchArg ?? 0}.
      {sigs.length ? ` ${sigs.join(", ")}.` : ""}
    </p>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <div className="rounded-md border border-border px-3 py-2"><div className="text-lg font-semibold text-fg">{value}</div><div className="text-xs text-muted">{label}</div></div>;
}

function PartsTab({
  view,
  filter,
  onFilter,
}: {
  view: EstimatingView;
  filter: "priced" | "duplicates" | "missing";
  onFilter: (next: "priced" | "duplicates" | "missing") => void;
}) {
  const c = view.counts;
  const catalogs = [
    { label: "PARTLIST", fresh: c.partlistNew, updated: c.partlistUpdated, same: c.partlistUnchanged, duplicate: c.partlistDuplicate },
    { label: "SpecialPricing", fresh: c.specialPricingNew, updated: c.specialPricingUpdated, same: c.specialPricingUnchanged, duplicate: c.specialPricingDuplicate },
    { label: "GVOSS All Templates", fresh: c.gvossNew, updated: c.gvossUpdated, same: c.gvossUnchanged, duplicate: c.gvossDuplicate },
  ];
  const duplicateTotal = c.preferredDuplicate + c.fallbackDuplicate + c.partlistDuplicate + c.specialPricingDuplicate + c.gvossDuplicate;
  return (
    <div className="max-h-[32rem] space-y-3 overflow-y-auto">
      {catalogs.map((catalog) => (
        <div key={catalog.label} className="space-y-2">
          <p className="text-sm text-fg">{catalog.label}</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="New" value={catalog.fresh} />
            <Stat label="Updated" value={catalog.updated} />
            <Stat label="Unchanged" value={catalog.same} />
            <Stat label="Duplicates" value={catalog.duplicate} />
          </div>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Preferred new" value={c.preferredNew} />
        <Stat label="Preferred updated" value={c.preferredUpdated} />
        <Stat label="Preferred unchanged" value={c.preferredUnchanged} />
        <Stat label="Preferred duplicates" value={c.preferredDuplicate} />
        <Stat label="Fallback new" value={c.fallbackNew} />
        <Stat label="Fallback updated" value={c.fallbackUpdated} />
        <Stat label="Fallback superseded" value={c.fallbackSuperseded} />
        <Stat label="Missing prices" value={c.missingPrice} />
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Part rows">
        {([
          ["priced", "New, updated, unchanged"],
          ["duplicates", "Duplicates"],
          ["missing", "Missing prices"],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            className={cn("h-8 rounded-md px-2 text-sm", filter === key ? "bg-primary text-primary-fg" : "bg-raised text-fg")}
            onClick={() => onFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {view.parts.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="text-muted"><th className="py-1 pr-3">Part</th><th className="py-1 pr-3">Mfr</th><th className="py-1 pr-3">Description</th><th className="py-1 pr-3">Price</th><th className="py-1">Status</th></tr></thead>
            <tbody>
              {view.parts.map((row) => (
                <tr key={`${row.list}-${row.status}-${row.partNumber}`} className="border-t border-border">
                  <td className="py-1 pr-3 text-fg">{row.partNumber}</td>
                  <td className="py-1 pr-3">{row.manufacturer}</td>
                  <td className="py-1 pr-3">{row.description}</td>
                  <td className="py-1 pr-3">{row.price == null ? "—" : row.price.toFixed(2)}</td>
                  <td className="py-1">{row.status.split("_").join(" ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-muted">No part rows on this page.</p>}
      {view.duplicates.length ? (
        <div className="overflow-x-auto">
          <p className="text-sm text-muted">{view.duplicates.length} duplicate keys on this page of {duplicateTotal}.</p>
          <table className="w-full text-left text-sm">
            <thead><tr className="text-muted"><th className="py-1 pr-3">List</th><th className="py-1 pr-3">Key</th><th className="py-1">Copies</th></tr></thead>
            <tbody>
              {view.duplicates.map((row) => (
                <tr key={`${row.list}-${row.key}`} className="border-t border-border">
                  <td className="py-1 pr-3">{row.list}</td>
                  <td className="py-1 pr-3 text-fg">{row.key}</td>
                  <td className="py-1">{row.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {view.missingPrices.length ? (
        <div className="overflow-x-auto">
          <p className="text-sm text-muted">Missing prices on this page.</p>
          <table className="w-full text-left text-sm">
            <thead><tr className="text-muted"><th className="py-1 pr-3">List</th><th className="py-1">Part</th></tr></thead>
            <tbody>
              {view.missingPrices.map((row) => (
                <tr key={`${row.list}-${row.key}`} className="border-t border-border">
                  <td className="py-1 pr-3">{row.list}</td>
                  <td className="py-1 text-fg">{row.partNumber}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function AssembliesTab({ view }: { view: EstimatingView }) {
  const c = view.counts;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Assemblies" value={c.assemblies} />
        <Stat label="Price changes" value={c.priceChanges} />
        <Stat label="Unrecognized" value={c.unrecognized} />
        <Stat label="Ignored tabs" value={c.ignored} />
        <Stat label="Empty" value={c.emptyAssemblies} />
        <Stat label="Qty 0 lines" value={c.listedZero} />
        <Stat label="Customer supplied" value={c.customerSupplied} />
        <Stat label="Unresolved parts" value={c.unresolved} />
        <Stat label="Special pricing flags" value={c.specialPricing} />
      </div>
      <AssemblyMiss miss={c.assemblyMiss} />
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="text-muted"><th className="py-1 pr-3">Code</th><th className="py-1 pr-3">Members</th><th className="py-1 pr-3">Price</th><th className="py-1 pr-3">Hours</th><th className="py-1">Template hours</th></tr></thead>
          <tbody>
            {view.assemblies.map((asm) => (
              <tr key={asm.code} className="border-t border-border">
                <td className="py-1 pr-3 text-fg">{asm.code}</td>
                <td className="py-1 pr-3">{asm.memberCount}</td>
                <td className="py-1 pr-3">{asm.unitPrice == null ? "—" : asm.unitPrice.toFixed(2)}</td>
                <td className="py-1 pr-3">{displayHours(asm.hours)}</td>
                <td className="py-1 text-xs text-muted">{templateHourLine(asm.templateHours)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function UnresolvedTab({
  view,
  draft,
  onChange,
}: {
  view: EstimatingView;
  draft: EstimatingMapping;
  onChange: (next: Partial<EstimatingMapping>) => void;
}) {
  if (!view.unresolved.length) return <p className="text-sm text-muted">Every part line matched a list.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead><tr className="text-muted"><th className="py-1 pr-3">Part</th><th className="py-1 pr-3">Tabs</th><th className="py-1 pr-3">Manual</th><th className="py-1">Choice</th></tr></thead>
        <tbody>
          {view.unresolved.map((item) => (
            <tr key={item.key} className="border-t border-border">
              <td className="py-1 pr-3 text-fg">{item.partNumber}</td>
              <td className="py-1 pr-3">{item.sheets}</td>
              <td className="py-1 pr-3">{item.manualPart || "—"}</td>
              <td className="py-1">
                <select
                  className={input}
                  value={draft.unresolved[item.key] ?? item.decision}
                  onChange={(e) => onChange({ unresolved: { ...draft.unresolved, [item.key]: e.target.value as "skip" | "create" } })}
                >
                  <option value="skip">Skip</option>
                  <option value="create">Create from the manual fields</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RatesTab({
  view,
  draft,
  onChange,
}: {
  view: EstimatingView;
  draft: EstimatingMapping;
  onChange: (next: Partial<EstimatingMapping>) => void;
}) {
  if (!view.rates.length) return <p className="text-sm text-muted">No rates tab is selected.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead><tr className="text-muted"><th className="py-1 pr-3">Label</th><th className="py-1 pr-3">Value</th><th className="py-1">Kind</th></tr></thead>
        <tbody>
          {view.rates.map((rate) => (
            <tr key={rate.row} className="border-t border-border">
              <td className="py-1 pr-3 text-fg">{rate.label}</td>
              <td className="py-1 pr-3">{rate.value}</td>
              <td className="py-1">
                <select
                  className={input}
                  value={draft.rateKinds[String(rate.row)] ?? rate.kind}
                  onChange={(e) => onChange({ rateKinds: { ...draft.rateKinds, [String(rate.row)]: e.target.value as RateKind } })}
                >
                  <option value="rate">Rate</option>
                  <option value="percent">Percent</option>
                  <option value="multiplier">Multiplier</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CustomerTab({ view }: { view: EstimatingView }) {
  return (
    <div className="space-y-2">
      <Stat label="Customer prices" value={view.customerPriceCount} />
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="text-muted"><th className="py-1 pr-3">Part</th><th className="py-1 pr-3">Raw</th><th className="py-1 pr-3">Misc</th><th className="py-1">Markup</th></tr></thead>
          <tbody>
            {view.customerPrices.map((row) => (
              <tr key={row.key} className="border-t border-border">
                <td className="py-1 pr-3 text-fg">{row.partNumber}</td>
                <td className="py-1 pr-3">{row.raw}</td>
                <td className="py-1 pr-3">{row.misc}</td>
                <td className="py-1">{row.markup}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ReconcileTab({ view }: { view: EstimatingView }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-muted">
            <th className="py-1 pr-3">Assembly</th>
            <th className="py-1 pr-3">Material</th>
            <th className="py-1 pr-3">Book</th>
            <th className="py-1 pr-3">Diff</th>
            <th className="py-1 pr-3">Hours</th>
            <th className="py-1 pr-3">Book</th>
            <th className="py-1">Diff</th>
          </tr>
        </thead>
        <tbody>
          {view.assemblies.map((asm) => (
            <tr key={asm.code} className="border-t border-border">
              <td className="py-1 pr-3 text-fg">{asm.code}</td>
              <td className="py-1 pr-3">{asm.material.toFixed(2)}</td>
              <td className="py-1 pr-3">{asm.bookMaterial == null ? "—" : asm.bookMaterial.toFixed(2)}</td>
              <td className={cn("py-1 pr-3", asm.materialOk === false && "text-danger")}>{asm.materialDiff == null ? "—" : asm.materialDiff.toFixed(2)}</td>
              <td className="py-1 pr-3">{displayHours(asm.hours)}</td>
              <td className="py-1 pr-3">{asm.bookHours == null ? "—" : displayHours(asm.bookHours)}</td>
              <td className={cn("py-1", asm.hoursOk === false && "text-danger")}>{asm.hoursDiff == null ? "—" : asm.hoursDiff.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
