/**
 * Job files Trash: what was deleted on this job, by whom and when, with
 * Restore (edit rights) and Permanently delete (owner or admin, confirmed).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { File as FileIcon, Folder, RotateCcw, Trash2, X } from "lucide-react";
import { PaneModal } from "@/components/ui/pane-frame";
import { MajorStepUp } from "@/components/major-step-up";
import { StepConfirm } from "@/components/step-confirm";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { jobTrash, purgeJobTrash, restoreJobTrash, setJobTrashRetention } from "@/lib/job-explorer";

type Entry = Awaited<ReturnType<typeof jobTrash>>[number];

function when(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function JobTrash({
  jobId,
  canEdit,
  canPurge,
  days,
  shopId,
  onClose,
  onChanged,
}: {
  jobId: number;
  canEdit: boolean;
  canPurge: boolean;
  days: number;
  shopId: string;
  onClose: () => void;
  onChanged: (text: string, bad?: boolean) => void;
}) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["job-trash", jobId], queryFn: () => jobTrash({ data: { jobId } }) });
  const [sure, setSure] = useState<Entry | null>(null);
  const [grant, setGrant] = useState<string | null>(null);
  const [restoreAsk, setRestoreAsk] = useState<Entry | null>(null);
  const [keepOpen, setKeepOpen] = useState(false);
  const [keepDays, setKeepDays] = useState(String(days));
  const done = (text: string) => {
    void qc.invalidateQueries({ queryKey: ["job-trash", jobId] });
    void qc.invalidateQueries({ queryKey: ["field-job"] });
    void qc.invalidateQueries({ queryKey: ["field-jobs"] });
    void qc.invalidateQueries({ queryKey: ["my-jobs"] });
    onChanged(text);
  };
  const fail = (e: unknown) => onChanged(e instanceof Error ? e.message : String(e), true);
  const restore = useMutation({
    mutationFn: (input: { entry: Entry; grantId: string }) =>
      restoreJobTrash({ data: { batch: input.entry.batch, grantId: input.grantId } }).then((row) => ({ ...row, grantId: input.grantId })),
    onSuccess: (r) => {
      const noted = majorCommitNote(r.grantId, r.proof, `Restored ${r.name}${r.into ? ` to ${r.into}` : " to the job top"}.`);
      if (!noted.ok) {
        onChanged(noted.text, true);
        return;
      }
      done(noted.text);
    },
    onError: fail,
  });
  const keep = useMutation({
    mutationFn: (input: { days: number; grantId: string }) => setJobTrashRetention({ data: input }),
    onSuccess: (row, input) => {
      const noted = majorCommitNote(input.grantId, row.proof, `Trash keeps files for ${row.days} days.`);
      setKeepOpen(false);
      void qc.invalidateQueries({ queryKey: ["job-files-rights"] });
      onChanged(noted.text, !noted.ok);
    },
    onError: fail,
  });
  const purge = useMutation({
    mutationFn: (input: { batch: string; name: string; grantId: string }) =>
      purgeJobTrash({ data: { batch: input.batch, grantId: input.grantId } }).then((row) => ({ ...row, ...input })),
    onSuccess: (row) => {
      const noted = majorCommitNote(row.grantId, row.proof, `Permanently deleted ${row.name}.`);
      setSure(null);
      setGrant(null);
      if (!noted.ok) {
        onChanged(noted.text, true);
        return;
      }
      done(noted.text);
    },
    onError: fail,
  });
  const rows = list.data ?? [];
  return (
    <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label="Trash" data-testid="job-trash">
      <div className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-md border border-border-strong bg-surface text-sm shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <Trash2 className="size-4 text-muted" />
          <p className="font-semibold">Trash</p>
          <p className="text-xs text-muted">Items are deleted for good after {days} days.</p>
          {canPurge && shopId ? (
            <button
              type="button"
              className="h-8 rounded-sm border border-border bg-raised px-2 text-xs"
              onClick={() => {
                setKeepDays(String(days));
                setKeepOpen(true);
              }}
            >
              Retention
            </button>
          ) : null}
          <button type="button" aria-label="Close" className="ml-auto rounded-xs p-1 hover:bg-raised" onClick={onClose}>
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {list.isLoading ? <p className="p-4 text-muted">Loading…</p> : null}
          {list.error ? <p className="p-4 text-danger">{(list.error as Error).message}</p> : null}
          {!list.isLoading && !rows.length ? <p className="p-4 text-muted">Trash is empty.</p> : null}
          <ul>
            {rows.map((e) => (
              <li key={e.batch} className="flex items-center gap-2 border-b border-border px-4 py-2" data-testid="trash-row">
                {e.kind === "folder" ? <Folder className="size-4 shrink-0 text-muted" /> : <FileIcon className="size-4 shrink-0 text-muted" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{e.name}</p>
                  <p className="truncate text-[11px] text-muted">
                    From {e.from || "job top"} · deleted by {e.by} {when(e.deletedAt)}
                    {e.kind === "folder" && e.files ? ` · ${e.files} file${e.files === 1 ? "" : "s"}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!canEdit || restore.isPending}
                  onClick={() => setRestoreAsk(e)}
                  className="flex h-8 items-center gap-1 rounded-sm border border-border bg-raised px-2 text-xs disabled:opacity-40"
                >
                  <RotateCcw className="size-3.5" /> Restore
                </button>
                {canPurge ? (
                  <button
                    type="button"
                    onClick={() => {
                      setGrant(null);
                      setSure(e);
                    }}
                    className="h-8 rounded-sm border border-danger/30 bg-danger/15 px-2 text-xs text-danger hover:bg-danger/25"
                  >
                    Delete forever
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {sure ? (
        <PaneModal className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label="Confirm permanent delete">
          <div className="grid w-full max-w-sm gap-3 rounded-md border border-border-strong bg-surface p-4 text-sm shadow-2xl">
            <p className="font-semibold">Permanently delete {sure.name}?</p>
            <p className="text-xs text-muted">
              {sure.kind === "folder" && sure.files ? `Its ${sure.files} file${sure.files === 1 ? "" : "s"} go too. ` : ""}This cannot be undone.
            </p>
            <MajorStepUp key={sure.batch} action="files.purge" scope={sure.batch} onGrant={setGrant} idPrefix="job-purge" />
            {purge.isError ? <p className="text-xs text-danger">{(purge.error as Error).message}</p> : null}
            <div className="flex justify-end gap-2">
              <button type="button" autoFocus className="h-9 rounded-sm border border-border bg-raised px-3 text-sm" onClick={() => { setSure(null); setGrant(null); }}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-purge"
                disabled={grant === null || purge.isPending}
                className="h-9 rounded-sm border border-danger/30 bg-danger/15 px-3 text-sm text-danger hover:bg-danger/25 disabled:opacity-40"
                onClick={() => {
                  if (grant === null) return;
                  purge.mutate({ batch: sure.batch, name: sure.name, grantId: grant });
                }}
              >
                {purge.isPending ? "Deleting…" : "Delete forever"}
              </button>
            </div>
          </div>
        </PaneModal>
      ) : null}
      {restoreAsk ? (
        <StepConfirm
          title={`Restore ${restoreAsk.name}?`}
          label="Confirm restore"
          action="files.restore"
          scope={restoreAsk.batch}
          idPrefix="job-restore"
          busy={restore.isPending}
          confirmLabel="Restore"
          pendingLabel="Restoring…"
          onCancel={() => setRestoreAsk(null)}
          onConfirm={(grantId) => {
            const entry = restoreAsk;
            setRestoreAsk(null);
            restore.mutate({ entry, grantId });
          }}
        >
          <p className="text-xs text-muted">The file goes back on the job. Permanent delete is a separate confirm.</p>
        </StepConfirm>
      ) : null}
      {keepOpen ? (
        <StepConfirm
          title="How long should Trash keep files?"
          label="Confirm Trash retention"
          action="files.retention"
          scope={shopId}
          idPrefix="job-retention"
          busy={keep.isPending}
          blocked={Number(keepDays) === days || !Number.isInteger(Number(keepDays)) || Number(keepDays) < 1 || Number(keepDays) > 3650}
          confirmLabel="Save retention"
          pendingLabel="Saving…"
          onCancel={() => setKeepOpen(false)}
          onConfirm={(grantId) => keep.mutate({ days: Number(keepDays), grantId })}
        >
          <label className="grid gap-1 text-xs text-muted">
            Days
            <input
              className="h-9 rounded-sm border border-border bg-raised px-2 text-sm text-fg"
              inputMode="numeric"
              value={keepDays}
              onChange={(event) => setKeepDays(event.target.value.replace(/[^\d]/g, "").slice(0, 4))}
            />
          </label>
          <p className="text-xs text-muted">Expired files are removed when Trash is opened. That removal is recorded. It does not ask again.</p>
        </StepConfirm>
      ) : null}
    </PaneModal>
  );
}
