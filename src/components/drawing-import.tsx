import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { IMPORT_FIELDS } from "@/lib/engineering/import-csv";
import { SOURCE_LABEL, TITLE_FIELD_LABEL, type FieldSource } from "@/lib/engineering/title-block-core";
import {
  advanceDrawingImportFile,
  beginDrawingImportFile,
  cancelDrawingImportFile,
  drawingImportLogFile,
  openDrawingImportFile,
  pauseDrawingImportFile,
  previewDrawingImportFile,
  putDrawingImportChunkFile,
  readDrawingImportFile,
  readVaultStructureFile,
  saveDrawingImportSheetFile,
  suggestDrawingImportSheet,
  dropDrawingImportFile,
} from "@/lib/engineering/api";
import { isEngineeringNotFound } from "@/lib/engineering/gate";
import { cn } from "@/lib/cn";

const STEPS = [
  ["source", "Source"],
  ["place", "Place"],
  ["columns", "Columns"],
  ["preview", "Preview"],
  ["run", "Run"],
] as const;

type Step = (typeof STEPS)[number][0];
type Source = "vault" | "pdm" | "folder" | "zip";
type Conflict = "skip" | "revision" | "rename";

const SOURCES: [Source, string][] = [
  ["vault", "Vault export"],
  ["pdm", "PDM export"],
  ["folder", "Network folder"],
  ["zip", "Zip"],
];

function FieldBadge({ label, value, source }: { label: string; value: string; source: FieldSource | undefined }) {
  if (!value) return null;
  const name = source ? SOURCE_LABEL[source] : "";
  return (
    <span className="inline-flex w-fit items-baseline gap-1">
      <span className="text-muted">{label}</span>
      <span>{value}</span>
      {name ? <span className="rounded-sm border border-border px-1 text-[10px] uppercase tracking-wide text-muted">{name}</span> : null}
    </span>
  );
}

function folderLabel(folders: { id: string; parentId: string | null; name: string }[], id: string): string {
  const names: string[] = [];
  let current = folders.find((folder) => folder.id === id);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    const parentId = current.parentId;
    current = parentId ? folders.find((folder) => folder.id === parentId) : undefined;
  }
  return names.join(" / ");
}

async function chunkZip(batchId: string, file: File): Promise<void> {
  const size = 256 * 1024;
  let offset = 0;
  while (offset < file.size) {
    const slice = new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    let binary = "";
    for (let i = 0; i < slice.length; i += 0x8000) binary += String.fromCharCode(...slice.subarray(i, i + 0x8000));
    await putDrawingImportChunkFile({ data: { batchId, offset, base64: btoa(binary) } });
    offset += slice.length;
  }
}

