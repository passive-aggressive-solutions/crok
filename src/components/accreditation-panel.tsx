import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { SubmittedRevisionError } from "@/components/submitted-revision-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import {
  deleteAccreditation,
  getEstimateAccreditation,
  listAccreditation,
  moveAccreditation,
  renameAccreditation,
  setAccreditationDefaults,
  setEstimateAccreditation,
  uploadAccreditation,
} from "@/lib/accreditation";
import { ACCRED_MAX_LABEL, accredClientError, type AccredLogo, type AccredPlacement } from "@/lib/accreditation-core";

function errText(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong";
}

function PlacementPick({
  value,
  onChange,
  disabled,
}: {
  value: AccredPlacement;
  onChange: (p: AccredPlacement) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex gap-1.5">
      {(["header", "footer"] as const).map((p) => (
        <button
          key={p}
          type="button"
          disabled={disabled}
          onClick={() => onChange(p)}
          className={cn(
            "rounded-full border px-2.5 py-1 text-xs",
            value === p ? "border-primary bg-primary/15 text-fg" : "border-border text-muted hover:text-fg",
          )}
        >
          {p === "header" ? "Header strip" : "Footer strip"}
        </button>
      ))}
    </div>
  );
}

/** Settings library: Owner/Admin upload, name, order, delete, and pick defaults. */
export function AccreditationLibrary() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const q = useQuery({ queryKey: ["accred-library"], queryFn: () => listAccreditation() });
  const lib = q.data;
  const [defaults, setDefaults] = useState<number[]>([]);
  const [placement, setPlacement] = useState<AccredPlacement>("footer");
  const [names, setNames] = useState<Record<number, string>>({});
  useEffect(() => {
    if (!lib) return;
    setDefaults(lib.logos.filter((l) => l.isDefault).map((l) => l.id));
    setPlacement(lib.defaults.placement);
    setNames(Object.fromEntries(lib.logos.map((l) => [l.id, l.name])));
  }, [lib]);
  const done = (data: unknown) => {
    qc.setQueryData(["accred-library"], data);
    void qc.invalidateQueries({ queryKey: ["accred-estimate"] });
  };
  const up = useMutation({
    mutationFn: async (f: File) => {
      const bad = accredClientError(f);
      if (bad) throw new Error(bad);
      const fd = new FormData();
      fd.append("file", f);
      return uploadAccreditation({ data: fd });
    },
    onSuccess: done,
  });
  const rename = useMutation({ mutationFn: (v: { id: number; name: string }) => renameAccreditation({ data: v }), onSuccess: done });
  const move = useMutation({ mutationFn: (v: { id: number; dir: "up" | "down" }) => moveAccreditation({ data: v }), onSuccess: done });
  const del = useMutation({ mutationFn: (id: number) => deleteAccreditation({ data: { id } }), onSuccess: done });
  const save = useMutation({
    mutationFn: () => setAccreditationDefaults({ data: { defaultIds: defaults, placement } }),
    onSuccess: done,
  });
  const err = [up, rename, move, del, save].find((m) => m.isError)?.error;
  const manage = Boolean(lib?.canManage);
  const logos = lib?.logos ?? [];

  return (
    <section className="rounded-xl border border-border bg-surface p-4 sm:p-5" data-help="po-accred">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Accreditation logos</p>
      <p className="settings-note mt-1 text-sm text-muted">
        ISO, safety and trade marks that print in a strip on proposals.
        {manage ? " Tick the ones new estimates start with." : " Only an owner or admin can change this library."}
      </p>
      {logos.length === 0 ? <p className="mt-3 text-sm text-muted">No accreditation logos yet.</p> : null}
      <ul className="mt-3 space-y-2">
        {logos.map((l, i) => (
          <li key={l.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-bg p-2">
            <img src={l.src} alt={l.name} className="h-10 w-16 object-contain" />
            {manage ? (
              <>
                <Input
                  aria-label="Logo name"
                  className="accred-name h-8 min-w-0"
                  value={names[l.id] ?? l.name}
                  onChange={(e) => setNames((n) => ({ ...n, [l.id]: e.target.value }))}
                  onBlur={() => {
                    const v = (names[l.id] ?? "").trim();
                    if (v && v !== l.name) rename.mutate({ id: l.id, name: v });
                  }}
                />
                <label className="flex items-center gap-1.5 text-xs text-muted">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={defaults.includes(l.id)}
                    onChange={(e) =>
                      setDefaults((d) => (e.target.checked ? [...d, l.id] : d.filter((x) => x !== l.id)))
                    }
                  />
                  On by default
                </label>
                <Button type="button" variant="ghost" disabled={i === 0} onClick={() => move.mutate({ id: l.id, dir: "up" })}>
                  ↑
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={i === logos.length - 1}
                  onClick={() => move.mutate({ id: l.id, dir: "down" })}
                >
                  ↓
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(`Delete ${l.name}? It comes off every estimate.`)) del.mutate(l.id);
                  }}
                >
                  Delete
                </Button>
              </>
            ) : (
              <span className="text-sm">
                {l.name}
                {l.isDefault ? " · default" : ""}
              </span>
            )}
          </li>
        ))}
      </ul>
      {manage ? (
        <>
          <div className="mt-3 flex max-w-full flex-wrap items-center gap-x-3 gap-y-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) up.mutate(f);
                e.target.value = "";
              }}
            />
            <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()}>
              {up.isPending ? "Uploading…" : "Upload logo"}
            </Button>
            <span className="text-xs text-muted">Default placement</span>
            <PlacementPick value={placement} onChange={setPlacement} />
            <Button type="button" variant="primary" disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? "Saving…" : "Save defaults"}
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted">PNG, JPG, WebP or GIF, up to {ACCRED_MAX_LABEL}.</p>
        </>
      ) : (
        <p className="mt-3 text-xs text-muted">
          Default placement: {lib?.defaults.placement === "header" ? "header strip" : "footer strip"}.
        </p>
      )}
      {err ? <p className="mt-2 text-sm text-danger">{errText(err)}</p> : null}
    </section>
  );
}

