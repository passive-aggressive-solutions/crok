import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { dialogHost } from "@/lib/ui/pane-frame";
import { createPortal } from "react-dom";
import { FitField } from "@/components/fit-field";
import { MajorStepUp } from "@/components/major-step-up";
import { Button } from "@/components/ui/button";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { duplicateCatalogScope } from "@/lib/shop-catalog-core";
import { duplicateShopCatalogNoCost } from "@/lib/shop-catalogs";

/**
 * New price catalog from the one on screen. Every part is stored at zero.
 * The dialog sits on the viewport. Escape closes it. The name field grows with the text.
 */
export function CatalogDuplicate({
  source,
  canManage,
  onCreated,
}: {
  source: string;
  canManage: boolean;
  onCreated: (name: string) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [grant, setGrant] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const trimmed = name.trim();
  const scope = duplicateCatalogScope(source, trimmed);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const create = useMutation({
    mutationFn: () => duplicateShopCatalogNoCost({ data: { source, name: trimmed, grantId: grant ?? "" } }),
    onSuccess: (row) => {
      const noted = majorCommitNote(grant, row.proof, `Created ${row.name}. ${row.parts} parts, each at zero.`);
      setBad(!noted.ok);
      setNote(noted.text);
      if (!noted.ok) return;
      setOpen(false);
      setName("");
      setGrant(null);
      void qc.invalidateQueries({ queryKey: ["shop-catalogs"] });
      void qc.invalidateQueries({ queryKey: ["parts"] });
      onCreated(row.name);
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "That catalog was not created.");
    },
  });

  if (!canManage || !source) return null;

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="h-8"
        data-testid="new-list-from-catalog"
        onClick={() => {
          setName("");
          setGrant(null);
          setNote(null);
          setBad(false);
          setOpen(true);
        }}
      >
        New list from catalog (no costs)
      </Button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" role="presentation" onClick={() => setOpen(false)}>
              <div
                role="dialog"
                aria-modal="true"
                aria-label="New list from catalog"
                data-testid="catalog-duplicate"
                className="grid w-full max-w-md gap-3 rounded-md border border-border-strong bg-surface p-4 text-sm shadow-2xl"
                onClick={(event) => event.stopPropagation()}
              >
                <p className="font-semibold">New list from catalog (no costs)</p>
                <p className="text-xs text-muted">
                  Uses the parts in {source} for a new price catalog. Every price in the new list is $0.00. Shared part prices stay as they are.
                </p>
                <FitField
                  value={name}
                  onChange={setName}
                  ariaLabel="New catalog name"
                  placeholder="New catalog name"
                  testId="catalog-duplicate-name"
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                  }}
                />
                {trimmed ? (
                  <MajorStepUp
                    key={`catalog-duplicate:${scope}`}
                    action="catalog.duplicate-nocost"
                    scope={scope}
                    onGrant={setGrant}
                    idPrefix="catalog-duplicate"
                  />
                ) : null}
                {note ? (
                  <p className={bad ? "text-xs text-danger" : "text-xs text-muted"} role="status">
                    {note}
                  </p>
                ) : null}
                <div className="flex justify-end gap-2">
                  <button type="button" className="h-9 rounded-sm border border-border bg-raised px-3 text-sm" onClick={() => setOpen(false)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="h-9 rounded-sm border border-border bg-raised px-3 text-sm disabled:opacity-40"
                    disabled={!trimmed || grant === null || create.isPending}
                    onClick={() => {
                      if (!trimmed || grant === null || create.isPending) return;
                      create.mutate();
                    }}
                  >
                    {create.isPending ? "Creating…" : "Create list"}
                  </button>
                </div>
              </div>
            </div>,
            dialogHost() ?? document.body,
          )
        : null}
    </>
  );
}
