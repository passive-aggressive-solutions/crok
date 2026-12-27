import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useJobCostCodes } from "@/components/cost-code-picker";
import { PartPicker } from "@/components/part-picker";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { JobFinancialsPanel } from "@/components/job-financials";
import { JobMaterialsTabRow } from "@/components/job-materials-tabs";
import { cn } from "@/lib/cn";
import type { CostCode } from "@/lib/cost-codes-core";
import {
  NO_COST_CODE_KEY,
  NO_COST_CODE_LABEL,
  costCodeGroupStorageKey,
  costCodeGroupSummary,
  groupByCostCode,
  purchaseCostCodeFacts,
  type CostCodeGroup,
  type CostCodeHint,
} from "@/lib/cost-code-groups";
import {
  addJobMaterial,
  copyEstimateLines,
  deleteJobMaterial,
  editJobMaterial,
  getJobMaterials,
  requestPurchase,
  setJobProjectManager,
} from "@/lib/job-materials";
import {
  clearCatalogPick,
  draftFromCatalogPart,
  lastUsedCostCodeId,
  manualPartDraft,
  ALREADY_REQUESTED_NOTE,
  applyPick,
  materialSelectable,
  materialSourceLabel,
  materialStatusText,
  pickMark,
  type PartDraft,
  type PickMark,
} from "@/lib/job-materials-core";
import { getJobFinancials } from "@/lib/job-financials";
import { canSeeJobFinancials } from "@/lib/job-financials-core";
import { DEFAULT_JOB_MATERIALS_TAB, showJobFileManager, type JobMaterialsTab } from "@/lib/job-materials-tab";
import { useMyAccess } from "@/lib/use-access";

export type { JobMaterialsTab };
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const STATUS: Record<string, string> = {
  draft: "Draft", requested: "Requested", approved: "Approved", rejected: "Rejected", ordered: "Ordered", received: "Received",
};

const emptyAdd = (): PartDraft => ({ partId: null, catalog: "", partNumber: "", description: "", qty: "", unit: "ea", unitCost: "", costCodeId: null, assembly: false });

function rollupId(scope: string, key: string) {
  return `${scope}:${key}`;
}

/** Collapsed cost-code groups for one job, kept in this browser. */
function useCostCodeRollup(fieldJobId: number) {
  const storageKey = costCodeGroupStorageKey(fieldJobId);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const ids = raw ? (JSON.parse(raw) as unknown) : [];
      setCollapsed(Array.isArray(ids) && ids.every((id) => typeof id === "string") ? new Set(ids) : new Set());
    } catch {
      setCollapsed(new Set());
    }
  }, [storageKey]);
  const write = (next: Set<string>) => {
    setCollapsed(next);
    try {
      if (next.size === 0) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch {
      /* storage can be blocked; the screen still rolls up for this visit */
    }
  };
  return {
    isOpen: (id: string) => !collapsed.has(id),
    toggle: (id: string) => {
      const next = new Set(collapsed);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      write(next);
    },
    expandAll: (ids: string[]) => {
      const next = new Set(collapsed);
      for (const id of ids) next.delete(id);
      write(next);
    },
    collapseAll: (ids: string[]) => {
      const next = new Set(collapsed);
      for (const id of ids) next.add(id);
      write(next);
    },
  };
}

function PickBox({ label, mark, disabled, title, onChange }: { label: string; mark: PickMark; disabled?: boolean; title?: string; onChange: (on: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mark === "some";
  }, [mark]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={mark === "all"}
      disabled={disabled || false}
      title={title}
      onClick={(e) => e.stopPropagation()}
      onChange={() => onChange(mark !== "all")}
    />
  );
}

function RollupBar({ ids, rollup }: { ids: string[]; rollup: ReturnType<typeof useCostCodeRollup> }) {
  if (!ids.length) return null;
  return (
    <div className="ml-auto flex gap-1">
      <button type="button" className="h-10 rounded-sm px-2 text-xs text-muted hover:text-fg sm:h-8" onClick={() => rollup.expandAll(ids)}>
        Expand all
      </button>
      <button type="button" className="h-10 rounded-sm px-2 text-xs text-muted hover:text-fg sm:h-8" onClick={() => rollup.collapseAll(ids)}>
        Collapse all
      </button>
    </div>
  );
}

