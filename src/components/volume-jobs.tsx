import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { StorageVolume } from "@/lib/storage-volumes";
import { decideVolumeJob, listVolumeJobs, requestVolumeJob, type VolumeJob } from "@/lib/storage-volume-jobs";
import { listVolumeMounts, requestVolumeMount } from "@/lib/storage-volume-mounts";
import { jobLabel } from "@/lib/storage-volume-jobs-core";
import { bytesToGb, formatBytes } from "@/lib/storage-volumes-core";

/**
 * Phase 3: ask the host volume agent to create or resize a volume. Every job waits for the
 * owner's approval here; the agent on pve runs only `zfs create` / `zfs set quota=` under
 * the fixed CROK parent dataset. There is no delete.
 */
export function VolumeJobs({ volumes, isOwner, parentLabels, hosted = false }: { volumes: StorageVolume[]; isOwner: boolean; parentLabels: string[]; hosted?: boolean }) {
  const qc = useQueryClient();
  const jobs = useQuery({ queryKey: ["volume-jobs"], queryFn: () => listVolumeJobs(), refetchInterval: 30_000 });
  const mounts = useQuery({ queryKey: ["volume-mounts"], queryFn: () => listVolumeMounts(), refetchInterval: 30_000 });
  const [error, setError] = useState("");
  const [sizes, setSizes] = useState<Record<number, string>>({});
  const done = (next: VolumeJob[]) => {
    setError("");
    qc.setQueryData(["volume-jobs"], next);
    void qc.invalidateQueries({ queryKey: ["storage-volumes"] });
  };
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : "Could not save");
  const ask = useMutation({
    mutationFn: (v: { volumeId: number; kind: "create" | "resize"; quotaGb: number }) => requestVolumeJob({ data: v }),
    onSuccess: done,
    onError: fail,
  });
  const decide = useMutation({
    mutationFn: (v: { jobId: number; approve: boolean }) => decideVolumeJob({ data: v }),
    onSuccess: done,
    onError: fail,
  });
  const askMount = useMutation({
    mutationFn: (dataset: string) => requestVolumeMount({ data: { dataset } }),
    onSuccess: (next) => {
      setError("");
      qc.setQueryData(["volume-mounts"], next);
    },
    onError: fail,
  });
  const list = jobs.data ?? [];
  const openFor = new Set(list.filter((j) => ["requested", "approved", "running"].includes(j.status)).map((j) => j.volumeId));
  const actionable = volumes.filter((v) => v.underParent);
  return (
    <div className="mt-4 grid gap-2" data-testid="volume-jobs">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">Create or resize on the host</h3>
      <p className="text-xs text-muted">
        {hosted
          ? "Volumes are created inside your company storage quota."
          : `The volume agent on pve creates or resizes datasets only under ${parentLabels.join(", ")}.`}
        Every job waits for the owner's approval. Volumes are never deleted from here.
      </p>
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
      {actionable.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {actionable.map((v) => {
            const canCreate = v.status === "planned" || v.status === "error";
            const canResize = v.status === "ready" || v.status === "adopted";
            const gb = sizes[v.id] ?? String(Math.round(bytesToGb(v.quotaBytes)));
            const busy = openFor.has(v.id);
            return (
              <li key={v.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate" title={hosted ? v.name : v.dataset}>{v.name}{hosted ? "" : ` · ${v.dataset}`} · {v.status}</span>
                {busy ? <span className="text-xs text-muted">Job waiting</span> : null}
                {!busy && (canCreate || canResize) ? (
                  <>
                    <Input aria-label={`Quota GB for ${v.name}`} className="w-24" type="number" min={1} value={gb} onChange={(e) => setSizes({ ...sizes, [v.id]: e.target.value })} />
                    <span className="text-xs text-muted">GB</span>
                    <Button type="button" variant="secondary" disabled={ask.isPending} onClick={() => ask.mutate({ volumeId: v.id, kind: canCreate ? "create" : "resize", quotaGb: Number(gb) })}>
                      {canCreate ? "Ask to create" : "Ask to resize"}
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted">No volumes under a CROK parent dataset yet. Add one with the suggested dataset path.</p>
      )}
      {list.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface" data-testid="volume-job-list">
          {list.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate" title={j.message}>
                {j.kind === "snapshot"
                  ? `Snapshot ${j.dataset}@${j.snapshot}`
                  : j.kind === "restore"
                    ? `Restore ${j.dataset}@${j.snapshot} as new copy ${j.target}`
                    : j.kind === "replicate"
                      ? `Replicate ${j.dataset}@${j.snapshot} to ${j.targetNode} ${j.target}`
                      : j.kind === "move"
                        ? `Move ${j.dataset} to ${j.targetNode} ${j.target}`
                        : `${jobLabel(j.kind)} ${j.dataset} to ${formatBytes(j.quotaBytes)}`} · {j.status}{j.message ? ` · ${j.message}` : ""}
              </span>
              {j.status === "requested" && isOwner ? (
                <>
                  <Button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ jobId: j.id, approve: true })}>Approve</Button>
                  <Button type="button" variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ jobId: j.id, approve: false })}>Reject</Button>
                </>
              ) : j.status === "requested" ? (
                <span className="text-xs text-muted">Waiting for the owner</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {(mounts.data ?? []).length ? (
        <div className="grid gap-2" data-testid="volume-mount-doctor">
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">Not mounted on the host</h3>
          <p className="text-xs text-muted">
            These knox/crok file datasets have canmount on, but the host has no mount. The volume agent can mount one. A create that is not a host mount is failed here, not marked ready.
          </p>
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
            {(mounts.data ?? []).map((m) => (
              <li key={m.dataset} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate" title={m.dataset}>{m.name} · {m.dataset}</span>
                {m.pending ? <span className="text-xs text-muted">Mount requested</span> : isOwner ? (
                  <Button type="button" variant="secondary" disabled={askMount.isPending} onClick={() => askMount.mutate(m.dataset)}>Mount on the host</Button>
                ) : (
                  <span className="text-xs text-muted">Waiting for the owner</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