export function DrawingImportPanel({ initialFolderId = null }: { initialFolderId?: string | null }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("source");
  const [source, setSource] = useState<Source>("vault");
  const [folderPath, setFolderPath] = useState("");
  const [zip, setZip] = useState<File | null>(null);
  const [conflict, setConflict] = useState<Conflict>("skip");
  const [targetFolderId, setTargetFolderId] = useState(initialFolderId ?? "");
  const [batchId, setBatchId] = useState("");
  const [csvText, setCsvText] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [headers, setHeaders] = useState<string[]>([]);
  const [grantId, setGrantId] = useState<string | null>(null);
  const [undoGrant, setUndoGrant] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const structure = useQuery({
    queryKey: ["vault-structure"],
    queryFn: () => readVaultStructureFile(),
  });
  const job = useQuery({
    queryKey: ["drawing-import", batchId],
    queryFn: () => readDrawingImportFile({ data: { batchId } }),
    enabled: batchId !== "",
    refetchInterval: (query) => {
      const data = query.state.data;
      return data && "counts" in data && data.status === "running" ? 1500 : false;
    },
  });
  const folders = structure.data && !isEngineeringNotFound(structure.data) ? structure.data.folders : [];
  const view = job.data && "counts" in job.data ? job.data : null;

  const open = useMutation({
    mutationFn: async () => {
      const opened = await openDrawingImportFile({
        data: {
          source,
          conflict,
          targetFolderId: targetFolderId || null,
          path: source === "zip" ? undefined : folderPath,
          filename: zip?.name,
          totalBytes: source === "zip" ? zip?.size : undefined,
        },
      });
      if (!opened || isEngineeringNotFound(opened)) throw new Error("Not found");
      if (source === "zip") {
        if (!zip) throw new Error("Choose a zip.");
        await chunkZip(opened.batchId, zip);
      }
      return opened.batchId;
    },
    onSuccess: async (id) => {
      setBatchId(id);
      setNote(null);
      setStep("columns");
      await qc.invalidateQueries({ queryKey: ["drawing-import", id] });
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not open that import."),
  });

  const sheet = useMutation({
    mutationFn: async (csvText: string) => {
      const saved = await saveDrawingImportSheetFile({
        data: { batchId, csvText, mapping, conflict, targetFolderId: targetFolderId || null },
      });
      if (!saved || isEngineeringNotFound(saved)) throw new Error("Not found");
      return saved;
    },
    onSuccess: () => {
      setNote(null);
      setStep("preview");
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not save the columns."),
  });

  const preview = useMutation({
    mutationFn: async () => {
      const result = await previewDrawingImportFile({ data: { batchId } });
      if (!result || isEngineeringNotFound(result)) throw new Error("Not found");
      return result;
    },
    onSuccess: async () => {
      setNote(null);
      await qc.invalidateQueries({ queryKey: ["drawing-import", batchId] });
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not preview."),
  });

  const run = useMutation({
    mutationFn: async () => {
      const started = await beginDrawingImportFile({ data: { batchId, grantId: grantId ?? "" } });
      if (!started || isEngineeringNotFound(started)) throw new Error("Not found");
      return started;
    },
    onSuccess: async (result) => {
      setNote(null);
      await qc.invalidateQueries({ queryKey: ["drawing-import", batchId] });
      if (result && "processed" in result && result.status === "running" && !result.busy) tick.mutate();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not start the import."),
  });

  const tick = useMutation({
    mutationFn: () => advanceDrawingImportFile({ data: { batchId } }),
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: ["drawing-import", batchId] });
      if (result && "processed" in result && result.status === "running" && !result.busy) tick.mutate();
    },
  });

  async function onCsv(file: File | null) {
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    const suggested = await suggestDrawingImportSheet({ data: { source, csvText: text } });
    if (!suggested || !("headers" in suggested)) return;
    setHeaders(suggested.headers);
    setMapping(suggested.suggested);
  }

  return (
    <div data-help="drawing-import" className="flex w-fit max-w-full flex-col gap-3">
      <div role="tablist" aria-label="Import drawings" className="flex gap-1">
        {STEPS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={step === id}
            className={cn(
              "h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium",
              step === id ? "border-border bg-surface text-fg" : "border-transparent text-muted",
            )}
            onClick={() => setStep(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {step === "source" ? (
        <div className="flex w-fit flex-col gap-2">
          <div className="flex flex-wrap gap-1">
            {SOURCES.map(([id, label]) => (
              <Button key={id} type="button" size="sm" variant={source === id ? "primary" : "secondary"} onClick={() => setSource(id)}>
                {label}
              </Button>
            ))}
          </div>
          {source === "zip" ? (
            <label className="flex w-fit flex-col gap-1 text-xs text-muted">
              Zip
              <input className="w-fit text-sm" type="file" accept=".zip,application/zip" onChange={(event) => setZip(event.target.files?.[0] ?? null)} />
            </label>
          ) : (
            <label className="flex w-fit flex-col gap-1 text-xs text-muted">
              Folder on the files host
              <Input className="w-72" value={folderPath} onChange={(event) => setFolderPath(event.target.value)} />
            </label>
          )}
          <Button type="button" size="sm" variant="secondary" onClick={() => setStep("place")}>
            Next
          </Button>
        </div>
      ) : null}
      {step === "place" ? (
        <div className="flex w-fit flex-col gap-2">
          <p data-testid="drawing-import-target" className="text-sm">
            Into: {targetFolderId ? `Vault / ${folderLabel(folders, targetFolderId)}` : "Vault"}
          </p>
          <label className="flex w-fit flex-col gap-1 text-xs text-muted">
            Target folder
            <Select className="w-auto max-w-72" value={targetFolderId} onChange={(event) => setTargetFolderId(event.target.value)}>
              <option value="">Vault root</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folderLabel(folders, folder.id)}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex w-fit flex-col gap-1 text-xs text-muted">
            When a drawing is already there
            <Select className="w-auto max-w-48" value={conflict} onChange={(event) => setConflict(event.target.value as Conflict)}>
              <option value="skip">Skip</option>
              <option value="revision">New revision</option>
              <option value="rename">Rename</option>
            </Select>
          </label>
          <Button type="button" size="sm" disabled={open.isPending} onClick={() => open.mutate()}>
            Continue
          </Button>
        </div>
      ) : null}
      {step === "columns" ? (
        <div className="flex w-fit flex-col gap-2">
          <label className="flex w-fit flex-col gap-1 text-xs text-muted">
            Properties CSV
            <input className="w-fit text-sm" type="file" accept=".csv,text/csv" onChange={(event) => void onCsv(event.target.files?.[0] ?? null)} />
          </label>
          {headers.map((header) => (
            <label key={header} className="flex w-fit items-center gap-2 text-xs text-muted">
              <span className="w-36 truncate">{header}</span>
              <Select
                className="w-auto max-w-48"
                value={mapping[header] ?? ""}
                onChange={(event) => setMapping({ ...mapping, [header]: event.target.value })}
              >
                <option value="">Skip</option>
                {IMPORT_FIELDS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
          ))}
          <Button type="button" size="sm" variant="secondary" disabled={!batchId || sheet.isPending} onClick={() => sheet.mutate(csvText)}>
            Use these columns
          </Button>
        </div>
      ) : null}
      {step === "preview" ? (
        <div className="flex w-fit flex-col gap-2">
          <p className="text-sm">Into: {targetFolderId ? `Vault / ${folderLabel(folders, targetFolderId)}` : "Vault"}</p>
          <Button type="button" size="sm" disabled={!batchId || preview.isPending} onClick={() => preview.mutate()}>
            Dry run
          </Button>
          {view ? (
            <p className="text-sm">
              {view.counts.files} files, {view.counts.drawings} drawings, {view.counts.revisions} revisions, {view.counts.bytes} bytes.
              {view.counts.duplicates ? ` ${view.counts.duplicates} duplicates.` : ""}
              {view.counts.unsupported ? ` ${view.counts.unsupported} unsupported.` : ""}
              {view.counts.missing ? ` ${view.counts.missing} missing.` : ""}
              {view.counts.quota ? ` ${view.counts.quota} stopped for quota.` : ""}
            </p>
          ) : null}
          <ul className="flex w-fit flex-col gap-2">
            {(view?.rows ?? []).map((row) => (
              <li key={row.path + row.result} className="flex w-fit flex-col gap-1 text-xs">
                <span>
                  {row.path} · {row.result} · {row.message}
                </span>
                {row.titleNote ? <span className="text-muted">{row.titleNote}</span> : null}
                <span className="flex w-fit flex-wrap items-baseline gap-x-3 gap-y-1">
                  <FieldBadge label={TITLE_FIELD_LABEL.partNumber} value={row.drawingNumber} source={row.sources?.partNumber} />
                  <FieldBadge label={TITLE_FIELD_LABEL.title} value={row.title} source={row.sources?.title} />
                  <FieldBadge label={TITLE_FIELD_LABEL.description} value={row.description} source={row.sources?.description} />
                  <FieldBadge label={TITLE_FIELD_LABEL.revision} value={row.revision} source={row.sources?.revision} />
                  <FieldBadge label={TITLE_FIELD_LABEL.material} value={row.material} source={row.sources?.material} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {step === "run" ? (
        <div className="flex w-fit flex-col gap-2">
          <p className="text-sm">Into: {targetFolderId ? `Vault / ${folderLabel(folders, targetFolderId)}` : "Vault"}</p>
          <MajorStepUp action="drawing.import" scope={batchId || "import"} idPrefix="drawing-import" onGrant={setGrantId} />
          <div className="flex flex-wrap gap-1">
            <Button type="button" size="sm" disabled={!batchId || grantId == null || run.isPending || view?.status === "running"} onClick={() => run.mutate()}>
              Import drawings
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={!batchId || tick.isPending} onClick={() => tick.mutate()}>
              Resume
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={!batchId} onClick={() => void pauseDrawingImportFile({ data: { batchId } }).then(() => qc.invalidateQueries({ queryKey: ["drawing-import", batchId] }))}>
              Pause
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={!batchId} onClick={() => void cancelDrawingImportFile({ data: { batchId } }).then(() => qc.invalidateQueries({ queryKey: ["drawing-import", batchId] }))}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!batchId}
              onClick={() =>
                void drawingImportLogFile({ data: { batchId } }).then((log) => {
                  if (!log || isEngineeringNotFound(log)) return;
                  const blob = new Blob([log.text], { type: "text/csv" });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = log.filename;
                  link.click();
                  URL.revokeObjectURL(url);
                })
              }
            >
              Download log
            </Button>
          </div>
          {view ? (
            <p className="text-sm">
              {view.status}. {view.processed} of {view.total} files.
            </p>
          ) : null}
          <Button type="button" size="sm" variant="ghost" onClick={() => setUndoing(true)}>
            Undo this import
          </Button>
          {undoing ? (
            <>
              <MajorStepUp action="drawing.import-undo" scope={batchId || "undo"} idPrefix="drawing-import-undo" onGrant={setUndoGrant} />
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={!batchId || undoGrant == null}
                onClick={() =>
                  void dropDrawingImportFile({ data: { batchId, grantId: undoGrant ?? "" } }).then(() =>
                    qc.invalidateQueries({ queryKey: ["drawing-import", batchId] }),
                  )
                }
              >
                Undo batch
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {note ? <p className="text-sm text-danger">{note}</p> : null}
    </div>
  );
}