function GroupToggle({ scope, group, open, onToggle }: { scope: string; group: CostCodeGroup<unknown>; open: boolean; onToggle: () => void }) {
  const label = group.code || NO_COST_CODE_LABEL;
  return (
    <button
      type="button"
      className="flex w-full min-h-10 items-center gap-2 py-1 text-left sm:min-h-8"
      aria-expanded={open}
      aria-controls={`${scope}-${group.key}`}
      onClick={onToggle}
      data-testid="cost-code-group"
      data-code={group.code || NO_COST_CODE_KEY}
    >
      <span className={cn("inline-block w-3 text-muted transition-transform", open && "rotate-90")} aria-hidden>›</span>
      <span className="font-mono text-xs font-semibold tracking-tight">{label}</span>
      {group.description ? <span className="min-w-0 truncate text-sm">{group.description}</span> : null}
      <span className="ml-auto shrink-0 text-xs text-muted">{costCodeGroupSummary(group)}</span>
    </button>
  );
}

/** Same Material search as proposal Find part (listParts via PartPicker). */
function PartNumberBox({ draft, onDraft }: { draft: PartDraft; onDraft: (next: PartDraft) => void }) {
  return (
    <PartPicker
      section="Material"
      partNumber={draft.partNumber}
      description={draft.description}
      inputClassName="h-9"
      inputTestId="job-part-number"
      onPartNumber={(partNumber) => onDraft(manualPartDraft(draft, partNumber))}
      onListChange={() => onDraft(clearCatalogPick(draft))}
      onPick={(part) => onDraft(draftFromCatalogPart(draft, part))}
    />
  );
}

