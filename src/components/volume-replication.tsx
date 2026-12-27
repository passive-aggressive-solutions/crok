import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatDeviceDateTime } from "@/lib/clock-time";
import type { VolumeJob } from "@/lib/storage-volume-jobs";
import {
  listVolumeReplication,
  requestReplicationJob,
  saveReplicationPolicy,
  type VolumeReplication,
} from "@/lib/storage-volume-replication";
import type { StorageVolume } from "@/lib/storage-volumes";

const when = (iso: string | null) => {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : formatDeviceDateTime(d);
};

const PARTS = [
  { id: "copy", label: "Nightly copy" },
  { id: "move", label: "Move" },
] as const;
type Part = (typeof PARTS)[number]["id"];

/**
 * Nightly off-site copy to Atlanta, replicate now, and move to another CROK parent.
 * Replicate never changes the live volume. Move updates the volume row; the old dataset stays on disk.
 * Replicate now and move both wait for the owner's approval.
 * One compact table per sub-tab so the tab does not grow a second scroll bar.
 */
export function VolumeReplicationPanel({ volumes, hosted = false }: { volumes: StorageVolume[]; hosted?: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["volume-replication"], queryFn: () => listVolumeReplication(), refetchInterval: 60_000 });
  const [part, setPart] = useState<Part>("copy");
  const [error, setError] = useState("");
  const [moves, setMoves] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState<ReadonlySet<number>>(() => new Set());
  const [asking, setAsking] = useState<ReadonlySet<string>>(() => new Set());
  const add = <T,>(s: ReadonlySet<T>, k: T) => new Set(s).add(k);
  const drop = <T,>(s: ReadonlySet<T>, k: T) => {
    const n = new Set(s);
    n.delete(k);
    return n;
  };
  const askKey = (kind: "replicate" | "move", volumeId: number) => `${kind}:${volumeId}`;
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : "Could not save");
  const save = useMutation({
    mutationFn: (v: { volumeId: number; enabled: boolean }) => saveReplicationPolicy({ data: v }),
    onMutate: (v) => setSaving((s) => add(s, v.volumeId)),
    onSettled: (_d, _e, v) => setSaving((s) => drop(s, v.volumeId)),
    onSuccess: (next: VolumeReplication[]) => {
      setError("");
      qc.setQueryData(["volume-replication"], next);
    },
    onError: fail,
  });
  const ask = useMutation({
    mutationFn: (v: { volumeId: number; kind: "replicate" | "move"; targetNode?: string; targetPool?: string }) =>
      requestReplicationJob({ data: { volumeId: v.volumeId, kind: v.kind, targetNode: v.targetNode ?? "", targetPool: v.targetPool ?? "" } }),
    onMutate: (v) => setAsking((s) => add(s, askKey(v.kind, v.volumeId))),
    onSettled: (_d, _e, v) => setAsking((s) => drop(s, askKey(v.kind, v.volumeId))),
    onSuccess: (next: VolumeJob[]) => {
      setError("");
      qc.setQueryData(["volume-jobs"], next);
    },
    onError: fail,
  });
  const list = q.data ?? [];
  const movable = volumes.filter((v) => (v.status === "ready" || v.status === "adopted") && v.underParent);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden" data-testid="volume-replication">
      <div role="tablist" aria-label="Off-site copy and move" className="flex gap-1 border-b border-border" data-testid="replicate-parts">
        {PARTS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={part === t.id}
            data-testid={`replicate-part-${t.id}`}
            onClick={() => setPart(t.id)}
            className={cn(
              "h-7 rounded-t-sm border border-b-0 px-2.5 text-xs font-medium",
              part === t.id ? "-mb-px border-border bg-surface text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted">
        {part === "copy"
          ? "A nightly snapshot of a Nashville volume lands in Atlanta at tank/crok-replicas/<name>. The live volume stays put. Replicate now waits for the owner."
          : "Move sends a snapshot to another CROK parent on this host or in Atlanta, then points the volume there. The old dataset stays on disk for Admin to remove. Move waits for the owner."}
      </p>
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
      {part === "copy" ? (
        list.length ? (
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <table className="w-full table-fixed border-collapse text-xs" data-testid="volume-replication-table">
            <thead>
              <tr className="border-b border-border text-left text-[10px] uppercase tracking-wide text-muted">
                <th className="w-[28%] px-2 py-1 font-medium">Volume</th>
                <th className="w-[14%] px-2 py-1 font-medium">Nightly</th>
                <th className="px-2 py-1 font-medium">Last ok</th>
                <th className="w-[9.5rem] px-2 py-1 font-medium" />
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.volumeId} className="border-b border-border last:border-0" data-testid="volume-replication-row">
                  <td className="truncate px-2 py-1 font-medium" title={hosted ? v.name : `${v.name} · ${v.dataset}`}>
                    {v.name}
                    <span className="mt-0.5 block truncate text-[10px] font-normal text-muted">{v.replicaDataset}</span>
                  </td>
                  <td className="px-2 py-1">
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        aria-label={`Nightly copy to Atlanta for ${v.name}`}
                        checked={v.enabled}
                        disabled={saving.has(v.volumeId)}
                        onChange={(e) => save.mutate({ volumeId: v.volumeId, enabled: e.target.checked })}
                      />
                      Atlanta
                    </label>
                  </td>
                  <td className="truncate px-2 py-1 text-muted" title={v.lastError || v.lastSnapshot}>
                    {when(v.lastOkAt)}
                    {v.lastSnapshot ? ` · ${v.lastSnapshot}` : ""}
                    {v.lastError ? ` · ${v.lastError}` : ""}
                  </td>
                  <td className="px-2 py-1 text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={asking.has(askKey("replicate", v.volumeId))}
                      onClick={() => ask.mutate({ volumeId: v.volumeId, kind: "replicate" })}
                    >
                      {asking.has(askKey("replicate", v.volumeId)) ? "Asking…" : "Ask to replicate"}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ) : (
          <p className="text-xs text-muted">No ready Nashville volumes under a CROK parent dataset yet. Off-site copies start from node2.</p>
        )
      ) : movable.length ? (
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <table className="w-full table-fixed border-collapse text-xs" data-testid="volume-move-list">
          <thead>
            <tr className="border-b border-border text-left text-[10px] uppercase tracking-wide text-muted">
              <th className="w-[34%] px-2 py-1 font-medium">Volume</th>
              <th className="px-2 py-1 font-medium">Destination</th>
              <th className="w-[8.5rem] px-2 py-1 font-medium" />
            </tr>
          </thead>
          <tbody>
            {movable.map((v) => {
              const dests = v.moveTo;
              const key = moves[v.id] ?? (dests[0] ? `${dests[0].node}|${dests[0].pool}` : "");
              const [tn, tp] = key.split("|");
              return (
                <tr key={v.id} className="border-b border-border last:border-0">
                  <td className="truncate px-2 py-1" title={hosted ? v.name : `${v.node}:${v.dataset}`}>
                    {v.name}
                    {hosted ? null : <span className="mt-0.5 block truncate text-[10px] text-muted">{v.node}:{v.dataset}</span>}
                  </td>
                  <td className="px-2 py-1">
                    <Select
                      aria-label={`Move destination for ${v.name}`}
                      className="h-7 w-full max-w-xs py-0 text-xs"
                      value={key}
                      onChange={(e) => setMoves({ ...moves, [v.id]: e.target.value })}
                    >
                      {dests.map((d) => (
                        <option key={`${d.node}|${d.pool}`} value={`${d.node}|${d.pool}`}>
                          {hosted ? d.label : `${d.label} (${d.parent}/…)`}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-2 py-1 text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={asking.has(askKey("move", v.id)) || !tn || !tp}
                      onClick={() => ask.mutate({ volumeId: v.id, kind: "move", targetNode: tn, targetPool: tp })}
                    >
                      {asking.has(askKey("move", v.id)) ? "Asking…" : "Ask to move"}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      ) : (
        <p className="text-xs text-muted">No ready volume under a CROK parent dataset to move.</p>
      )}
    </div>
  );
}
