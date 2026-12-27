import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { PaneModal } from "@/components/ui/pane-frame";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createPartType, deletePartType, renamePartType } from "@/lib/parts";

export type PartTypeChoice = { id: number; name: string; sortOrder: number; partCount: number };

export function PartTypeManager({
  types,
  canDelete,
  onClose,
}: {
  types: PartTypeChoice[];
  canDelete: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [names, setNames] = useState<Record<number, string>>({});
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function refresh() {
    void qc.invalidateQueries({ queryKey: ["part-types"] });
    void qc.invalidateQueries({ queryKey: ["parts"] });
  }

  const create = useMutation({
    mutationFn: () => createPartType({ data: { name: draft } }),
    onSuccess: () => {
      setDraft("");
      setError(null);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not add type"),
  });
  const rename = useMutation({
    mutationFn: (id: number) => renamePartType({ data: { id, name: names[id] ?? "" } }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not rename type"),
  });
  const remove = useMutation({
    mutationFn: (id: number) => deletePartType({ data: { id } }),
    onSuccess: () => {
      setConfirmId(null);
      setError(null);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not remove type"),
  });

  return (
    <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="part-type-title"
        data-testid="part-type-manager"
        className="flex max-h-[min(32rem,calc(100vh-2rem))] w-full max-w-lg flex-col rounded-lg border border-border bg-surface shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2">
          <h2 id="part-type-title" className="text-sm font-semibold">
            Part types
          </h2>
          <Button type="button" size="sm" variant="ghost" className="h-7" onClick={onClose}>
            Close
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
          <p className="text-xs text-muted">
            Types are for the whole company, on every price catalog. Removing a type leaves the parts and clears the type.
          </p>
          <ul className="mt-2 divide-y divide-border">
            {types.map((type) => {
              const value = names[type.id] ?? type.name;
              const dirty = value.trim() !== type.name;
              return (
                <li key={type.id} className="py-2">
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={`Rename ${type.name}`}
                      className="h-8 text-sm"
                      value={value}
                      onChange={(event) => setNames({ ...names, [type.id]: event.target.value })}
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="h-8"
                      variant={dirty ? "primary" : "secondary"}
                      disabled={!dirty || rename.isPending}
                      onClick={() => rename.mutate(type.id)}
                    >
                      Save
                    </Button>
                    {canDelete ? (
                      <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setConfirmId(type.id)}>
                        Remove
                      </Button>
                    ) : null}
                  </div>
                  <p className="mt-1 text-[11px] text-muted">
                    {type.partCount} part{type.partCount === 1 ? "" : "s"}
                  </p>
                  {confirmId === type.id ? (
                    <div className="mt-2 rounded-sm border border-border bg-bg px-2 py-2 text-xs">
                      <p>
                        Remove {type.name}? {type.partCount} part{type.partCount === 1 ? "" : "s"} will become untyped. The parts stay in the catalog.
                      </p>
                      <div className="mt-2 flex gap-2">
                        <Button type="button" size="sm" variant="danger" className="h-7" disabled={remove.isPending} onClick={() => remove.mutate(type.id)}>
                          {remove.isPending ? "Removing…" : "Remove type"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setConfirmId(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
        <form
          className="flex items-end gap-2 border-t border-border px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.trim()) return;
            create.mutate();
          }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor="new-part-type" className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-muted">
              New type
            </label>
            <Input id="new-part-type" className="h-8 text-sm" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="PLC" />
          </div>
          <Button type="submit" size="sm" className="h-8" disabled={!draft.trim() || create.isPending}>
            {create.isPending ? "Adding…" : "Add type"}
          </Button>
        </form>
        {error ? <p className="px-3 pb-2 text-xs text-danger">{error}</p> : null}
      </div>
    </PaneModal>
  );
}
