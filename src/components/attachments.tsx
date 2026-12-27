import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { getUploadLimits, putFileChunk, startFileUpload } from "@/lib/file-chunks";
import { eachUploadChunk, fileToBase64, prepareShelfUpload, uploadChunkCount } from "@/lib/file-b64";
import { addAttachment, deleteAttachment, finishShelfUpload, getAttachment } from "@/lib/jobs";
import { SHELF_FILE_MAX_BYTES, shelfUploadLimits } from "@/lib/upload-limit";
import type { AttachmentMeta, Job } from "@/lib/types";
import { FileUploadPick } from "@/components/file-upload-pick";
import { StepConfirm } from "@/components/step-confirm";
import { SubmittedRevisionError } from "@/components/submitted-revision-error";

function isTextType(ct: string): boolean {
  return ct.startsWith("text/") || ct === "application/json" || ct === "application/xml";
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function Attachments({
  job,
  jobRef,
  onNeedJob,
  onSaved,
  onUploadSettled,
  locked = false,
}: {
  job: Job | null;
  /** Existing job number from the URL — enough to upload. Do not re-check fields. */
  jobRef?: string;
  onNeedJob?: () => Promise<Job>;
  onSaved: (job: Job) => void;
  /** Fires after an upload that had to open the estimate first, success or failure. */
  onUploadSettled?: () => void;
  locked?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const existingRef = job?.number || jobRef || "";

  const upload = useMutation({
    mutationFn: async (file: File) => {
      setError(null);
      setSavedNote(null);
      setProgress("Scanning…");
      let limits = shelfUploadLimits();
      try {
        const got = await getUploadLimits();
        if (got.requestMax > 0) limits = { requestMax: got.requestMax, fileMax: SHELF_FILE_MAX_BYTES };
      } catch {
        /* One request stays 8 MB. The shelf file stays 100 MB. */
      }
      const ready = await prepareShelfUpload(file, limits);
      let ref = existingRef;
      let createdHere = false;
      try {
        if (!ref) {
          if (!onNeedJob) throw new Error("Select a file");
          const created = await onNeedJob();
          ref = created.number;
          createdHere = true;
        }
        if (ready.mode === "chunk") {
          const total = uploadChunkCount(ready.file.size);
          const started = await startFileUpload({
            data: {
              kind: "shelf",
              ref,
              filename: ready.file.name,
              contentType: ready.file.type || "application/octet-stream",
              totalChunks: total,
            },
          });
          await eachUploadChunk(ready.file, async ({ seq, base64 }) => {
            setProgress(`Sending ${seq + 1} of ${total}…`);
            await putFileChunk({ data: { id: started.id, seq, base64 } });
          });
          setProgress("Scanning…");
          const next = await finishShelfUpload({ data: { id: started.id } });
          return { next, filename: ready.file.name, binary: !isTextType(ready.file.type) };
        }
        const next = await addAttachment({
          data: {
            ref,
            filename: ready.file.name,
            contentType: ready.file.type || "application/octet-stream",
            base64: await fileToBase64(ready.file),
          },
        });
        return { next, filename: ready.file.name, binary: !isTextType(ready.file.type) };
      } finally {
        if (createdHere) onUploadSettled?.();
      }
    },
    onSuccess: ({ next, filename, binary }) => {
      setProgress(null);
      setSavedNote(`Saved ${filename}. Scanned clean (${binary ? "binary" : "text"}).`);
      onSaved(next);
    },
    onError: (err) => {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Upload failed");
    },
  });

  const [drop, setDrop] = useState<AttachmentMeta | null>(null);
  const del = useMutation({
    mutationFn: (input: { file: AttachmentMeta; grantId: string }) => {
      const ref = existingRef;
      if (!ref) throw new Error("No job");
      return deleteAttachment({ data: { ref, id: input.file.id, shelf: Boolean(input.file.shelf), grantId: input.grantId } });
    },
    onSuccess: (next) => {
      setSavedNote(null);
      onSaved(next);
    },
  });

  async function download(file: AttachmentMeta) {
    const ref = existingRef;
    if (!ref) return;
    const payload = await getAttachment({ data: { ref, id: file.id, shelf: Boolean(file.shelf) } });
    const bin = atob(payload.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: payload.contentType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = payload.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  const files = job?.attachments ?? [];

  return (
    <div className="sm:col-span-2" data-help="est-files">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">
          Files
        </span>
        <FileUploadPick
          pending={upload.isPending}
          pendingLabel={progress || "Scanning…"}
          disabled={locked}
          status={savedNote}
          onPick={(files) => {
            const file = files[0];
            if (file) upload.mutate(file);
          }}
        />
        <span className="text-xs text-muted">One copy on the shelf. Photos are reduced to fit. Large PDFs are sent in pieces. Files up to 100 MB.</span>
      </div>
      <SubmittedRevisionError message={error} jobNumber={existingRef} onRevised={onSaved} />
      {files.length > 0 && (
        <ul className="mt-3 space-y-2">
          {files.map((file) => (
            <li
              key={file.shelf ? `s-${file.id}` : `a-${file.id}`}
              className="flex flex-wrap items-center gap-3 rounded-sm border border-border px-3 py-2"
            >
              <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">
                {file.status === "obsolete"
                  ? "Obsolete"
                  : file.docClass
                    ? file.rev
                      ? `${file.docClass} r${file.rev}`
                      : file.docClass
                    : "File"}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm">{file.filename}</span>
              <span className="text-xs tabular-nums text-muted">{formatSize(file.size)}</span>
              <button
                type="button"
                className="text-sm text-primary underline-offset-4 hover:underline"
                onClick={() => void download(file)}
              >
                Download
              </button>
              {locked || (file.shelf && file.status && file.status !== "draft") ? null : (
                <button
                  type="button"
                  className="rounded-full bg-danger/20 px-3 py-1 text-xs font-medium text-danger"
                  onClick={() => setDrop(file)}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {drop && existingRef ? (
        <StepConfirm
          title={`Delete ${drop.filename}?`}
          label="Confirm delete file"
          action="attachment.delete"
          scope={`${existingRef}:${drop.id}:${drop.shelf ? "shelf" : "file"}`}
          idPrefix="attachment-delete"
          busy={del.isPending}
          danger
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          onCancel={() => setDrop(null)}
          onConfirm={(grantId) => {
            const file = drop;
            setDrop(null);
            del.mutate({ file, grantId });
          }}
        >
          <p className="text-xs text-muted">This removes the file from the estimate. It does not go to Trash.</p>
        </StepConfirm>
      ) : null}
    </div>
  );
}