function CodeSelect({ codes, value, onChange, label, className }: { codes: CostCode[]; value: number | null; onChange: (id: number | null) => void; label: string; className?: string }) {
  return (
    <Select className={cn("h-9", className)} aria-label={label} value={value ? String(value) : ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">Cost code…</option>
      {codes.map((c) => (
        <option key={c.id} value={c.id}>
          {c.code}
          {c.isDefault ? " (TBD, not purchasable)" : c.description ? ` · ${c.description}` : ""}
        </option>
      ))}
    </Select>
  );
}

/**
 * Job material on the Jobs screen: the read-only estimate copy, the job's own material lines (each
 * on a cost code), and purchase requests. Lines roll up by cost code. A request has no cost code
 * of its own, so its lines roll up the same way and one request can show more than one code.
 * Requests need a real cost code (not TBD); the job's Project Manager approves them, then
 * Purchasing orders and receives.
 */
export function JobMaterials({
  fieldJobId,
  onTabChange,
  initialTab,
  files,
}: {
  fieldJobId: number;
  onTabChange?: (tab: JobMaterialsTab) => void;
  /** Tab to open. A view query or the remembered tab. Defaults to Estimate. */
  initialTab?: JobMaterialsTab;
  /** Job file manager. Rendered only while the Files tab is open. */
  files?: ReactNode;
}) {
  const qc = useQueryClient();
  const me = useMyAccess();
  const key = ["job-materials", fieldJobId];
  const q = useQuery({ queryKey: key, queryFn: () => getJobMaterials({ data: { fieldJobId } }) });
  const { active, codes } = useJobCostCodes(fieldJobId);
  const hints: CostCodeHint[] = codes.map((c) => ({ id: c.id, code: c.code, description: c.description }));
  const rollup = useCostCodeRollup(fieldJobId);
  const [tab, setTab] = useState<JobMaterialsTab>(initialTab ?? DEFAULT_JOB_MATERIALS_TAB);
  // Tell the Jobs screen which tab is open, including the estimate tab this panel starts on.
  const onTabChangeRef = useRef(onTabChange);
  onTabChangeRef.current = onTabChange;
  useEffect(() => {
    onTabChangeRef.current?.(tab);
  }, [tab]);
  const [pickedLines, setPickedLines] = useState<Set<number>>(new Set());
  const [copyCode, setCopyCode] = useState<number | null>(null);
  const [pickedMats, setPickedMats] = useState<Set<number>>(new Set());
  const [note, setNote] = useState("");
  const [copyNote, setCopyNote] = useState("");
  const [warn, setWarn] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [add, setAdd] = useState<PartDraft>(emptyAdd);
  const seededCode = useRef(false);

  const done = (msg = "") => {
    setError("");
    setNote(msg);
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ["purchase-count"] });
  };
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : "Could not save.");
  const copy = useMutation({
    mutationFn: (lineIds: number[]) => copyEstimateLines({ data: { fieldJobId, picks: lineIds.map((lineId) => ({ lineId, costCodeId: copyCode! })) } }),
    onSuccess: (r) => {
      setWarn(r.warnings);
      setPickedLines(new Set());
      setError("");
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["purchase-count"] });
      if (r.ids.length) {
        setCopyNote("");
        setNote(`${r.ids.length} material line${r.ids.length === 1 ? "" : "s"} added.`);
        setTab("material");
      } else {
        setNote("");
        setCopyNote("Those estimate lines are already on the job. Nothing new was added.");
      }
    },
    onError: fail,
  });
  const addOne = useMutation({
    mutationFn: () => addJobMaterial({ data: { fieldJobId, partId: add.partId, partNumber: add.partNumber, description: add.description, qty: Number(add.qty), unit: add.unit, unitCost: Number(add.unitCost) || 0, costCodeId: add.costCodeId! } }),
    onSuccess: (r) => { setWarn(r.warnings); setAdd({ ...emptyAdd(), costCodeId: add.costCodeId }); done("Added."); },
    onError: fail,
  });
  const edit = useMutation({
    mutationFn: (v: { id: number; qty?: number; costCodeId?: number }) => editJobMaterial({ data: v }),
    onSuccess: () => done(),
    onError: fail,
  });
  const remove = useMutation({ mutationFn: (id: number) => deleteJobMaterial({ data: { id } }), onSuccess: () => done("Removed."), onError: fail });
  const request = useMutation({
    mutationFn: () => requestPurchase({ data: { fieldJobId, materialIds: [...pickedMats].map((id) => Number(id)) } }),
    onSuccess: (r) => { setPickedMats(new Set()); done(`Purchase request #${r.id} sent for approval.`); setTab("requests"); },
    onError: fail,
  });
  const setPm = useMutation({
    mutationFn: (employeeId: number | null) => setJobProjectManager({ data: { fieldJobId, employeeId } }),
    onSuccess: () => done("Project Manager saved."),
    onError: fail,
  });

  useEffect(() => {
    if (seededCode.current || !q.data) return;
    seededCode.current = true;
    const id = lastUsedCostCodeId(q.data.materials);
    if (id) setAdd((cur) => (cur.costCodeId == null ? { ...cur, costCodeId: id } : cur));
  }, [q.data]);

  const showFinancials = canSeeJobFinancials({
    role: me.role,
    isManager: me.isManager === true,
    isOwner: me.isOwner,
    assignedPm: Boolean(q.data?.pmEmployeeId && me.employeeId > 0 && me.employeeId === q.data.pmEmployeeId),
  });
  const visibleTab: JobMaterialsTab = tab === "financials" && !showFinancials ? DEFAULT_JOB_MATERIALS_TAB : tab;
  const finQ = useQuery({
    queryKey: ["job-financials", fieldJobId],
    queryFn: () => getJobFinancials({ data: { fieldJobId } }),
    enabled: showFinancials && visibleTab === "financials",
  });
  useEffect(() => {
    if (tab === "financials" && !showFinancials) setTab(DEFAULT_JOB_MATERIALS_TAB);
  }, [tab, showFinancials]);

  if (q.isPending) return null;
  const d = q.data;
  if (!d) return <p className="mt-4 text-sm text-danger">{q.error instanceof Error ? q.error.message : "Could not load job material."}</p>;
  if (!d.ready) {
    return (
      <section className="mt-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface p-3" data-testid="job-materials">
        <JobMaterialsTabRow tab={visibleTab} showFinancials={showFinancials} onPick={setTab} />
        {showJobFileManager(visibleTab) ? (
          <div data-testid="job-files-tab" className="mt-2 flex min-h-[28rem] min-w-0 flex-1 flex-col lg:min-h-0">
            {files}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">Job material turns on when this change reaches production.</p>
        )}
      </section>
    );
  }

  const selectableMats = d.materials.filter(materialSelectable);
  const selectableIds = selectableMats.map((m) => Number(m.id));
  const pickedRows = d.materials.filter((m) => pickedMats.has(Number(m.id)));
  const onTbd = pickedRows.some((m) => m.costCodeIsDefault);
  const materialGroups = groupByCostCode(d.materials, hints);
  const materialIds = materialGroups.map((g) => rollupId("material", g.key));
  const requestGroups = d.requests.map((r) => ({ request: r, groups: groupByCostCode(r.lines, hints), facts: purchaseCostCodeFacts(r.lines, hints) }));
  const requestIds = requestGroups.flatMap(({ request, groups }) => groups.map((g) => rollupId(`request-${request.id}`, g.key)));
  const filesOpen = showJobFileManager(visibleTab);

  return (
    <section className="mt-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface p-3" data-testid="job-materials" data-help="job-materials">
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <h3 className="font-display text-base font-semibold">Material</h3>
        {d.sourceRef ? (
          <Link to="/jobs/$ref" params={{ ref: d.sourceRef }} className="inline-flex min-h-6 items-center text-xs text-muted hover:text-fg hover:underline">
            from estimate {d.sourceRef}
          </Link>
        ) : null}
        <label className="ml-auto flex items-center gap-2 text-xs text-muted">
          Project Manager
          {d.canSetPm ? (
            <Select className="h-9" aria-label="Project Manager" value={d.pmEmployeeId ? String(d.pmEmployeeId) : ""} disabled={setPm.isPending}
              onChange={(e) => setPm.mutate(e.target.value ? Number(e.target.value) : null)}>
              <option value="">None (owner / admin approve)</option>
              {d.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          ) : (
            <span className="text-fg">{d.pmName || "None (owner / admin approve)"}</span>
          )}
        </label>
      </div>
      <JobMaterialsTabRow tab={visibleTab} showFinancials={showFinancials} onPick={setTab} className="mt-2" />
      <div className={cn("min-h-0 flex-1", filesOpen ? "mt-2 flex flex-col" : "mt-2 overflow-y-auto")}>
      {note ? <p className="mt-2 text-xs text-muted" role="status">{note}</p> : null}
      {warn.map((w) => <p key={w} className="mt-1 text-xs text-warn">Heads up: {w}</p>)}
      {error ? <p className="mt-2 text-sm text-danger" role="alert">{error}</p> : null}

      {visibleTab === "financials" && showFinancials ? (
        <div role="tabpanel" id="job-mat-panel-financials" aria-labelledby="job-mat-tab-financials" className="mt-2">
          {finQ.isPending ? <p className="text-sm text-muted">Loading financials…</p> : null}
          {finQ.isError ? (
            <p role="alert" className="text-sm text-fg">{finQ.error instanceof Error ? finQ.error.message : "Could not load financials."}</p>
          ) : null}
          {finQ.data ? <JobFinancialsPanel panel={finQ.data} /> : null}
        </div>
      ) : null}

      {visibleTab === "estimate" ? (
        <div className="mt-2">
          {copyNote ? <p className="mb-2 text-xs text-muted" role="status">{copyNote}</p> : null}
          {d.estimate.length === 0 ? (
            <p className="text-sm text-muted" data-testid="estimate-copy-empty">
              {d.sourceRevisionEmpty
                ? "The source revision had no priced lines, so there is no estimate copy on this job."
                : "No estimate copy on this job. Add material below from the catalog or by hand."}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <CodeSelect codes={active} value={copyCode} onChange={setCopyCode} label="Cost code for copied lines" />
                <Button type="button" size="sm" disabled={!pickedLines.size || !copyCode || copy.isPending} onClick={() => copy.mutate([...pickedLines])}>
                  Move from estimate{pickedLines.size ? ` (${pickedLines.size})` : ""}
                </Button>
                <Button type="button" size="sm" variant="secondary" disabled={!d.estimate.some((l) => !(l.copiedQty > 0)) || !copyCode || copy.isPending} onClick={() => copy.mutate(d.estimate.filter((l) => !(l.copiedQty > 0)).map((l) => l.id))}>
                  Move all
                </Button>
                <span className="text-xs text-muted">An item with sub-parts moves as those parts. A line already on the job is not added again.</span>
              </div>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[40rem] text-sm">
                  <thead><tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                    <th className="w-8 px-2 py-1" /><th className="px-2 py-1">#</th><th className="px-2 py-1">Part</th><th className="px-2 py-1">Description</th>
                    <th className="px-2 py-1 text-right">Qty</th><th className="px-2 py-1 text-right">Copied</th><th className="px-2 py-1 text-right">Unit cost</th>
                  </tr></thead>
                  <tbody>
                    {d.estimate.map((l) => (
                      <tr key={l.id} className="border-b border-border align-top">
                        <td className="px-2 py-1">
                          <input type="checkbox" aria-label={`Select line ${l.lineNo}`} checked={pickedLines.has(l.id)}
                            onChange={() => setPickedLines((cur) => { const n = new Set(cur); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })} />
                        </td>
                        <td className="px-2 py-1 text-muted">{l.lineNo}</td>
                        <td className="px-2 py-1 font-mono text-xs">{l.partNumber || "—"}</td>
                        <td className="px-2 py-1">
                          {l.description}
                          {l.isAssembly && l.members.length ? (
                            <ul className="mt-1 text-xs text-muted">
                              {l.members.map((m, i) => <li key={i}>{m.qty} × {m.partNumber || m.description}</li>)}
                            </ul>
                          ) : null}
                        </td>
                        <td className="px-2 py-1 text-right font-mono">{l.qty} {l.unit}</td>
                        <td className={cn("px-2 py-1 text-right font-mono", l.copiedQty > l.qty ? "text-warn" : "text-muted")}>{l.copiedQty}</td>
                        <td className="px-2 py-1 text-right font-mono">{money(l.unitCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      ) : null}

      {visibleTab === "material" ? (
        <div className="mt-2 grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={!pickedMats.size || onTbd || request.isPending} onClick={() => request.mutate()}
              title={onTbd ? "Recode lines off TBD before requesting" : undefined}>
              Request purchase ({pickedMats.size})
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={!pickedMats.size || request.isPending} onClick={() => setPickedMats(new Set())}>
              Clear
            </Button>
            {onTbd ? <span className="text-xs text-danger">Lines on TBD need a real cost code first.</span> : null}
            <span className="text-xs text-muted">{d.pmName ? `${d.pmName} approves.` : "Owner or admin approves."}</span>
            {d.materials.some((m) => !materialSelectable(m)) ? <span className="text-xs text-muted">{ALREADY_REQUESTED_NOTE}</span> : null}
            <RollupBar ids={materialIds} rollup={rollup} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead><tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                <th className="w-8 px-2 py-1">
                  <PickBox
                    label="Select all job material"
                    mark={pickMark(selectableIds, pickedMats)}
                    disabled={!selectableIds.length}
                    title={selectableIds.length || !d.materials.length ? undefined : ALREADY_REQUESTED_NOTE}
                    onChange={(on) => setPickedMats((cur) => applyPick(cur, selectableIds, on))}
                  />
                </th>
                <th className="px-2 py-1">Part</th><th className="px-2 py-1">Description</th><th className="px-2 py-1">Qty</th>
                <th className="px-2 py-1">Cost code</th><th className="px-2 py-1">Source</th><th className="px-2 py-1">Status</th><th className="px-2 py-1" />
              </tr></thead>
              <tbody>
                {d.materials.length === 0 ? <tr><td colSpan={8} className="px-2 py-4 text-muted">No job material yet. Copy from the estimate or add below.</td></tr> : null}
                {materialGroups.map((g) => {
                  const id = rollupId("material", g.key);
                  const open = rollup.isOpen(id);
                  const groupIds = g.lines.filter(materialSelectable).map((m) => Number(m.id));
                  const groupLabel = [g.code || "No cost code", g.description].filter(Boolean).join(" ");
                  return (
                    <Fragment key={g.key}>
                      <tr className="border-b border-border bg-raised/80">
                        <td className="w-8 px-2">
                          <PickBox
                            label={`Select ${groupLabel}`}
                            mark={pickMark(groupIds, pickedMats)}
                            disabled={!groupIds.length}
                            title={groupIds.length ? undefined : g.lines.length ? ALREADY_REQUESTED_NOTE : undefined}
                            onChange={(on) => setPickedMats((cur) => applyPick(cur, groupIds, on))}
                          />
                        </td>
                        <th colSpan={7} scope="rowgroup" className="px-2 text-left font-normal">
                          <GroupToggle scope={id} group={g} open={open} onToggle={() => rollup.toggle(id)} />
                        </th>
                      </tr>
                      {open ? g.lines.map((m) => {
                  const draft = m.status === "draft";
                  const canPick = materialSelectable(m);
                  return (
                    <tr key={m.id} id={m.id === g.lines[0]?.id ? `${id}-${g.key}` : undefined} className="border-b border-border">
                      <td className="px-2 py-1">
                        {canPick ? <input type="checkbox" aria-label={`Select ${m.description}`} checked={pickedMats.has(Number(m.id))}
                          onChange={() => setPickedMats((cur) => applyPick(cur, [Number(m.id)], !cur.has(Number(m.id))))} /> : (
                          <input type="checkbox" aria-label={`Select ${m.description}`} checked={false} disabled title={ALREADY_REQUESTED_NOTE} />
                        )}
                      </td>
                      <td className="px-2 py-1 font-mono text-xs">{m.partNumber || "—"}</td>
                      <td className="px-2 py-1">{m.description}</td>
                      <td className="px-2 py-1">
                        {draft ? (
                          <Input key={`${m.id}:${m.qty}`} className="h-9 w-24" inputMode="decimal" defaultValue={String(m.qty)} aria-label={`Qty for ${m.description}`}
                            onBlur={(e) => { const v = Number(e.target.value); if (v > 0 && v !== m.qty) edit.mutate({ id: m.id, qty: v }); }} />
                        ) : <span className="font-mono">{m.qty}</span>} <span className="text-xs text-muted">{m.unit}</span>
                      </td>
                      <td className="px-2 py-1">
                        {draft ? (
                          <CodeSelect codes={active} value={m.costCodeId} label={`Cost code for ${m.description}`} className={m.costCodeIsDefault ? "border-danger" : ""}
                            onChange={(id) => { if (id) edit.mutate({ id: m.id, costCodeId: id }); }} />
                        ) : <span>{m.costCode}</span>}
                      </td>
                      <td className="px-2 py-1 text-xs text-muted">
                        {materialSourceLabel(m)}{m.sourceLineNo && m.sourceMemberPartId ? " (assembly part)" : ""}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-xs" title={canPick ? undefined : ALREADY_REQUESTED_NOTE}>{materialStatusText(m)}</td>
                      <td className="px-2 py-1">
                        {draft ? <button type="button" className="min-h-10 text-xs text-muted hover:text-fg" onClick={() => remove.mutate(m.id)}>Remove</button> : null}
                      </td>
                    </tr>
                  );
                }) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {add.assembly ? (
            <p className="text-xs text-muted">Adding this assembly writes its parts onto the job. Quantity multiplies each part.</p>
          ) : null}
          <form className="grid items-end gap-2 rounded-lg border border-border p-2 sm:grid-cols-[minmax(8.5rem,1.15fr)_minmax(0,2fr)_minmax(4.5rem,0.7fr)_minmax(3.5rem,0.55fr)_minmax(5.5rem,0.8fr)_minmax(8rem,1.2fr)_auto]"
            onSubmit={(e) => { e.preventDefault(); addOne.mutate(); }}>
            <PartNumberBox draft={add} onDraft={setAdd} />
            <Input className="h-9" placeholder="Description" value={add.description} onChange={(e) => setAdd({ ...add, description: e.target.value })} aria-label="Description" required />
            <Input className="h-9" placeholder="Qty" inputMode="decimal" value={add.qty} onChange={(e) => setAdd({ ...add, qty: e.target.value })} aria-label="Qty" required />
            <Input className="h-9" placeholder="Unit" value={add.unit} onChange={(e) => setAdd({ ...add, unit: e.target.value })} aria-label="Unit" />
            <Input className="h-9" placeholder="Unit cost" inputMode="decimal" value={add.unitCost} onChange={(e) => setAdd({ ...add, unitCost: e.target.value })} aria-label="Unit cost" />
            <CodeSelect codes={active} value={add.costCodeId} onChange={(id) => setAdd({ ...add, costCodeId: id })} label="Cost code for new material" />
            <Button type="submit" size="sm" disabled={!add.description.trim() || !(Number(add.qty) > 0) || !add.costCodeId || addOne.isPending}>Add</Button>
          </form>
        </div>
      ) : null}

      {visibleTab === "requests" ? (
        <div className="mt-2">
          {requestIds.length ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs text-muted">Lines stay with the cost code they were requested on. One request can include more than one code.</p>
              <RollupBar ids={requestIds} rollup={rollup} />
            </div>
          ) : null}
          <ul className="mt-1 divide-y divide-border">
            {d.requests.length === 0 ? <li className="py-3 text-sm text-muted">No purchase requests yet.</li> : null}
            {requestGroups.map(({ request: r, groups, facts }) => {
              const codeNote = facts.none ? NO_COST_CODE_LABEL : facts.mixed ? `${facts.codes.length + (facts.missing ? 1 : 0)} cost codes` : (facts.codes[0] ?? "");
              return (
                <li key={r.id} className="py-2 text-sm">
                  <p className="font-medium">
                    #{r.id} · {r.needsApproval ? "needs approval" : (STATUS[r.status] ?? r.status)} · {r.lines.length} line{r.lines.length === 1 ? "" : "s"} · {money(r.total)}
                    {codeNote ? ` · ${codeNote}` : ""}
                  </p>
                  <p className="text-xs text-muted">
                    Requested by {r.requestedBy} {r.requestedAt.slice(0, 10)}
                    {r.vendor ? ` · ${r.vendor}` : ""}{r.orderRef ? ` · ${r.orderRef}` : ""}
                    {r.rejectReason ? ` · Rejected: ${r.rejectReason}` : ""}
                  </p>
                  {groups.map((g) => {
                    const id = rollupId(`request-${r.id}`, g.key);
                    const open = rollup.isOpen(id);
                    return (
                      <div key={g.key} className="mt-1">
                        <div className="bg-raised/80 px-2">
                          <GroupToggle scope={id} group={g} open={open} onToggle={() => rollup.toggle(id)} />
                        </div>
                        {open ? (
                          <ul id={`${id}-${g.key}`} className="py-1 pl-6 text-xs text-muted">
                            {g.lines.map((m) => (
                              <li key={m.id}>{m.qty} {m.unit} · {m.partNumber || m.description}{m.status ? ` · ${STATUS[m.status] ?? m.status}` : ""}</li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    );
                  })}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
        {showJobFileManager(visibleTab) ? (
          <div data-testid="job-files-tab" className="flex min-h-[28rem] min-w-0 flex-1 flex-col lg:min-h-0">
            {files}
          </div>
        ) : null}
      </div>
    </section>
  );
}
