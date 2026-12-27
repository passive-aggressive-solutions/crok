import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { ChevronDown, FileText, Lock, Plus, Share2 } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { DetailSkeleton, ListSkeleton } from "@/components/skeleton";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { LAZY_LOAD_TIMEOUT_MS, loadWithTimeout } from "@/lib/chunk-reload";
import { PHONE_TAPS } from "@/lib/tap";
import {
  deleteReport,
  listReportDesk,
  moveReport,
  runReport,
  saveReport,
  type DatasetMeta,
  type ReportResult,
  type SavedReport,
} from "@/lib/report";
import {
  OPS_BY_TYPE,
  OP_LABELS,
  aggAlias,
  aggFnsFor,
  type AggFn,
  type FilterOp,
  type OutputColumn,
  type ReportColumn,
  type ReportSpec,
  type ReportSpecInput,
  type SortDir,
  formatCivilDate,
} from "@/lib/report-spec";
import { formatOfficeZoneLabel } from "@/lib/time-zones";

export const Route = createFileRoute("/reports")({ component: ReportsPage });

type FilterDraft = { column: string; op: FilterOp; value: string; value2: string };
type Draft = {
  dataset: string;
  columns: string[];
  filters: FilterDraft[];
  from: string;
  to: string;
  groupBy: string[];
  aggregates: { column: string; fn: AggFn }[];
  sort: { column: string; dir: SortDir }[];
  limit: number;
};
type Loaded = {
  id?: string;
  name: string;
  scope: "user" | "shop";
  canEdit: boolean;
  standardId?: string;
  baseStandardId?: string | null;
};

const EMPTY: Draft = {
  dataset: "accepted_estimates",
  columns: [],
  filters: [],
  from: "",
  to: "",
  groupBy: [],
  aggregates: [],
  sort: [],
  limit: 1000,
};

function draftFromSpec(spec: ReportSpec): Draft {
  return {
    dataset: spec.dataset,
    columns: [...spec.columns],
    filters: spec.filters.map((f) => {
      const v = Array.isArray(f.value) ? f.value : [f.value];
      return {
        column: f.column,
        op: f.op,
        value: f.op === "in" ? v.join(", ") : String(v[0] ?? ""),
        value2: f.op === "between" ? String(v[1] ?? "") : "",
      };
    }),
    from: spec.dateRange?.from ?? "",
    to: spec.dateRange?.to ?? "",
    groupBy: [...spec.groupBy],
    aggregates: spec.aggregates.map((a) => ({ ...a })),
    sort: spec.sort.map((s) => ({ ...s })),
    limit: spec.limit,
  };
}

function specFromDraft(d: Draft, ds: DatasetMeta | undefined): ReportSpecInput {
  const typeOf = (key: string) => ds?.columns.find((c) => c.key === key)?.type ?? "text";
  const val = (key: string, raw: string): string | number | boolean => {
    const t = typeOf(key);
    if (t === "number") return raw.trim() === "" ? NaN : Number(raw);
    if (t === "boolean") return raw === "true";
    return raw;
  };
  const filters = d.filters
    .filter((f) => f.column && (f.value !== "" || typeOf(f.column) === "boolean"))
    .map((f) => {
      if (f.op === "in") {
        const parts = f.value.split(",").map((s) => s.trim()).filter(Boolean);
        return { column: f.column, op: f.op, value: parts.map((p) => val(f.column, p) as string | number) };
      }
      if (f.op === "between") {
        return { column: f.column, op: f.op, value: [val(f.column, f.value), val(f.column, f.value2)] as (string | number)[] };
      }
      return { column: f.column, op: f.op, value: val(f.column, f.value) };
    });
  return {
    dataset: d.dataset as ReportSpec["dataset"],
    columns: d.columns,
    filters,
    dateRange: d.from || d.to ? { ...(d.from ? { from: d.from } : {}), ...(d.to ? { to: d.to } : {}) } : undefined,
    groupBy: d.groupBy,
    aggregates: d.aggregates,
    sort: d.sort,
    limit: d.limit,
  };
}

