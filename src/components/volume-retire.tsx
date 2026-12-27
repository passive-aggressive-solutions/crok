import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { StepConfirm } from "@/components/step-confirm";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { cn } from "@/lib/cn";
import type { StorageVolume } from "@/lib/storage-volumes";
import { datasetStaysWarning } from "@/lib/storage-volume-retire-core";
import { listRetiredVolumes, restoreVolume, retireVolume } from "@/lib/storage-volume-retire";

/**
 * Owner retires a volume record. The dataset on the host is left alone.
 * Retired rows stay in a collapsed list with Restore.
 */
export function VolumeRecords({ volumes, isOwner }: { volumes: StorageVolume[]; isOwner: boolean }) {
  const qc = useQueryClient();
  const retired = useQuery({ queryKey: ["retired-volumes"], queryFn: () => listRetiredVolumes() });
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["storage-volumes"] });
    void qc.invalidateQueries({ queryKey: ["retired-volumes"] });
    void qc.invalidateQueries({ queryKey: ["volume-mounts"] });
  };
  const [restoreId, setRestoreId] = useState<number | null>(null);
  const retire = useMutation({
    mutationFn: (v: { volumeId: number; reason: string; grantId: string }) => retireVolume({ data: v }),
    onSuccess: (row, input) => {
      const noted = majorCommitNote(input.grantId, row.proof, "That volume record is retired. The dataset stays.");
      setError(noted.ok ? "" : noted.text);
      setConfirmId(null);
      setReason("");
      setOpen(true);
      refresh();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not retire"),
  });
  const restore = useMutation({
    mutationFn: (input: { volumeId: number; grantId: string }) => restoreVolume({ data: input }),
    onSuccess: (row, input) => {
      const noted = majorCommitNote(input.grantId, row.proof, "That volume record is back.");
      setError(noted.ok ? "" : noted.text);
      setRestoreId(null);
      refresh();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not restore"),
  });
  const confirming = volumes.find((v) => v.id === confirmId) ?? null;
  const retiredRows = retired.data ?? [];

  return (
    <div className="grid gap-2" data-testid="volume-records">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">Volume records</h3>
      <p className="text-xs text-muted">
        Retire hides a record from Assign volume and from the not-mounted list. It does not destroy the dataset or any files.
        Only the owner can retire or restore, and only when nothing is mapped to the volume and no files point at it.
      </p>
      {error ? (
        <p className="text-sm text-danger" role="alert" data-testid="retire-refusal">
          {error}
        </p>
      ) : null}
      {volumes.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface" data-testid="volume-record-list">
          {volumes.map((v) => (
            <li key={v.id} className="grid gap-2 px-4 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate" title={v.dataset}>
                  {v.name} · {v.dataset} · {v.status}
                  {v.moduleId ? ` · mapped` : ""}
                </span>
                {isOwner && confirmId !== v.id ? (
                  <Button type="button" variant="secondary" size="sm" data-testid={`retire-${v.id}`} onClick={() => { setConfirmId(v.id); setReason(""); setError(""); }}>
                    Retire
                  </Button>
                ) : null}
              </div>
              {confirming?.id === v.id ? (
                <StepConfirm
                  title={`Retire ${v.name}?`}
                  label="Confirm retire volume"
                  action="volume.retire"
                  scope={String(v.id)}
                  idPrefix={`volume-retire-${v.id}`}
                  busy={retire.isPending}
                  blocked={reason.trim().length === 0}
                  danger
                  confirmLabel="Retire record"
                  onCancel={() => setConfirmId(null)}
                  onConfirm={(grantId) => retire.mutate({ volumeId: v.id, reason: reason.trim(), grantId })}
                >
                  <p className="text-xs text-warn" data-testid="retire-dataset-warning">{datasetStaysWarning(v.dataset)}</p>
                  <div>
                    <Label htmlFor={`retire-reason-${v.id}`}>Reason</Label>
                    <Input
                      id={`retire-reason-${v.id}`}
                      data-testid="retire-reason"
                      value={reason}
                      maxLength={200}
                      placeholder="Dataset was removed on the host"
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </div>
                </StepConfirm>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">No live volume records.</p>
      )}
      <div className="overflow-hidden rounded-md border border-border bg-surface" data-testid="volume-retired">
        <button
          type="button"
          aria-expanded={open}
          data-testid="volume-retired-toggle"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 bg-raised px-2 py-1 text-left hover:bg-border/50"
        >
          <ChevronDown className={cn("size-3 shrink-0 text-muted transition-transform", open ? "" : "-rotate-90")} aria-hidden />
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">Retired</span>
          <span className="ml-auto text-[10px] tabular-nums text-muted">{retiredRows.length}</span>
        </button>
        {open ? (
          retiredRows.length ? (
            <ul className="divide-y divide-border" data-testid="volume-retired-list">
              {retiredRows.map((v) => (
                <li key={v.id} className="grid gap-1 px-4 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate" title={v.dataset}>{v.name} · {v.dataset}</span>
                    {isOwner ? (
                      <Button type="button" variant="secondary" size="sm" data-testid={`restore-${v.id}`} disabled={restore.isPending} onClick={() => setRestoreId(v.id)}>
                        Restore
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-xs text-warn">{v.warning}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-2 text-xs text-muted">No retired volumes.</p>
          )
        ) : null}
      </div>
      {restoreId != null ? (
        <StepConfirm
          title="Restore this volume record?"
          label="Confirm restore volume"
          action="volume.restore"
          scope={String(restoreId)}
          idPrefix={`volume-restore-${restoreId}`}
          busy={restore.isPending}
          confirmLabel="Restore record"
          onCancel={() => setRestoreId(null)}
          onConfirm={(grantId) => restore.mutate({ volumeId: restoreId, grantId })}
        >
          <p className="text-xs text-muted">The record goes back to the status it had when it was retired. The dataset is unchanged.</p>
        </StepConfirm>
      ) : null}
    </div>
  );
}
