import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StepUpButton } from "@/components/step-up-button";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { getFamilySamples, loadFamilySampleShops, removeFamilySampleShops } from "@/lib/family-samples/server";

const SCOPE = "family-samples";

/** Software owner only. Hidden for everyone else (the server returns canManage false). */
export function FamilySamplesButton() {
  const q = useQuery({ queryKey: ["family-samples"], queryFn: () => getFamilySamples() });
  const [open, setOpen] = useState(false);
  if (!q.data?.canManage) return null;
  return (
    <>
      <Button type="button" size="sm" variant="secondary" className="w-fit" data-testid="family-samples-open" onClick={() => setOpen(true)}>
        Family samples
      </Button>
      {open ? <FamilySamplesDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function FamilySamplesDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["family-samples"], queryFn: () => getFamilySamples() });
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState("");
  const done = async (next: unknown, text: string) => {
    qc.setQueryData(["family-samples"], next);
    setNote(text);
    setTyped("");
    await qc.invalidateQueries({ queryKey: ["company-shops"] });
    await qc.invalidateQueries({ queryKey: ["shop-switcher"] });
  };
  const load = useMutation({
    mutationFn: (grantId: string) => loadFamilySampleShops({ data: { grantId } }),
    onSuccess: (next) => done(next, "Samples loaded."),
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not load the samples"),
  });
  const remove = useMutation({
    mutationFn: (grantId: string) => removeFamilySampleShops({ data: { grantId, confirm: typed.trim() } }),
    onSuccess: (next) => done(next, "Samples removed."),
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not remove the samples"),
  });
  const shops = q.data?.shops ?? [];
  const any = shops.some((shop) => shop.loaded || shop.projects > 0);
  const busy = load.isPending || remove.isPending;
  return (
    <Dialog label="Family samples" onClose={onClose}>
      <p className="font-semibold">Family samples</p>
      <p className="max-w-[20rem] text-xs text-muted">Fictional companies in shops 20000-20005. Only your account sees them.</p>
      <ul className="flex w-fit flex-col gap-0.5" data-testid="family-samples-list">
        {shops.map((shop) => (
          <li key={shop.shopId} className="flex w-fit items-center gap-3 text-sm">
            <span className="text-xs text-muted">{shop.shopId}</span>
            <span>{shop.name}</span>
            <span className="text-xs text-muted">{shop.loaded ? shop.projects + " estimates, " + shop.parts + " parts" : "Not loaded"}</span>
          </li>
        ))}
      </ul>
      <StepUpButton label="Load samples" action="company.sample-load" scope={SCOPE} idPrefix="sample-load" busy={busy} onGranted={(grantId) => load.mutate(grantId)} />
      {any ? (
        <div className="flex w-fit flex-col gap-1">
          <Label className="w-fit" htmlFor="sample-remove-yes">
            Type YES to remove
            <Input id="sample-remove-yes" className="w-24" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" />
          </Label>
          <StepUpButton
            label="Remove samples"
            action="company.sample-remove"
            scope={SCOPE}
            idPrefix="sample-remove"
            danger
            ready={typed.trim() === "YES"}
            busy={busy}
            onGranted={(grantId) => remove.mutate(grantId)}
          />
        </div>
      ) : null}
      {note ? <p className="max-w-[20rem] text-xs text-muted" data-testid="family-samples-note">{note}</p> : null}
    </Dialog>
  );
}
