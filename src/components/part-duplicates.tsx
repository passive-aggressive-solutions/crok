import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoney } from "@/lib/money";
import { listDuplicateParts, mergeDuplicateParts } from "@/lib/part-duplicates";

/** Owner or Admin. A dry run lists normalized duplicates before anything is retired. */
export function PartDuplicates({ canMerge }: { canMerge: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [keeperId, setKeeperId] = useState(0);
  const [groupKey, setGroupKey] = useState("");
  const [confirm, setConfirm] = useState("");
  const [grant, setGrant] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const listQ = useQuery({
    queryKey: ["duplicate-parts"],
    queryFn: () => listDuplicateParts(),
    enabled: open && canMerge,
  });
  const groups = listQ.data?.groups ?? [];
  const merge = useMutation({
    mutationFn: (input: { keeperId: number; duplicateIds: number[]; confirm: string }) =>
      mergeDuplicateParts({ data: { ...input, grantId: grant ?? "" } }),
    onSuccess: (row) => {
      const noted = majorCommitNote(grant, row.proof, `Retired ${row.retired}. The keeper stays in the catalog.`);
      setConfirm("");
      setGrant(null);
      if (!noted.ok) {
        setNote(noted.text);
        return;
      }
      setNote(noted.text);
      void qc.invalidateQueries({ queryKey: ["duplicate-parts"] });
      void qc.invalidateQueries({ queryKey: ["parts"] });
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Nothing was merged."),
  });
  if (!canMerge) return null;
  return (
    <div className="shrink-0" data-testid="duplicate-parts">
      <Button type="button" size="sm" variant="secondary" className="h-8" onClick={() => { setOpen((value) => !value); setNote(null); }}>
        {open ? "Close duplicates" : "Find duplicate parts"}
      </Button>
      {open ? (
        <div className="mt-2 rounded-lg border border-border bg-surface px-3 py-2">
          {listQ.isLoading ? <p className="text-xs text-muted">Counting duplicates…</p> : null}
          {listQ.data ? (
            <p className="text-xs text-muted" data-testid="duplicate-count">
              {listQ.data.count === 0
                ? "No duplicate part numbers."
                : `${listQ.data.count} duplicate group${listQ.data.count === 1 ? "" : "s"}. Nothing is changed until you merge.`}
            </p>
          ) : null}
          {groups.map((group) => {
            const keeper = group.parts.find((part) => part.id === keeperId) ?? group.parts[0];
            if (!keeper) return null;
            const selected = keeperId === keeper.id || keeperId === 0 ? keeper.id : keeperId;
            const activeKeeper = group.parts.find((part) => part.id === selected) ?? keeper;
            return (
              <form
                key={group.key}
                className="mt-2 grid gap-1 border-t border-border pt-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  merge.mutate({
                    keeperId: activeKeeper.id,
                    duplicateIds: group.parts.filter((part) => part.id !== activeKeeper.id).map((part) => part.id),
                    confirm,
                  });
                }}
              >
                <p className="text-xs font-mono">{group.key}</p>
                {group.parts.map((part) => (
                  <label key={part.id} className="flex items-center gap-2 text-xs">
                    <input
                      type="radio"
                      name={`keep-${group.key}`}
                      checked={part.id === activeKeeper.id}
                      onChange={() => { setKeeperId(part.id); setGroupKey(group.key); setConfirm(""); setGrant(null); }}
                    />
                    <span className="font-mono">{part.partNumber}</span>
                    <span>{formatMoney(part.unitCost)}</span>
                    <span className="text-muted">{part.description}</span>
                  </label>
                ))}
                <Input
                  className="h-7 max-w-xs text-xs"
                  aria-label={`Type ${activeKeeper.partNumber} to merge`}
                  placeholder={`Type ${activeKeeper.partNumber}`}
                  value={groupKey === group.key ? confirm : ""}
                  onChange={(event) => { setGroupKey(group.key); setKeeperId(activeKeeper.id); setConfirm(event.target.value); }}
                />
                <MajorStepUp action="parts.merge" scope={String(activeKeeper.id)} onGrant={setGrant} idPrefix={`merge-${group.key}`} />
                <Button type="submit" size="sm" className="h-7 w-fit" variant="primary" disabled={merge.isPending || confirm.trim() !== activeKeeper.partNumber || grant === null}>
                  {merge.isPending ? "Merging…" : "Merge"}
                </Button>
              </form>
            );
          })}
          {note ? <p className="mt-2 text-xs text-muted">{note}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