function fmt(v: unknown, col: Pick<OutputColumn, "key" | "type" | "format">): string {
  if (col.key === "office_zone") {
    const text = v == null ? "" : String(v);
    return text ? formatOfficeZoneLabel(text) : "";
  }
  if (v === null || v === undefined || v === "") return "";
  if (col.type === "date") return formatCivilDate(v);
  if (col.type === "boolean") return v === true || v === "true" ? "Yes" : "No";
  if (col.type === "number") {
    const n = Number(v);
    if (!Number.isFinite(n)) return String(v);
    if (col.format === "money") return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
    if (col.format === "percent") return `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
    if (col.format === "int") return Math.round(n).toLocaleString("en-US");
    return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return String(v);
}

function errText(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

function ReportsPage() {
  const qc = useQueryClient();
  const desk = useQuery({ queryKey: ["reports"], queryFn: () => listReportDesk() });
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [loaded, setLoaded] = useState<Loaded>({ name: "", scope: "user", canEdit: true });
  const [result, setResult] = useState<ReportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const datasets = desk.data?.datasets ?? [];
  const ds = datasets.find((d) => d.id === draft.dataset) ?? datasets[0];
  const canManageShop = desk.data?.viewer.canManageShop ?? false;
  const colByKey = useMemo(() => new Map((ds?.columns ?? []).map((c) => [c.key, c])), [ds]);
  const grouped = draft.groupBy.length > 0;
  const aggOnly = !grouped && draft.aggregates.length > 0;
  const outputKeys = grouped
    ? [...draft.groupBy, ...draft.aggregates.map((a) => aggAlias(a.fn, a.column))]
    : aggOnly
      ? draft.aggregates.map((a) => aggAlias(a.fn, a.column))
      : draft.columns;

  const set = (patch: Partial<Draft>) => setDraft((cur) => ({ ...cur, ...patch }));
  const refresh = () => void qc.invalidateQueries({ queryKey: ["reports"] });

  const run = useMutation({
    mutationFn: (spec: ReportSpecInput) => runReport({ data: { spec } }),
    onSuccess: (res) => {
      setResult(res);
      setError(null);
    },
    onError: (err) => setError(errText(err, "Could not run the report.")),
  });
  const save = useMutation({
    mutationFn: saveReport,
    onSuccess: (res, vars) => {
      const scope = vars.data.id ? loaded.scope : (vars.data.scope ?? "user");
      setLoaded({ id: res.id, name: vars.data.name, scope, canEdit: true, baseStandardId: vars.data.baseStandardId ?? null });
      setError(null);
      setNotice(scope === "shop" ? "Saved to Shop reports." : "Saved to My reports.");
      refresh();
    },
    onError: (err) => setError(errText(err, "Could not save.")),
  });
  const move = useMutation({
    mutationFn: moveReport,
    onSuccess: (_res, vars) => {
      setLoaded((cur) => ({ ...cur, scope: vars.data.to, canEdit: true }));
      setNotice(vars.data.to === "shop" ? "Shared with the shop." : "Moved to My reports.");
      setError(null);
      refresh();
    },
    onError: (err) => setError(errText(err, "Could not move the report.")),
  });
  const remove = useMutation({
    mutationFn: deleteReport,
    onSuccess: () => {
      setLoaded({ name: "", scope: "user", canEdit: true });
      setNotice("Deleted.");
      refresh();
    },
    onError: (err) => setError(errText(err, "Could not delete.")),
  });

  function open(spec: ReportSpec, next: Loaded) {
    const d = draftFromSpec(spec);
    setDraft(d);
    setLoaded(next);
    setResult(null);
    setNotice(null);
    setError(null);
    run.mutate(specFromDraft(d, datasets.find((x) => x.id === d.dataset)));
  }

  function newReport(datasetId: string) {
    setDraft({ ...EMPTY, dataset: datasetId });
    setLoaded({ name: "", scope: "user", canEdit: true });
    setResult(null);
    setNotice(null);
    setError(null);
  }

  function addColumn(key: string) {
    if (!colByKey.has(key)) return;
    if (grouped) {
      if (!draft.groupBy.includes(key)) set({ groupBy: [...draft.groupBy, key] });
    } else if (!draft.columns.includes(key)) set({ columns: [...draft.columns, key] });
  }

  /** New saves go to My reports; managers can pick Shop reports explicitly. */
  function saveNew(scope: "user" | "shop", promptName: boolean) {
    const suggested = loaded.name ? (loaded.id || loaded.standardId ? `${loaded.name} (copy)` : loaded.name) : "";
    const name = promptName || !loaded.name.trim()
      ? window.prompt(scope === "shop" ? "Save to Shop reports as" : "Save to My reports as", suggested)?.trim()
      : loaded.name.trim();
    if (!name) return;
    save.mutate({
      data: {
        name,
        scope,
        spec: specFromDraft(draft, ds),
        baseStandardId: loaded.standardId ?? loaded.baseStandardId ?? null,
      },
    });
  }

  function saveInPlace() {
    if (!loaded.id) return saveNew("user", false);
    const name = loaded.name.trim();
    if (!name) return setError("Give the report a name.");
    save.mutate({ data: { id: loaded.id, name, scope: loaded.scope, spec: specFromDraft(draft, ds), baseStandardId: loaded.baseStandardId ?? null } });
  }

  const isStandard = !!loaded.standardId;
  const editable = !isStandard && loaded.canEdit;
  const hasOutput = outputKeys.length > 0;
  const busy = save.isPending || move.isPending || remove.isPending;
  const openSaved = (r: SavedReport) =>
    open(r.spec, { id: r.id, name: r.name, scope: r.scope, canEdit: r.canEdit, baseStandardId: r.baseStandardId });

  const mine = desk.data?.mine ?? [];
  const shared = desk.data?.shared ?? [];
  const standards = desk.data?.standards ?? [];

  return (
    <AppShell>
      <div className={`grid gap-5 lg:grid-cols-[18rem_1fr] ${PHONE_TAPS}`}>
        <aside className="grid content-start gap-4 text-sm" aria-label="Reports" data-help="rep-list">
          <Button type="button" size="sm" variant="secondary" className="justify-start" data-help="rep-new" onClick={() => newReport(ds?.id ?? EMPTY.dataset)}>
            <Plus className="size-4" aria-hidden /> New report
          </Button>
          {desk.isPending ? <ListSkeleton rows={6} label="Loading reports" /> : null}
          {!desk.isPending ? (
          <>
          <ReportSection title="My reports" count={mine.length} empty="No saved reports yet. Open a report and use Save.">
            {mine.map((r) => (
              <ReportRow key={r.id} label={r.name} active={loaded.id === r.id} onClick={() => openSaved(r)} />
            ))}
          </ReportSection>
          <ReportSection title="Shop reports" count={standards.length + shared.length} empty="No shop reports yet.">
            {standards.map((s) => (
              <ReportRow
                key={s.id}
                label={s.name}
                hint={s.description}
                active={loaded.standardId === s.id}
                badge="Standard"
                locked
                onClick={() => open(s.spec, { name: s.name, scope: "shop", canEdit: false, standardId: s.id })}
              />
            ))}
            {shared.map((r) => (
              <ReportRow key={r.id} label={r.name} sub={r.ownerName || undefined} active={loaded.id === r.id} onClick={() => openSaved(r)} />
            ))}
          </ReportSection>
          </>
          ) : null}
        </aside>

        <div className="grid min-w-0 content-start gap-4">
          {desk.isPending ? <DetailSkeleton label="Loading the report" /> : null}
          {desk.isError ? <p className="text-sm text-warn">{errText(desk.error, "Could not load reports.")}</p> : null}
          <form
            className="grid max-w-3xl content-start gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setNotice(null);
              run.mutate(specFromDraft(draft, ds));
            }}
          >
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-48 flex-1">
                <Label htmlFor="report-name">Report name</Label>
                <Input
                  id="report-name"
                  value={loaded.name}
                  readOnly={!editable && !!(loaded.id || isStandard)}
                  placeholder="Untitled report"
                  onChange={(e) => setLoaded((cur) => ({ ...cur, name: e.target.value }))}
                />
              </div>
              <span className="mb-3 inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-muted">
                {isStandard ? (
                  <>
                    <Lock className="size-3" aria-hidden /> Standard · Shop reports
                  </>
                ) : loaded.id ? (
                  loaded.scope === "shop" ? "Shop reports" : "My reports"
                ) : (
                  "Not saved"
                )}
              </span>
            </div>

            <ColumnsPanel
              datasets={datasets}
              ds={ds}
              grouped={grouped}
              onDataset={(id) => {
                if (id === draft.dataset) return;
                setDraft({ ...EMPTY, dataset: id });
                setResult(null);
              }}
              onAdd={addColumn}
            />

            <Label>{grouped ? "Group by" : "Columns in this report"}</Label>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                addColumn(e.dataTransfer.getData("text/plain"));
              }}
              className="min-h-12 rounded border border-dashed border-border-strong bg-surface px-2 py-2"
            >
              {(grouped ? draft.groupBy : draft.columns).length === 0 ? (
                <p className="text-xs text-muted">Drag columns here from the Columns panel, or double-click one.</p>
              ) : null}
              <ul className="flex flex-wrap gap-1">
                {(grouped ? draft.groupBy : draft.columns).map((key) => (
                  <li key={key}>
                    <button
                      type="button"
                      className="rounded bg-raised px-2 py-0.5 text-xs hover:bg-border"
                      onClick={() =>
                        grouped
                          ? set({ groupBy: draft.groupBy.filter((c) => c !== key) })
                          : set({ columns: draft.columns.filter((c) => c !== key) })
                      }
                    >
                      {colByKey.get(key)?.label ?? key} ×
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <label className="flex items-center gap-2 text-sm max-sm:min-h-10">
              <input
                type="checkbox"
                checked={grouped}
                onChange={(e) =>
                  e.target.checked
                    ? set({ groupBy: draft.columns.filter((k) => colByKey.get(k)?.type !== "number").slice(0, 3), sort: [] })
                    : set({ columns: draft.columns.length ? draft.columns : draft.groupBy, groupBy: [], sort: [] })
                }
              />
              Group rows (then add totals below)
            </label>

            <Aggregates draft={draft} ds={ds} set={set} />
            <Filters draft={draft} ds={ds} set={set} />

            {ds ? (
              <div className="grid grid-cols-2 gap-2 sm:max-w-md">
                <div>
                  <Label htmlFor="report-from">From ({colByKey.get(ds.dateColumn)?.label})</Label>
                  <Input id="report-from" type="date" value={draft.from} onChange={(e) => set({ from: e.target.value })} />
                </div>
                <div>
                  <Label htmlFor="report-to">To</Label>
                  <Input id="report-to" type="date" value={draft.to} onChange={(e) => set({ to: e.target.value })} />
                </div>
              </div>
            ) : null}

            <SortPicker draft={draft} outputKeys={outputKeys} labelOf={(k) => labelFor(k, colByKey)} set={set} />

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <Button type="submit" size="sm" data-help="rep-run" disabled={run.isPending || !hasOutput}>
                {run.isPending ? "Running" : "Run"}
              </Button>
              {editable || !loaded.id ? (
                isStandard ? null : (
                  <Button type="button" size="sm" variant="secondary" data-help="rep-save" disabled={busy || !hasOutput} onClick={saveInPlace}>
                    Save
                  </Button>
                )
              ) : null}
              {loaded.id || isStandard ? (
                <Button type="button" size="sm" variant="secondary" disabled={busy || !hasOutput} onClick={() => saveNew("user", true)}>
                  Save as…
                </Button>
              ) : null}
              {canManageShop && (!loaded.id || isStandard) ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy || !hasOutput} onClick={() => saveNew("shop", true)}>
                  <Share2 className="size-4" aria-hidden /> Save to Shop reports
                </Button>
              ) : null}
              {canManageShop && loaded.id && loaded.scope === "user" && loaded.canEdit ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => loaded.id && move.mutate({ data: { id: loaded.id, to: "shop" } })}>
                  <Share2 className="size-4" aria-hidden /> Share with shop
                </Button>
              ) : null}
              {canManageShop && loaded.id && loaded.scope === "shop" ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => loaded.id && move.mutate({ data: { id: loaded.id, to: "user" } })}>
                  Move to My reports
                </Button>
              ) : null}
              {loaded.id && loaded.canEdit ? (
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  className="ml-auto"
                  disabled={busy}
                  onClick={() => {
                    if (loaded.id && window.confirm(`Delete "${loaded.name}"?`)) remove.mutate({ data: { id: loaded.id } });
                  }}
                >
                  Delete
                </Button>
              ) : null}
            </div>
            {isStandard ? <p className="text-xs text-muted">Built-in report. Save as… keeps your own copy in My reports.</p> : null}
            {loaded.id && !loaded.canEdit ? <p className="text-xs text-muted">Shared report. Save as… keeps your own copy in My reports.</p> : null}
            {error ? <p className="text-sm text-warn">{error}</p> : null}
            {notice ? <p className="text-sm text-muted">{notice}</p> : null}
          </form>

          {result ? <ResultTable result={result} name={loaded.name || ds?.label || "report"} /> : null}
        </div>
      </div>
    </AppShell>
  );
}

function labelFor(key: string, cols: Map<string, ReportColumn | DatasetMeta["columns"][number]>) {
  const plain = cols.get(key);
  if (plain) return plain.label;
  const m = /^(sum|avg|count|min|max)_(.+)$/.exec(key);
  if (m) return `${m[1]} of ${cols.get(m[2])?.label ?? m[2]}`;
  return key;
}

function ReportSection({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="overflow-hidden rounded-md border border-border bg-surface">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 border-b border-border bg-raised px-3 py-2 text-left font-display text-xs font-semibold uppercase tracking-[0.12em] text-fg hover:bg-border/60"
        >
          <ChevronDown className={`size-3.5 text-muted transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden />
          <span>{title}</span>
          <span className="ml-auto rounded-full border border-border-strong bg-bg px-1.5 text-[10px] font-medium tabular-nums max-sm:text-xs tracking-normal text-muted">
            {count}
          </span>
        </button>
      </h2>
      {open ? (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5 p-1.5">
          {count === 0 ? <li className="px-3 py-2 text-xs italic text-subtle">{empty}</li> : children}
        </ul>
      ) : null}
    </section>
  );
}