/** One estimate: starts from the admin defaults; toggle logos, change placement, or reset. */
export function EstimateAccreditation({ estimateRef, locked }: { estimateRef: string; locked?: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["accred-estimate", estimateRef],
    queryFn: () => getEstimateAccreditation({ data: { ref: estimateRef } }),
    enabled: Boolean(estimateRef),
  });
  const v = q.data;
  const save = useMutation({
    mutationFn: (next: { logoIds: number[] | null; placement: AccredPlacement | null }) =>
      setEstimateAccreditation({ data: { ref: estimateRef, ...next } }),
    onSuccess: (data) => qc.setQueryData(["accred-estimate", estimateRef], data),
  });
  if (!v) return null;
  const onIds = new Set(v.logos.map((l) => l.id));
  const toggle = (l: AccredLogo) => {
    const ids = v.library.filter((x) => (x.id === l.id ? !onIds.has(x.id) : onIds.has(x.id))).map((x) => x.id);
    save.mutate({ logoIds: ids, placement: v.override.placement });
  };

  return (
    <section className="rounded-xl border border-border bg-surface p-4 sm:p-5" data-help="po-accred-estimate">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Accreditation logos on this estimate</p>
      <p className="settings-note mt-1 text-sm text-muted">
        {v.usingDefaults ? "Using the admin default." : "Changed for this estimate."} Changes save right away.
      </p>
      {v.library.length === 0 ? (
        <p className="mt-3 text-sm text-muted">The library is empty. An owner or admin adds logos below.</p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {v.library.map((l) => (
            <button
              key={l.id}
              type="button"
              disabled={locked || save.isPending}
              onClick={() => toggle(l)}
              className={cn(
                "flex w-24 flex-col items-center rounded-md border bg-bg p-1",
                onIds.has(l.id) ? "border-primary ring-1 ring-primary" : "border-border opacity-60",
              )}
            >
              <img src={l.src} alt={l.name} className="h-10 w-full object-contain" />
              <span className="mt-1 w-full truncate text-[10px] text-muted">
                {onIds.has(l.id) ? "✓ " : ""}
                {l.name}
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <PlacementPick
          value={v.placement}
          disabled={locked || save.isPending}
          onChange={(p) => save.mutate({ logoIds: v.override.logoIds, placement: p })}
        />
        <Button
          type="button"
          variant="ghost"
          disabled={locked || v.usingDefaults || save.isPending}
          onClick={() => save.mutate({ logoIds: null, placement: null })}
        >
          Reset to default
        </Button>
      </div>
      <SubmittedRevisionError
        message={save.isError ? errText(save.error) : null}
        jobNumber={estimateRef}
        onRevised={(next) => {
          qc.setQueryData(["job", next.number], next);
          void qc.invalidateQueries({ queryKey: ["accred-estimate", estimateRef] });
        }}
      />
    </section>
  );
}
