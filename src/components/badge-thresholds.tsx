import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { MeritBadge } from "@/components/merit-badge";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useDirtyForm } from "@/components/save/use-dirty-form";
import { listBadgeThresholds, saveBadgeThresholds, type ThresholdRow } from "@/lib/merit";
import { thresholdError, type Thresholds } from "@/lib/merit-core";

function draftOf(rows: ThresholdRow[]): Record<string, Thresholds> {
  return Object.fromEntries(rows.map((row) => [row.moduleId, { bronze: row.bronze, silver: row.silver, gold: row.gold }]));
}

/** Company Modules → Badges. IT Admin saves the points for each metal. */
export function BadgeThresholds() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["badge-thresholds"], queryFn: () => listBadgeThresholds() });
  const [draft, setDraft] = useState<Record<string, Thresholds>>({});
  const [base, setBase] = useState<Record<string, Thresholds>>({});
  useEffect(() => {
    if (!q.data) return;
    const next = draftOf(q.data.rows);
    setDraft(next);
    setBase(next);
  }, [q.data]);
  const { dirty } = useDirtyForm({ value: draft, baseline: base });
  const problem = q.data?.rows.map((row) => thresholdError(draft[row.moduleId] ?? row)).find(Boolean) ?? null;
  const save = useMutation({
    mutationFn: () =>
      saveBadgeThresholds({
        data: {
          rows: (q.data?.rows ?? []).map((row) => ({ moduleId: row.moduleId, ...draft[row.moduleId]! })),
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["badge-thresholds"] });
      await qc.invalidateQueries({ queryKey: ["my-badges"] });
      await qc.invalidateQueries({ queryKey: ["shop-merit"] });
    },
  });
  const canEdit = Boolean(q.data?.canEdit);

  function setMetal(id: string, metal: keyof Thresholds, raw: string) {
    const n = Number(raw);
    setDraft((cur) => ({ ...cur, [id]: { ...(cur[id] ?? { bronze: 1, silver: 5, gold: 15 }), [metal]: n } }));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="badge-thresholds">
      <StickySaveBar
        dirty={dirty}
        pending={save.isPending}
        valid={!problem && canEdit}
        error={save.error instanceof Error ? save.error.message : problem}
        onSave={() => save.mutate()}
        onDiscard={() => setDraft(base)}
      />
      <p className="shrink-0 text-xs text-muted">
        One badge per module. Bronze, silver, and gold use medal colors. IT Admin sets how many points each metal takes.
        A point is a finished contribution, such as an accepted printed proposal or a wiki edit that stays.
      </p>
      {!canEdit && q.data ? <p className="mt-1 shrink-0 text-xs text-muted">Only IT Admin can change these.</p> : null}
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
        <div className="grid grid-cols-[2rem_minmax(0,1fr)_4.5rem_4.5rem_4.5rem] items-center gap-x-2 gap-y-1 text-xs">
          <span />
          <span className="text-muted">Module</span>
          <span className="text-muted">Bronze</span>
          <span className="text-muted">Silver</span>
          <span className="text-muted">Gold</span>
          {(q.data?.rows ?? []).map((row) => {
            const value = draft[row.moduleId] ?? row;
            return (
              <div key={row.moduleId} className="contents">
                <MeritBadge moduleId={row.moduleId} tier="gold" label={row.label} size={28} />
                <span className="truncate">{row.label}</span>
                {(["bronze", "silver", "gold"] as const).map((metal) => (
                  <input
                    key={metal}
                    type="number"
                    min={1}
                    aria-label={`${row.label} ${metal}`}
                    className="h-8 rounded-sm border border-border bg-surface px-1"
                    disabled={!canEdit}
                    value={Number.isFinite(value[metal]) ? value[metal] : ""}
                    onChange={(event) => setMetal(row.moduleId, metal, event.target.value)}
                  />
                ))}
              </div>
            );
          })}
        </div>
        {q.isPending ? <p className="mt-2 text-xs text-muted">Loading badges…</p> : null}
      </div>
    </div>
  );
}