function ReportRow({
  label,
  sub,
  hint,
  badge,
  locked,
  active,
  onClick,
}: {
  label: string;
  sub?: string;
  hint?: string;
  badge?: string;
  locked?: boolean;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        title={hint}
        aria-current={active ? "true" : undefined}
        onClick={onClick}
        className={`flex w-full items-center gap-2 rounded-sm border-l-2 py-1.5 pl-3 pr-2 text-left transition-colors ${
          active ? "border-primary bg-raised font-medium text-fg" : "border-transparent text-fg/90 hover:border-border-strong hover:bg-raised/70"
        }`}
      >
        {locked ? <Lock className="size-3 shrink-0 text-subtle" aria-label="Built-in" /> : <FileText className="size-3 shrink-0 text-subtle" aria-hidden />}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{label}</span>
          {sub ? <span className="block truncate text-[11px] text-muted">{sub}</span> : null}
        </span>
        {badge ? (
          <span className="shrink-0 rounded-xs border border-border-strong px-1 text-[9px] font-semibold uppercase tracking-wider text-muted">{badge}</span>
        ) : null}
      </button>
    </li>
  );
}

/** Builder tool: pick the data, then drag (or double-click) columns into the report. */
function ColumnsPanel({
  datasets,
  ds,
  grouped,
  onDataset,
  onAdd,
}: {
  datasets: DatasetMeta[];
  ds?: DatasetMeta;
  grouped: boolean;
  onDataset: (id: string) => void;
  onAdd: (key: string) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <fieldset className="rounded-md border border-border bg-surface" data-help="rep-columns">
      <legend className="sr-only">Columns</legend>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 font-display text-xs font-semibold uppercase tracking-[0.12em]"
        >
          <ChevronDown className={`size-3.5 text-muted transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden />
          Columns
        </button>
        <Label htmlFor="report-dataset" className="sr-only">Data</Label>
        <Select id="report-dataset" className="ml-auto h-8 w-56 text-xs" value={ds?.id ?? ""} onChange={(e) => onDataset(e.target.value)}>
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>{d.label}</option>
          ))}
        </Select>
      </div>
      {open && ds ? (
        <div className="grid gap-2 px-3 py-2">
          <p className="text-xs text-muted">{ds.note}</p>
          <ul className="flex flex-wrap gap-1">
            {ds.columns.map((col) => (
              <li
                key={col.key}
                draggable
                onDragStart={(e) => e.dataTransfer.setData("text/plain", col.key)}
                onDoubleClick={() => onAdd(col.key)}
                title={`Drag into the report${grouped ? " (adds a group)" : ""}, or double-click`}
                className="cursor-grab rounded border border-border bg-bg px-1.5 py-0.5 text-[11px] text-muted hover:border-border-strong hover:text-fg"
              >
                {col.label}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </fieldset>
  );
}

function Aggregates({ draft, ds, set }: { draft: Draft; ds?: DatasetMeta; set: (p: Partial<Draft>) => void }) {
  const cols = ds?.columns ?? [];
  const [column, setColumn] = useState("");
  const col = cols.find((c) => c.key === column);
  const fns = col ? aggFnsFor(col) : [];
  const [fn, setFn] = useState<AggFn>("sum");
  return (
    <fieldset className="grid gap-1">
      <Label>Totals / aggregates</Label>
      <ul className="flex flex-wrap gap-1">
        {draft.aggregates.map((a) => (
          <li key={aggAlias(a.fn, a.column)}>
            <button
              type="button"
              className="rounded bg-raised px-2 py-0.5 text-xs"
              onClick={() => set({ aggregates: draft.aggregates.filter((x) => x !== a), sort: draft.sort.filter((s) => s.column !== aggAlias(a.fn, a.column)) })}
            >
              {a.fn} of {cols.find((c) => c.key === a.column)?.label ?? a.column} ×
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Select className="h-9 w-40" value={fns.includes(fn) ? fn : (fns[0] ?? "count")} onChange={(e) => setFn(e.target.value as AggFn)}>
          {(fns.length ? fns : (["count"] as AggFn[])).map((f) => (
            <option key={f} value={f}>{f}</option>
          ))}
        </Select>
        <Select className="h-9 w-56" value={column} onChange={(e) => setColumn(e.target.value)}>
          <option value="">column…</option>
          {cols.map((c) => (
            <option key={c.key} value={c.key}>{c.label}</option>
          ))}
        </Select>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!col}
          onClick={() => {
            if (!col) return;
            const useFn = fns.includes(fn) ? fn : fns[0];
            if (draft.aggregates.some((a) => a.column === col.key && a.fn === useFn)) return;
            set({ aggregates: [...draft.aggregates, { column: col.key, fn: useFn }] });
          }}
        >
          Add
        </Button>
      </div>
      {draft.aggregates.length && !draft.groupBy.length ? (
        <p className="text-xs text-muted">No grouping: the report is one row of totals.</p>
      ) : null}
    </fieldset>
  );
}

function Filters({ draft, ds, set }: { draft: Draft; ds?: DatasetMeta; set: (p: Partial<Draft>) => void }) {
  const cols = ds?.columns ?? [];
  const update = (i: number, patch: Partial<FilterDraft>) =>
    set({ filters: draft.filters.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  return (
    <fieldset className="grid gap-1">
      <Label>Filters</Label>
      {draft.filters.map((f, i) => {
        const col = cols.find((c) => c.key === f.column);
        const type = col?.type ?? "text";
        const ops = OPS_BY_TYPE[type];
        const inputType = type === "number" ? "number" : type === "date" ? "date" : "text";
        return (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Select
              className="h-9 w-48"
              value={f.column}
              onChange={(e) => {
                const next = cols.find((c) => c.key === e.target.value);
                const nextOps = OPS_BY_TYPE[next?.type ?? "text"];
                update(i, { column: e.target.value, op: nextOps.includes(f.op) ? f.op : nextOps[0], value: next?.type === "boolean" ? "true" : "", value2: "" });
              }}
            >
              {cols.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </Select>
            <Select className="h-9 w-32" value={f.op} onChange={(e) => update(i, { op: e.target.value as FilterOp })}>
              {ops.map((op) => (
                <option key={op} value={op}>{OP_LABELS[op]}</option>
              ))}
            </Select>
            {type === "boolean" ? (
              <Select className="h-9 w-24" value={f.value || "true"} onChange={(e) => update(i, { value: e.target.value })}>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            ) : (
              <Input
                className="h-9 w-44"
                type={f.op === "in" ? "text" : inputType}
                placeholder={f.op === "in" ? "a, b, c" : ""}
                value={f.value}
                onChange={(e) => update(i, { value: e.target.value })}
              />
            )}
            {f.op === "between" ? (
              <Input className="h-9 w-44" type={inputType} value={f.value2} onChange={(e) => update(i, { value2: e.target.value })} />
            ) : null}
            <button type="button" className="text-xs text-muted hover:text-fg" onClick={() => set({ filters: draft.filters.filter((_, j) => j !== i) })}>
              remove
            </button>
          </div>
        );
      })}
      <div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-help="rep-filters"
          disabled={!cols.length}
          onClick={() => {
            const first = cols[0];
            if (!first) return;
            set({ filters: [...draft.filters, { column: first.key, op: OPS_BY_TYPE[first.type][0], value: "", value2: "" }] });
          }}
        >
          + Filter
        </Button>
      </div>
    </fieldset>
  );
}

function SortPicker({
  draft,
  outputKeys,
  labelOf,
  set,
}: {
  draft: Draft;
  outputKeys: string[];
  labelOf: (k: string) => string;
  set: (p: Partial<Draft>) => void;
}) {
  const first = draft.sort.find((s) => outputKeys.includes(s.column));
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div>
        <Label>Sort</Label>
        <Select
          className="h-9 w-56"
          value={first?.column ?? ""}
          onChange={(e) => set({ sort: e.target.value ? [{ column: e.target.value, dir: first?.dir ?? "asc" }] : [] })}
        >
          <option value="">default</option>
          {outputKeys.map((k) => (
            <option key={k} value={k}>{labelOf(k)}</option>
          ))}
        </Select>
      </div>
      <Select
        className="h-9 w-28"
        value={first?.dir ?? "asc"}
        disabled={!first}
        onChange={(e) => first && set({ sort: [{ column: first.column, dir: e.target.value as SortDir }] })}
      >
        <option value="asc">A → Z</option>
        <option value="desc">Z → A</option>
      </Select>
      <div>
        <Label htmlFor="report-limit">Max rows</Label>
        <Input
          id="report-limit"
          className="h-9 w-28"
          type="number"
          min={1}
          max={5000}
          value={draft.limit}
          onChange={(e) => set({ limit: Math.min(5000, Math.max(1, Number(e.target.value) || 1)) })}
        />
      </div>
    </div>
  );
}

function exportRows(result: ReportResult) {
  const head = result.columns.map((c) => c.label);
  const body = result.rows.map((r) =>
    result.columns.map((c) => {
      const v = r[c.key];
      if (v === null || v === undefined) return "";
      if (c.type === "number") return Number(v);
      if (c.type === "boolean") return v === true ? "Yes" : "No";
      if (c.key === "office_zone") return fmt(v, c);
      return String(v);
    }),
  );
  const hasTotals = result.columns.some((c) => c.total);
  const totals = hasTotals
    ? result.columns.map((c, i) => (c.total && result.totals[c.key] != null ? Number(result.totals[c.key]) : i === 0 ? "Total" : ""))
    : null;
  return { head, body, totals };
}

function fileBase(name: string) {
  return (name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "report").slice(0, 60);
}

function downloadCsv(result: ReportResult, name: string) {
  const { head, body, totals } = exportRows(result);
  const cell = (v: string | number) => {
    const s = String(v);
    // Quote, and neutralize spreadsheet formulas in text cells.
    const safe = typeof v === "string" && /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [head, ...body, ...(totals ? [totals] : [])].map((r) => r.map(cell).join(","));
  const blob = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${fileBase(name)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function downloadXlsx(result: ReportResult, name: string) {
  const XLSX = await loadWithTimeout(import("xlsx"), LAZY_LOAD_TIMEOUT_MS, "Excel export");
  const { head, body, totals } = exportRows(result);
  const sheet = XLSX.utils.aoa_to_sheet([head, ...body, ...(totals ? [totals] : [])]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Report");
  XLSX.writeFile(book, `${fileBase(name)}.xlsx`);
}

function ResultTable({ result, name }: { result: ReportResult; name: string }) {
  const [exportError, setExportError] = useState("");
  const columns = useMemo<ColumnDef<ReportResult["rows"][number]>[]>(
    () =>
      result.columns.map((c) => ({
        id: c.key,
        header: c.label,
        accessorFn: (row) => row[c.key],
        cell: (info) => fmt(info.getValue(), c),
      })),
    [result.columns],
  );
  const table = useReactTable({ data: result.rows, columns, getCoreRowModel: getCoreRowModel() });
  const hasTotals = result.columns.some((c) => c.total);
  return (
    <section className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">
          {result.rows.length.toLocaleString("en-US")} row{result.rows.length === 1 ? "" : "s"}
          {result.truncated ? ` shown (limit reached; totals cover all ${result.rowCount.toLocaleString("en-US")} matching records)` : ""}
        </span>
        <Button type="button" size="sm" variant="secondary" className="ml-auto" data-help="rep-export" disabled={!result.rows.length} onClick={() => downloadCsv(result, name)}>
          CSV
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!result.rows.length}
          onClick={() => {
            setExportError("");
            void downloadXlsx(result, name).catch((err: unknown) => {
              setExportError(err instanceof Error ? err.message : "Could not export Excel");
            });
          }}
        >
          Excel
        </Button>
      </div>
      {exportError ? (
        <p className="text-xs text-danger" role="alert">
          {exportError}{" "}
          <button type="button" className="underline" onClick={() => window.location.reload()}>
            Reload
          </button>
        </p>
      ) : null}
      <div className="max-w-full overflow-x-auto overscroll-x-contain rounded border border-border">
        <table className="w-full text-left text-xs max-sm:whitespace-nowrap">
          <thead className="bg-raised">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((h) => {
                  const col = result.columns.find((c) => c.key === h.id);
                  return (
                    <th key={h.id} className={`px-2 py-1 font-medium ${col?.type === "number" ? "text-right" : ""}`}>
                      {flexRender(h.column.columnDef.header, h.getContext())}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td className="px-2 py-2 text-muted" colSpan={result.columns.length}>No matching records.</td>
              </tr>
            ) : null}
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id} className="border-t border-border">
                {row.getVisibleCells().map((cell) => {
                  const col = result.columns.find((c) => c.key === cell.column.id);
                  return (
                    <td key={cell.id} className={`px-2 py-1 tabular-nums ${col?.type === "number" ? "text-right" : ""}`}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {hasTotals && result.rows.length ? (
            <tfoot className="border-t-2 border-border bg-raised font-semibold">
              <tr>
                {result.columns.map((c, i) => (
                  <td key={c.key} className={`px-2 py-1 tabular-nums ${c.type === "number" ? "text-right" : ""}`}>
                    {c.total ? fmt(result.totals[c.key], c) : i === 0 ? "Total" : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </section>
  );
}
