import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MajorStepUp } from "@/components/major-step-up";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { fileToBase64, fitsFunctionBody, UPLOAD_CHUNK_BYTES } from "@/lib/file-b64";
import {
  ADD_BATCH_FILE_CAP,
  drawingAddMark,
  drawingAddNeedsStepUp,
  drawingAddStatusText,
  drawingNumberFromName,
  drawingTitleFromName,
  formatDrawingBytes,
  planDrawingAdd,
  uploadDestinationLabel,
  vaultFolderLabel,
  type AddConflict,
  type AddIncoming,
  type AddPlanRow,
} from "@/lib/engineering/add-batch-core";
import { isEngineeringNotFound } from "@/lib/engineering/gate";
import { DRAWING_MAX_BYTES_DEFAULT } from "@/lib/engineering/settings";
import { openDrawingAddFile, putDrawingAddChunkFile, storeDrawingFile } from "@/lib/engineering/api";
import type { DrawingListItem, DrawingRegister } from "@/lib/engineering/store";

type Pick = { key: string; file: File; relativePath: string; folder: boolean };

type Outcome = { result: "added" | "revision" | "failed" | "skipped"; message: string };

const STEP_UP = "Confirm with your sign-in method";

export function DrawingAdd({
  folderId,
  folders,
  drawings,
  initialFiles = null,
  onClose,
}: {
  folderId: string | null;
  folders: DrawingRegister["folders"];
  drawings: DrawingListItem[];
  initialFiles?: File[] | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const grantOnce = useRef(false);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [folderPick, setFolderPick] = useState(false);
  const [preserve, setPreserve] = useState(true);
  const [conflict, setConflict] = useState<AddConflict>("skip");
  const [comment, setComment] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [sealed, setSealed] = useState<AddPlanRow[] | null>(null);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [summary, setSummary] = useState<{ added: number; skipped: number; failed: { filename: string; message: string }[] } | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const node = folderRef.current;
    if (!node) return;
    node.setAttribute("webkitdirectory", "");
    node.setAttribute("directory", "");
  }, []);

  useEffect(() => {
    if (!initialFiles?.length) return;
    const seeded = initialFiles.map((file, index) => toPick(file, index, Boolean(file.webkitRelativePath?.includes("/"))));
    setPicks(seeded);
    if (seeded.some((pick) => pick.folder)) setFolderPick(true);
  }, [initialFiles]);

  const pickedFolder = folderPick || picks.some((pick) => pick.folder);
  const plan = useMemo(() => {
    const planned = planDrawingAdd({
      files: picks.map(incomingOf),
      folderPick: pickedFolder,
      preserveFolders: preserve,
      conflict,
      maxBytes: DRAWING_MAX_BYTES_DEFAULT,
      existing: drawings.map((row) => ({ id: row.id, number: row.drawingNumber, folderId: row.folderId, filename: row.filename ?? "" })),
      folders,
      targetFolderId: folderId,
    });
    return "error" in planned ? null : planned;
  }, [picks, pickedFolder, preserve, conflict, drawings, folders, folderId]);
  const rows = sealed ?? plan?.rows ?? [];
  const duplicates = rows.some((row) => row.duplicate);
  const ready = rows.some((row) => row.status === "add" || row.status === "revision");
  const needsStepUp = drawingAddNeedsStepUp({ fileCount: picks.length, folderPick: pickedFolder });

  function addList(list: FileList | File[] | null, folder: boolean) {
    const files = list ? [...list] : [];
    if (!files.length) return;
    setSummary(null);
    setSealed(null);
    setBatchId(null);
    setOutcomes({});
    setProgress({});
    setPicks((prev) => {
      if (prev.length + files.length > ADD_BATCH_FILE_CAP) {
        setNote("That folder has too many files.");
        return prev;
      }
      setNote(null);
      const next = [...prev];
      files.forEach((file, index) => next.push(toPick(file, prev.length + index, folder)));
      return next;
    });
    if (folder) setFolderPick(true);
  }

  async function onDrop(event: DragEvent) {
    event.preventDefault();
    const dropped = await filesFromDrop(event.dataTransfer);
    if (!dropped.length) return;
    const folder = dropped.some((item) => item.folder);
    setSummary(null);
    setSealed(null);
    setBatchId(null);
    setOutcomes({});
    setProgress({});
    setPicks((prev) => {
      if (prev.length + dropped.length > ADD_BATCH_FILE_CAP) {
        setNote("That folder has too many files.");
        return prev;
      }
      setNote(null);
      return [...prev, ...dropped.map((item, index) => ({ ...item, key: `drop-${prev.length + index}-${item.relativePath}` }))];
    });
    if (folder) setFolderPick(true);
  }

  function removeRow(row: AddPlanRow) {
    if (busy) return;
    const drop = new Set([row.key, row.plotKey].filter(Boolean));
    setSealed(null);
    setBatchId(null);
    setSummary(null);
    setPicks((prev) => prev.filter((pick) => !drop.has(pick.key)));
  }

  async function uploadSingle(row: AddPlanRow) {
    const pick = picks.find((item) => item.key === row.key);
    if (!pick) return;
    setBusy(true);
    setNote(null);
    setProgress({ [row.key]: 10 });
    try {
      const result = await storeDrawingFile({
        data: {
          folderId,
          file: { filename: pick.file.name, base64: await fileToBase64(pick.file) },
          drawingNumber: row.number || drawingNumberFromName(pick.file.name),
          title: row.title || drawingTitleFromName(pick.file.name),
          comment,
        },
      });
      if (isEngineeringNotFound(result)) throw new Error("Not found");
      if (!alive.current) return;
      setProgress({ [row.key]: 100 });
      setOutcomes({ [row.key]: { result: "added", message: "Added." } });
      setSummary({ added: 1, skipped: 0, failed: [] });
      await qc.invalidateQueries({ queryKey: ["drawing-register"] });
    } catch (err) {
      if (!alive.current) return;
      const message = err instanceof Error ? err.message : "Could not add the file.";
      setOutcomes({ [row.key]: { result: "failed", message } });
      setSummary({ added: 0, skipped: 0, failed: [{ filename: row.filename, message }] });
      setNote(message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function uploadBatch(id: string, planned: AddPlanRow[], grantId: string) {
    setBusy(true);
    setNote(null);
    const byKey = new Map(picks.map((pick) => [pick.key, pick]));
    const next: Record<string, Outcome> = {};
    let stopped = "";
    for (const row of planned) {
      if (row.status !== "add" && row.status !== "revision") {
        next[row.key] = { result: "skipped", message: row.message };
        continue;
      }
      const pick = byKey.get(row.key);
      const plot = row.plotKey ? byKey.get(row.plotKey) : undefined;
      if (!pick) {
        next[row.key] = { result: "failed", message: "That file is missing." };
        continue;
      }
      try {
        const outcome = await sendRow(id, row, pick.file, plot?.file ?? null, grantId, (pct) => {
          if (alive.current) setProgress((prev) => ({ ...prev, [row.key]: pct }));
        });
        next[row.key] = outcome;
        if (alive.current) setOutcomes({ ...next });
      } catch (err) {
        const message = err instanceof Error ? err.message : "That file was not added.";
        if (message.startsWith(STEP_UP)) {
          stopped = message;
          break;
        }
        next[row.key] = { result: "failed", message };
        if (alive.current) setOutcomes({ ...next });
      }
    }
    if (!alive.current) return;
    setOutcomes(next);
    setSummary(tally(planned, next));
    setBusy(false);
    setBatchId(null);
    if (stopped) setNote(stopped);
    if (Object.values(next).some((item) => item.result === "added" || item.result === "revision")) {
      await qc.invalidateQueries({ queryKey: ["drawing-register"] });
    }
  }

  async function start() {
    if (busy || summary) return;
    if (!plan || !ready) return;
    const one = picks.length === 1 && !pickedFolder;
    const only = plan.rows.filter((row) => row.status === "add" || row.status === "revision");
    if (one && only.length === 1 && only[0]!.status === "add" && !only[0]!.plotKey && fitsFunctionBody(only[0]!.size)) {
      await uploadSingle(only[0]!);
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const opened = await openDrawingAddFile({
        data: {
          folderId,
          folderPick: pickedFolder,
          preserveFolders: preserve,
          conflict,
          comment,
          files: picks.map(incomingOf),
        },
      });
      if (isEngineeringNotFound(opened) || !opened || !("batchId" in opened)) throw new Error("Not found");
      if (!alive.current) return;
      setSealed(opened.rows);
      const work = opened.rows.some((row) => row.status === "add" || row.status === "revision");
      if (!work) {
        setSummary(tally(opened.rows, {}));
        setBusy(false);
        return;
      }
      if (opened.needsStepUp) {
        grantOnce.current = false;
        setBatchId(opened.batchId);
        setBusy(false);
        return;
      }
      await uploadBatch(opened.batchId, opened.rows, "");
    } catch (err) {
      if (!alive.current) return;
      setNote(err instanceof Error ? err.message : "Could not add the files.");
      setBusy(false);
    }
  }

  const target = uploadDestinationLabel(
    vaultFolderLabel(folders, folderId),
    picks.map((pick) => pick.relativePath),
  );
  return (
    <Dialog label="Add file" onClose={onClose}>
      <div data-testid="drawing-add-dialog" className="flex w-[min(22rem,100%)] flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Add file</h2>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
        <p data-testid="drawing-add-target" className="text-xs text-muted">
          Adding to: {target}
        </p>
        <div
          data-testid="drawing-add-drop"
          className="flex flex-col gap-2 rounded-sm border border-dashed border-border p-2"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => void onDrop(event)}
        >
          <p className="text-xs text-muted">Drop files or a folder</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => filesRef.current?.click()} disabled={busy}>
              Select files
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => folderRef.current?.click()} disabled={busy}>
              Select folder
            </Button>
          </div>
          <input
            ref={filesRef}
            data-testid="drawing-add-files"
            className="sr-only"
            type="file"
            multiple
            onChange={(event) => {
              addList(event.target.files, false);
              event.target.value = "";
            }}
          />
          <input
            ref={folderRef}
            data-testid="drawing-add-folder"
            className="sr-only"
            type="file"
            multiple
            onChange={(event) => {
              addList(event.target.files, true);
              event.target.value = "";
            }}
          />
        </div>
        {pickedFolder ? (
          <label className="flex w-fit items-center gap-2 text-sm">
            <input
              data-testid="drawing-add-preserve"
              type="checkbox"
              checked={preserve}
              disabled={busy}
              onChange={(event) => {
                setPreserve(event.target.checked);
                setSealed(null);
                setBatchId(null);
              }}
            />
            Keep folder structure
          </label>
        ) : null}
        {duplicates ? (
          <label className="flex w-fit flex-col gap-1 text-xs text-muted">
            Duplicates
            <Select
              data-testid="drawing-add-conflict"
              className="w-auto max-w-56"
              value={conflict}
              disabled={busy}
              onChange={(event) => {
                setConflict(event.target.value as AddConflict);
                setSealed(null);
                setBatchId(null);
              }}
            >
              <option value="skip">Skip duplicates</option>
              <option value="revision">Add as a new revision</option>
            </Select>
          </label>
        ) : null}
        {rows.length ? (
          <ul data-testid="drawing-add-queue" className="flex max-h-36 flex-col gap-1 overflow-y-auto">
            {rows.map((row) => {
              const outcome = outcomes[row.key];
              const pct = progress[row.key];
              const line = outcome
                ? outcome.result === "failed"
                  ? `Failed. ${outcome.message}`
                  : outcome.result === "revision"
                    ? "Added as a new revision."
                    : outcome.result === "added"
                      ? "Added."
                      : drawingAddStatusText(row)
                : pct != null
                  ? `Adding ${pct}%`
                  : drawingAddStatusText(row);
              const mark = outcome?.result === "failed" ? "!" : outcome?.result === "added" ? "+" : drawingAddMark(outcome?.result === "revision" ? "revision" : row.status);
              return (
                <li key={row.key} data-testid="drawing-add-row" className="flex items-start gap-2 text-xs">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">
                      <span aria-hidden="true">{mark} </span>
                      {row.number || row.filename}
                    </span>
                    <span className="text-muted"> {formatDrawingBytes(row.size)}</span>
                    <span className="block text-muted">{line}</span>
                    {row.plotFilename && !outcome ? <span className="block text-muted">Plot {row.plotFilename}</span> : null}
                  </span>
                  <button
                    type="button"
                    className="text-sm leading-none"
                    aria-label={`Remove ${row.filename}`}
                    disabled={busy}
                    onClick={() => removeRow(row)}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Comment
          <Input className="w-56" value={comment} disabled={busy || Boolean(summary)} onChange={(event) => setComment(event.target.value)} />
        </label>
        {note ? <p className="text-xs text-danger">{note}</p> : null}
        {summary ? (
          <div data-testid="drawing-add-summary" className="text-xs">
            <p>
              Added {summary.added}. Skipped {summary.skipped}. Failed {summary.failed.length}.
            </p>
            {summary.failed.map((item) => (
              <p key={`${item.filename}-${item.message}`}>
                Failed. {item.filename}: {item.message}
              </p>
            ))}
          </div>
        ) : null}
        {batchId && !summary ? (
          <MajorStepUp
            action="drawing.import"
            scope={batchId}
            idPrefix="drawing-add"
            onGrant={(grantId) => {
              if (grantId == null || grantOnce.current || !sealed) return;
              grantOnce.current = true;
              void uploadBatch(batchId, sealed, grantId);
            }}
          />
        ) : summary ? (
          <Button type="button" onClick={onClose}>
            Close
          </Button>
        ) : (
          <Button type="button" disabled={!ready || busy} onClick={() => void start()}>
            {busy ? "Adding…" : needsStepUp ? "Add files" : "Add file"}
          </Button>
        )}
      </div>
    </Dialog>
  );
}

function toPick(file: File, index: number, folder: boolean): Pick {
  const relativePath = folder ? file.webkitRelativePath || file.name : file.name;
  return { key: `f-${index}-${relativePath}`, file, relativePath, folder };
}

function incomingOf(pick: Pick): AddIncoming {
  return { key: pick.key, filename: pick.file.name, relativePath: pick.relativePath, size: pick.file.size };
}

function tally(rows: readonly AddPlanRow[], outcomes: Record<string, Outcome>) {
  let added = 0;
  let skipped = 0;
  const failed: { filename: string; message: string }[] = [];
  for (const row of rows) {
    const outcome = outcomes[row.key];
    const result = outcome?.result ?? (row.status === "add" || row.status === "revision" ? "" : "skipped");
    if (result === "added" || result === "revision") added += 1;
    else if (result === "failed") failed.push({ filename: row.filename, message: outcome?.message || row.message });
    else skipped += 1;
  }
  return { added, skipped, failed };
}

async function sendRow(
  batchId: string,
  row: AddPlanRow,
  file: File,
  plot: File | null,
  grantId: string,
  onProgress: (pct: number) => void,
): Promise<Outcome> {
  const total = file.size + (plot?.size ?? 0);
  let fileGot = 0;
  let plotGot = 0;
  const send = async (part: "file" | "plot", blob: File) => {
    let offset = 0;
    while (offset < blob.size) {
      const end = Math.min(blob.size, offset + UPLOAD_CHUNK_BYTES);
      const result = await putDrawingAddChunkFile({
        data: {
          batchId,
          key: row.key,
          grantId,
          part,
          offset,
          base64: await fileToBase64(blob.slice(offset, end)),
        },
      });
      if (isEngineeringNotFound(result) || !result || !("received" in result)) throw new Error("Not found");
      if (part === "file") fileGot = result.received;
      else plotGot = result.received;
      onProgress(total > 0 ? Math.min(100, Math.round(((fileGot + plotGot) / total) * 100)) : 100);
      if (result.result === "failed") return result;
      if (result.done) return result;
      if (result.received <= offset) throw new Error("That upload did not advance.");
      offset = result.received;
    }
    return null;
  };
  const fileResult = await send("file", file);
  if (fileResult?.result === "failed") return { result: "failed", message: fileResult.message };
  const plotResult = plot ? await send("plot", plot) : fileResult;
  const final = plotResult ?? fileResult;
  if (!final || final.result === "failed") return { result: "failed", message: final?.message || "That file was not added." };
  if (final.result === "revision") return { result: "revision", message: final.message };
  if (final.result === "added") return { result: "added", message: final.message };
  return { result: "added", message: "Added." };
}

async function filesFromDrop(data: DataTransfer): Promise<Pick[]> {
  const items = [...data.items];
  const entries = items.flatMap((item) => {
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.();
    return entry ? [entry] : [];
  });
  if (entries.length) {
    const out: Pick[] = [];
    for (const entry of entries) out.push(...(await walkEntry(entry, "")));
    if (out.length) return out;
  }
  return [...data.files].map((file, index) => toPick(file, index, false));
}

async function walkEntry(entry: FileSystemEntry, prefix: string): Promise<Pick[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    const relativePath = prefix ? `${prefix}/${file.name}` : file.name;
    return [{ key: "", file, relativePath, folder: Boolean(prefix) }];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    children.push(...batch);
  }
  const next = prefix ? `${prefix}/${entry.name}` : entry.name;
  const out: Pick[] = [];
  for (const child of children) out.push(...(await walkEntry(child, next)));
  return out;
}
