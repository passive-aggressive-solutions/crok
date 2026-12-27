import { Paperclip, X } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { fileToBase64 } from "@/lib/file-b64";
import {
  FEEDBACK_FILE_ACCEPT,
  FEEDBACK_FILE_ADD,
  feedbackByteLabel,
  feedbackFileSizeError,
  feedbackFileView,
  reviewFeedbackFile,
  type FeedbackRoom,
} from "@/lib/feedback-files-core";
import type { FeedbackFileMeta } from "@/lib/feedback-core";
import { cn } from "@/lib/cn";

export type FeedbackPendingFile = {
  filename: string;
  contentType: string;
  sizeBytes: number;
  base64: string;
};

/**
 * Drop a file on the note, or pick one. Over-limit files stay off the note
 * and the reason is shown here. The server checks the same rules again.
 */
export function FeedbackAttach({
  count,
  usedBytes,
  enabled = true,
  busy = false,
  hint,
  children,
  onAdded,
}: {
  count: number;
  usedBytes: number;
  enabled?: boolean;
  busy?: boolean;
  hint?: string;
  children: ReactNode;
  onAdded: (files: FeedbackPendingFile[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function take(list: File[]) {
    setOver(false);
    if (!list.length) return;
    if (!enabled) {
      setError(FEEDBACK_FILE_ADD);
      return;
    }
    if (busy) return;
    const room: FeedbackRoom = { count, bytes: usedBytes };
    const added: FeedbackPendingFile[] = [];
    let problem: string | null = null;
    for (const file of list) {
      const early = feedbackFileSizeError(file.size, room);
      if (early) {
        problem = early;
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const checked = reviewFeedbackFile(file.name, bytes.byteLength, bytes, room);
      if ("error" in checked) {
        problem = checked.error;
        continue;
      }
      added.push({
        filename: checked.filename,
        contentType: checked.contentType,
        sizeBytes: bytes.byteLength,
        base64: await fileToBase64(new Blob([bytes])),
      });
      room.count += 1;
      room.bytes += bytes.byteLength;
    }
    setError(problem);
    if (added.length) onAdded(added);
  }

  function onDragOver(event: DragEvent) {
    if (![...event.dataTransfer.types].includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (enabled && !busy) setOver(true);
  }

  function onDragLeave(event: DragEvent) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setOver(false);
  }

  function onDrop(event: DragEvent) {
    if (![...event.dataTransfer.types].includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    void take(Array.from(event.dataTransfer.files));
  }

  return (
    <div
      data-testid="feedback-compose"
      className={cn("min-w-0 rounded-md", over && "ring-2 ring-primary")}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {children}
      {enabled ? (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <input
            ref={input}
            type="file"
            accept={FEEDBACK_FILE_ACCEPT}
            multiple
            disabled={busy}
            className="sr-only"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void take(files);
            }}
          />
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg disabled:opacity-40"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <Paperclip className="size-3.5" aria-hidden />
            {busy ? "Saving…" : "Attach"}
          </button>
          {error ? (
            <p className="text-xs text-danger" role="alert" data-testid="feedback-file-error">
              {error}
            </p>
          ) : hint ? (
            <p className="text-xs text-muted">{hint}</p>
          ) : null}
        </div>
      ) : error ? (
        <p className="mt-1 text-xs text-danger" role="alert" data-testid="feedback-file-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function FeedbackPendingChips({
  files,
  onRemove,
}: {
  files: FeedbackPendingFile[];
  onRemove: (index: number) => void;
}) {
  if (!files.length) return null;
  return (
    <ul className="flex flex-wrap gap-1">
      {files.map((file, index) => (
        <li
          key={`${file.filename}-${index}`}
          className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-raised px-2 py-0.5 text-xs"
        >
          <span className="max-w-40 truncate">{file.filename}</span>
          <span className="tabular-nums text-muted">{feedbackByteLabel(file.sizeBytes)}</span>
          <button type="button" aria-label={`Remove ${file.filename}`} className="text-muted hover:text-fg" onClick={() => onRemove(index)}>
            <X className="size-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The note's files, beside the words. Images sit inline. Other types open or download. */
export function FeedbackFileList({
  files,
  onRemove,
}: {
  files: FeedbackFileMeta[];
  onRemove?: (id: string) => void;
}) {
  if (!files.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap items-start gap-2" data-testid="feedback-files">
      {files.map((file) => {
        const view = feedbackFileView(file);
        return (
          <li key={file.id} data-testid="feedback-file" className="min-w-0">
            {view.image ? (
              <a href={view.href} target="_blank" rel="noreferrer" className="block w-fit">
                <img
                  src={view.href}
                  alt={view.filename}
                  className="max-h-24 max-w-full rounded-md border border-border object-contain"
                />
                <span className="mt-0.5 block max-w-40 truncate text-[11px] text-muted">{view.filename}</span>
              </a>
            ) : (
              <a
                href={view.href}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-raised px-2 py-1 text-xs text-fg hover:border-primary/40"
              >
                <Paperclip className="size-3.5 shrink-0 text-muted" aria-hidden />
                <span className="max-w-40 truncate">{view.filename}</span>
                <span className="shrink-0 tabular-nums text-muted">{view.sizeLabel}</span>
              </a>
            )}
            {onRemove ? (
              <button
                type="button"
                className="mt-0.5 text-[11px] text-muted hover:text-danger"
                onClick={() => onRemove(file.id)}
              >
                Remove
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
