import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useJobCostCodes } from "@/components/cost-code-picker";
import { SortableList } from "@/components/crm-dnd";
import { TestBadge } from "@/components/test-badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { reorderCostCodes, saveCostCode, setCostCodeActive, type CostCode } from "@/lib/cost-codes";
import { normalizeCostCode } from "@/lib/cost-codes-core";

const box =
  "h-8 rounded-sm border border-border bg-transparent px-2 text-sm text-fg placeholder:text-subtle focus:border-border-strong focus:outline-none";

/** Cost codes on one job: add, edit, archive, drag to reorder. Time asks for one when a job has any. */
export function JobCostCodes({ fieldJobId }: { fieldJobId: number }) {
  const qc = useQueryClient();
  const { available, codes, loading, error: lookupError } = useJobCostCodes(fieldJobId);
  const [open, setOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [code, setCode] = useState("");
  const [desc, setDesc] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editCode, setEditCode] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [error, setError] = useState<string | null>(null);
  const key = ["cost-codes", fieldJobId];
  const put = (r: { codes: CostCode[] }) => qc.setQueryData(key, { available: true, codes: r.codes });
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : "Could not save the cost code.");

  const add = useMutation({
    mutationFn: () => saveCostCode({ data: { fieldJobId, code, description: desc } }),
    onSuccess: (r) => { put(r); setCode(""); setDesc(""); setError(null); },
    onError: fail,
  });
  const edit = useMutation({
    mutationFn: () => saveCostCode({ data: { id: editId!, fieldJobId, code: editCode, description: editDesc } }),
    onSuccess: (r) => { put(r); setEditId(null); setError(null); },
    onError: fail,
  });
  const archive = useMutation({
    mutationFn: (v: { id: number; active: boolean }) => setCostCodeActive({ data: { fieldJobId, ...v } }),
    onSuccess: (r) => { put(r); setError(null); },
    onError: fail,
  });
  const reorder = useMutation({
    mutationFn: (ids: number[]) => reorderCostCodes({ data: { fieldJobId, ids } }),
    onSuccess: put,
    onError: (err) => { fail(err); void qc.invalidateQueries({ queryKey: key }); },
  });

  const real = codes.filter((c) => !c.isDefault);
  const builtIn = codes.find((c) => c.isDefault);
  const activeCount = real.filter((c) => c.active).length;
  const shown = real.filter((c) => showArchived || c.active);
  const codeHint = (raw: string) => {
    if (!raw.trim()) return null;
    try { normalizeCostCode(raw); return null; } catch (e) { return e instanceof Error ? e.message : null; }
  };

  function onReorder(ids: string[]) {
    // Archived codes keep their place after the visible ones when hidden.
    const order = ids.map(Number);
    const rest = codes.filter((c) => !order.includes(c.id) && !c.isDefault).map((c) => c.id);
    const all = [...order, ...rest];
    qc.setQueryData(key, { available: true, codes: [...all.map((id) => codes.find((c) => c.id === id)!).filter(Boolean), ...(builtIn ? [builtIn] : [])] });
    reorder.mutate(all);
  }

  return (
    <section className="mt-3 rounded-xl border border-border bg-surface" data-help="job-cost-codes">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-fg"
      >
        <span className={cn("inline-block text-muted transition-transform", open && "rotate-90")} aria-hidden>›</span>
        Cost codes
        <span className="text-xs font-normal text-muted">{available ? (activeCount ? `${activeCount} active` : "none yet") : ""}</span>
      </button>
      {open ? (
        <div className="border-t border-border px-3 pb-3 pt-2">
          {loading ? <p className="text-sm text-muted">Loading…</p> : lookupError ? (
            <p className="text-sm text-warn" role="alert">{lookupError}</p>
          ) : !available ? (
            <p className="text-sm text-muted">Cost codes turn on with the next release.</p>
          ) : (
            <>
              <form
                className="flex flex-wrap items-start gap-2"
                onSubmit={(e) => { e.preventDefault(); if (code.trim()) add.mutate(); }}
              >
                <div>
                  <input aria-label="New code" placeholder="Code" maxLength={10} value={code} onChange={(e) => setCode(e.target.value)} className={cn(box, "w-28 font-mono uppercase")} />
                  {codeHint(code) ? <p className="mt-0.5 text-xs text-warn">{codeHint(code)}</p> : null}
                </div>
                <input aria-label="New description" placeholder="Description" maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} className={cn(box, "min-w-40 flex-1")} />
                <Button type="submit" size="sm" disabled={add.isPending || !code.trim() || Boolean(codeHint(code))}>Add</Button>
              </form>
              {error ? <p className="mt-2 text-xs text-warn">{error}</p> : null}
              {shown.length === 0 ? (
                <p className="mt-3 text-sm text-muted">{builtIn ? "No codes yet. Time goes to TBD until you add some." : "No cost codes. Time on this job saves without one."}</p>
              ) : (
                <SortableList
                  className="mt-2"
                  items={shown.map((c) => ({ ...c, id: String(c.id), codeId: c.id }))}
                  disabled={editId != null || reorder.isPending}
                  onReorder={onReorder}
                  testId="cost-code-list"
                  render={(c, grip) => (
                    <div className={cn("flex items-center gap-2 border-t border-border py-1.5", !c.active && "opacity-60")}>
                      {grip}
                      {editId === c.codeId ? (
                        <form
                          className="flex flex-1 flex-wrap items-center gap-2"
                          onSubmit={(e) => { e.preventDefault(); edit.mutate(); }}
                          onKeyDown={(e) => { if (e.key === "Escape") setEditId(null); }}
                        >
                          <input aria-label="Code" autoFocus maxLength={10} value={editCode} onChange={(e) => setEditCode(e.target.value)} className={cn(box, "w-28 font-mono uppercase")} />
                          <input aria-label="Description" maxLength={200} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} className={cn(box, "min-w-40 flex-1")} />
                          <Button type="submit" size="sm" disabled={edit.isPending || Boolean(codeHint(editCode))}>Save</Button>
                          <Button type="button" size="sm" variant="secondary" onClick={() => setEditId(null)}>Cancel</Button>
                        </form>
                      ) : (
                        <>
                          <span className="w-24 shrink-0 font-mono text-sm text-fg">{c.code}</span>
                          <span className="min-w-0 flex-1 truncate text-sm text-muted">{c.description}</span>
                          <TestBadge on={c.isTest} />
                          {c.active ? null : <span className="text-xs text-muted">Archived</span>}
                          <button type="button" className="text-xs text-muted hover:text-fg" onClick={() => { setEditId(c.codeId); setEditCode(c.code); setEditDesc(c.description); setError(null); }}>Edit</button>
                          <button type="button" className="text-xs text-muted hover:text-fg" disabled={archive.isPending} onClick={() => archive.mutate({ id: c.codeId, active: !c.active })}>
                            {c.active ? "Archive" : "Restore"}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                />
              )}
              {builtIn ? (
                <div className="flex items-center gap-2 border-t border-dashed border-border py-1.5" title="Built in on every job. Time can use it; the week cannot be submitted until it is recoded.">
                  <span className="w-6 shrink-0 text-center text-xs text-subtle" aria-hidden>·</span>
                  <span className="w-24 shrink-0 font-mono text-sm text-warn">{builtIn.code}</span>
                  <span className="min-w-0 flex-1 truncate text-sm italic text-muted">{builtIn.description}</span>
                  <span className="text-xs text-muted">Default</span>
                </div>
              ) : null}
              {codes.some((c) => !c.active) ? (
                <label className="mt-2 flex items-center gap-1.5 text-xs text-muted">
                  <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
                  Show archived
                </label>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
