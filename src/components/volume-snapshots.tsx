import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { myAccess } from "@/lib/access";
import { formatDeviceDateTime } from "@/lib/clock-time";
import type { VolumeJob } from "@/lib/storage-volume-jobs";
import {
  AUTO_KINDS,
  POLICY_MAX,
  POLICY_MIN,
  canEditSnapshotRetention,
  validatePolicy,
  type SnapshotPolicy,
} from "@/lib/storage-volume-jobs-core";
import { listVolumeSnapshots, requestSnapshotJob, saveSnapshotPolicy, type VolumeSnapshots } from "@/lib/storage-volume-snapshots";
import { formatBytes } from "@/lib/storage-volumes-core";

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : formatDeviceDateTime(d);
};

/**
 * Snapshot policy per volume, "snapshot now", and restore from a snapshot.
 * Restore makes a NEW copy next to the volume; the live volume is never rolled back.
 * Snapshot and restore wait for the owner's approval in the job list.
 * Keep counts are saved by Owner, Admin, and IT Admin. The agent prunes with those counts.
 */
export function VolumeSnapshotsPanel() {
  const qc = useQueryClient();
  const access = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const canEdit = canEditSnapshotRetention({ isOwner: Boolean(access.data?.isOwner), role: access.data?.role });
  const q = useQuery({ queryKey: ["volume-snapshots"], queryFn: () => listVolumeSnapshots(), refetchInterval: 60_000 });
  const [error, setError] = useState("");
  const [edits, setEdits] = useState<Record<number, SnapshotPolicy>>({});
  const [picked, setPicked] = useState<Record<number, string>>({});
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : "Could not save");
  const save = useMutation({
    mutationFn: async (rows: ({ volumeId: number } & SnapshotPolicy)[]) => {
      let next: VolumeSnapshots[] = [];
      for (const row of rows) next = await saveSnapshotPolicy({ data: row });
      return next;
    },
    onSuccess: (next: VolumeSnapshots[]) => {
      setError("");
      qc.setQueryData(["volume-snapshots"], next);
      setEdits({});
    },
    onError: fail,
  });
  const ask = useMutation({
    mutationFn: (v: { volumeId: number; kind: "snapshot" | "restore"; snapshot?: string }) =>
      requestSnapshotJob({ data: { ...v, snapshot: v.snapshot ?? "" } }),
    onSuccess: (next: VolumeJob[]) => {
      setError("");
      qc.setQueryData(["volume-jobs"], next);
    },
    onError: fail,
  });
  const list = q.data ?? [];
  const dirtyRows = list.filter((v) => edits[v.volumeId]).map((v) => ({ volumeId: v.volumeId, ...edits[v.volumeId]! }));
  let formError = "";
  if (dirtyRows.length) {
    try {
      for (const row of dirtyRows) validatePolicy(row);
    } catch (e) {
      formError = e instanceof Error ? e.message : "Check the keep counts";
    }
  }
  return (
    <div className="grid gap-2" data-testid="volume-snapshots">
      <p className="text-xs text-muted">
        Scheduled snapshots keep this many hourly, daily, and monthly pictures. An unset volume takes no automatic snapshots. The counts start at 24 hourly, 14 daily, and 6 monthly, and apply once scheduled snapshots are turned on and saved.
        The host deletes only old automatic snapshots past those counts. Manual snapshots and ones with a restored copy stay.
        Restore makes a new copy beside the original. Snapshot now and restore wait for the owner.
      </p>
      {canEdit ? (
        <StickySaveBar
          edge="inline"
          dirty={dirtyRows.length > 0}
          pending={save.isPending}
          valid={!formError}
          error={error || formError || null}
          saveLabel="Save keep counts"
          onSave={() => save.mutate(dirtyRows)}
          onDiscard={() => {
            setEdits({});
            setError("");
          }}
        />
      ) : (
        <p className="text-xs text-muted">Only an Owner, Admin, or IT Admin can change how many snapshots to keep.</p>
      )}
      {!canEdit && error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
      {list.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-md border border-border bg-surface">
          {list.map((v) => {
            const p = edits[v.volumeId] ?? v.policy;
            const set = (patch: Partial<SnapshotPolicy>) => setEdits({ ...edits, [v.volumeId]: { ...p, ...patch } });
            const snap = picked[v.volumeId] ?? v.snapshots[0]?.name ?? "";
            return (
              <li key={v.volumeId} className="grid gap-1.5 px-3 py-2 text-sm" data-testid="volume-snapshot-row">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium" title={v.dataset}>{v.name}</span>
                  <span className="truncate text-[11px] text-muted" title={v.dataset}>{v.dataset}</span>
                  <Button type="button" size="sm" variant="secondary" disabled={ask.isPending} onClick={() => ask.mutate({ volumeId: v.volumeId, kind: "snapshot" })}>
                    Ask for snapshot now
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={p.enabled}
                      disabled={!canEdit}
                      onChange={(e) => set({ enabled: e.target.checked })}
                    />
                    Scheduled snapshots
                  </label>
                  {AUTO_KINDS.map((k) => (
                    <label key={k} className="flex items-center gap-1">
                      Keep {k}
                      <Input
                        aria-label={`Keep ${k} for ${v.name}`}
                        className="h-7 w-16 py-0 text-xs"
                        type="number"
                        min={POLICY_MIN}
                        max={POLICY_MAX[k]}
                        step={1}
                        disabled={!canEdit}
                        value={p[k]}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          if (e.target.value !== "" && !Number.isInteger(n)) return;
                          set({ [k]: e.target.value === "" ? 0 : n });
                          setError("");
                        }}
                      />
                    </label>
                  ))}
                  {v.saved ? null : <span className="text-muted">Suggested until you turn snapshots on and save.</span>}
                </div>
                {v.snapshots.length ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <select aria-label={`Snapshot for ${v.name}`} className="h-7 rounded-md border border-border bg-surface px-2 text-xs" value={snap} onChange={(e) => setPicked({ ...picked, [v.volumeId]: e.target.value })}>
                      {v.snapshots.map((s) => (
                        <option key={s.name} value={s.name}>{when(s.createdAt)} · {s.name} · {formatBytes(s.usedBytes)}</option>
                      ))}
                    </select>
                    <Button type="button" size="sm" variant="secondary" disabled={ask.isPending || !snap} onClick={() => ask.mutate({ volumeId: v.volumeId, kind: "restore", snapshot: snap })}>
                      Ask to restore as a new copy
                    </Button>
                    <span className="text-muted">{v.snapshots.length} snapshot{v.snapshots.length === 1 ? "" : "s"}{v.reportedAt ? `, reported ${when(v.reportedAt)}` : ""}</span>
                  </div>
                ) : (
                  <p className="text-xs text-muted">No snapshots reported yet.</p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted">No ready volumes under a CROK parent dataset yet.</p>
      )}
    </div>
  );
}
