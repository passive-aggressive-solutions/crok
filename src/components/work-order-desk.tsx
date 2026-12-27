import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DeskHelpButton } from "@/components/crok-helper";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog, Popover } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { StatusDot } from "@/components/ui/status-dot";
import { Tree } from "@/components/ui/tree";
import {
  createWorkOrderFile,
  createWorkOrderShellFile,
  listWorkOrderShellsFile,
  readWorkOrderDeskFile,
  saveWorkOrderSettingsFile,
  searchWorkOrderJobsFile,
  readWorkOrderDueFile,
  setWorkOrderDueFile,
  updateWorkOrderDetailsFile,
  workOrderActionFile,
} from "@/lib/manufacturing/api";
import { isModuleNotFound } from "@/lib/module-gate";
import { workOrderActionAllowed, workOrderFolders, workOrderStatusMark } from "@/lib/manufacturing/work-order-core";
import type { WorkOrderJobOption, WorkOrderRow, WorkOrderShellOption } from "@/lib/manufacturing/work-orders";
import { buildFolderTree } from "@/lib/ui/tree";
import { SendToManufacturing, WorkOrderBomPanel } from "@/components/work-order-bom";
import { QcDesk, WorkOrderQc } from "@/components/qc-desk";
import { RoutingDesk, WorkOrderRouting } from "@/components/routing-desk";
import { TravelerPrint } from "@/components/traveler-print";
import { UlDesk, UlGateNote } from "@/components/ul-desk";
import { MfgEventList } from "@/components/mfg-notices";
import { cn } from "@/lib/cn";

type Desk = {
  level: "view" | "edit" | "admin";
  orders: WorkOrderRow[];
  disciplines: { code: string; label: string }[];
  releaseApproval: boolean;
  releaseThreshold: number | null;
  prefixes: { ul: string; general: string };
};

function DueField({ id }: { id: number }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["wo-due", id], queryFn: () => readWorkOrderDueFile({ data: { id } }) });
  const loaded = q.data && !isModuleNotFound(q.data) ? (q.data.dueOn ?? "") : "";
  const [draft, setDraft] = useState<string | null>(null);
  if (!q.data || isModuleNotFound(q.data)) return null;
  const value = draft ?? loaded;
  return (
    <Label className="w-fit">
      Due
      <Input
        className="w-36"
        type="date"
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          void setWorkOrderDueFile({ data: { id, dueOn: next || null } }).then((result) => {
            if (isModuleNotFound(result)) return;
            setDraft(null);
            void qc.invalidateQueries({ queryKey: ["wo-due", id] });
          });
        }}
      />
    </Label>
  );
}

function money(value: number | null): string {
  if (value == null) return "";
  return String(value);
}

export function WorkOrderDesk() {
  const query = useQueryClient();
  const desk = useQuery({ queryKey: ["work-orders"], queryFn: () => readWorkOrderDeskFile() });
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [focus, setFocus] = useState<{ x: number; y: number; order: WorkOrderRow; tab?: "order" | "bom" | "short" | "pick" | "route" | "qc" } | null>(null);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState("");
  const [page, setPage] = useState<"floor" | "routing" | "ul" | "quality" | "events">("floor");
  const [travelerId, setTravelerId] = useState<number | null>(null);

  useEffect(() => {
    if (!desk.data || isModuleNotFound(desk.data)) return;
    const params = new URLSearchParams(window.location.search);
    const wo = Number(params.get("wo"));
    const tab = params.get("tab");
    if (!wo) return;
    const order = (desk.data as Desk).orders.find((row) => row.id === wo);
    if (!order) return;
    const next = tab === "pick" || tab === "bom" || tab === "short" || tab === "route" || tab === "qc" || tab === "order" ? tab : "pick";
    setFocus({ x: 32, y: 96, order, tab: next });
  }, [desk.data]);

  if (desk.isLoading) return <p className="p-4 text-sm text-muted">Loading</p>;
  if (!desk.data || isModuleNotFound(desk.data)) return <p className="p-4 text-sm text-muted">Not found</p>;
  if (travelerId != null) return <TravelerPrint workOrderId={travelerId} onClose={() => setTravelerId(null)} />;
  const view = desk.data as Desk;
  const tree = workOrderFolders(view.orders);
  const built = buildFolderTree(
    tree.folders,
    view.orders,
    { folderId: (order) => tree.folderId(order), keepEmpty: true },
  );

  const refresh = () => query.invalidateQueries({ queryKey: ["work-orders"] });

  const run = async (id: number, action: "release" | "start" | "qc" | "complete" | "close" | "hold" | "resume" | "set-type", woType?: "ul" | "general") => {
    const result = await workOrderActionFile({ data: { id, action, woType } });
    if (isModuleNotFound(result)) {
      setNote("Not found");
      return;
    }
    setNote("pending" in result && result.pending ? "Release is waiting on approval." : "");
    setFocus(null);
    await refresh();
  };

  const openMenu = (point: MenuPoint, order: WorkOrderRow | null) => {
    const items: ContextMenuItem[] = [];
    const add = (id: string, label: string, onSelect: () => void, action: "open" | "new" | "settings" | "release" | "start" | "qc" | "complete" | "close" | "hold" | "resume") => {
      if (!workOrderActionAllowed(view.level, action)) return;
      items.push({ id, label, onSelect });
    };
    if (!order) {
      add("new", "New work order", () => setCreating(true), "new");
      add("send", "Send to manufacturing", () => setSending(true), "new");
      add("settings", "Release approval", () => setSettings(true), "settings");
    } else {
      add("open", "Open", () => setFocus({ x: point.clientX, y: point.clientY, order, tab: "order" }), "open");
      if (order.status === "draft" || order.status === "planning") add("release", "Release", () => void run(order.id, "release"), "release");
      if (order.status === "released") add("start", "Start", () => void run(order.id, "start"), "start");
      if (order.status === "in_progress") add("qc", "Send to QC", () => void run(order.id, "qc"), "qc");
      if (order.status === "qc") add("complete", "Complete", () => void run(order.id, "complete"), "complete");
      if (order.status === "complete") add("close", "Close", () => void run(order.id, "close"), "close");
      if (order.status !== "hold" && order.status !== "closed" && order.status !== "shipped") add("hold", "Hold", () => void run(order.id, "hold"), "hold");
      if (order.status === "hold") add("resume", "Resume", () => void run(order.id, "resume"), "resume");
    }
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="font-display text-lg font-semibold tracking-tight">Manufacture</h1>
        <DeskHelpButton testId="manufacture-help" />
        {workOrderActionAllowed(view.level, "new") ? (
          <SendToManufacturing open={sending} onOpen={() => setSending(true)} onClose={() => setSending(false)} />
        ) : null}
      </div>
      <div role="tablist" aria-label="Manufacture" data-help="manufacture-tabs" className="flex shrink-0 items-end gap-1 flex-wrap">
        <button type="button" role="tab" aria-selected={page === "floor"} className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium", page === "floor" ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setPage("floor")}>
          Floor
        </button>
        <button type="button" role="tab" aria-selected={page === "routing"} data-help="manufacture-routing" data-testid="manufacture-routing-tab" className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium", page === "routing" ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setPage("routing")}>
          Routing
        </button>
        <button type="button" role="tab" aria-selected={page === "ul"} data-help="manufacture-ul" data-testid="manufacture-ul-tab" className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium", page === "ul" ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setPage("ul")}>
          UL
        </button>
        <button type="button" role="tab" aria-selected={page === "quality"} data-help="manufacture-quality" data-testid="manufacture-quality-tab" className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium", page === "quality" ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setPage("quality")}>
          Quality
        </button>
        <button type="button" role="tab" aria-selected={page === "events"} data-help="mfg-events-tab" data-testid="mfg-events-tab" className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium", page === "events" ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setPage("events")}>
          Events
        </button>
      </div>
      {page === "events" ? <MfgEventList level={view.level} /> : null}
      {page === "ul" ? <UlDesk level={view.level} /> : null}
      {page === "quality" ? (
        <QcDesk
          level={view.level}
          orders={view.orders.map((order) => ({ id: order.id, number: order.number, title: order.title }))}
        />
      ) : null}
      {page === "routing" ? (
        <RoutingDesk
          level={view.level}
          orders={view.orders.map((order) => ({ id: order.id, number: order.number, title: order.title, discipline: order.discipline }))}
        />
      ) : null}
      <div data-help="manufacture-tree" data-testid="manufacture-desk" className={page === "floor" ? undefined : "hidden"}>
        <Tree
          label="Work orders"
          testId="manufacture-tree"
          roots={built.roots}
          loose={built.loose}
          leafId={(row) => String(row.id)}
          leafLabel={(row) => row.number || row.title}
          empty="No work orders yet."
          folderMoreTestId="manufacture-folder-more"
          leafMoreTestId="manufacture-order-more"
          onFolderMenu={(point) => openMenu(point, null)}
          onLeafMenu={(point, row) => openMenu(point, row)}
          onActivateLeaf={(row) => setFocus({ x: 24, y: 80, order: row })}
          renderLeaf={(row) => {
            const mark = workOrderStatusMark(row.status);
            return (
              <>
                <span className="w-fit font-display text-sm font-semibold tracking-tight">{row.number || "Draft"}</span>
                <span className="min-w-0 flex-1 truncate">{row.title}</span>
                <StatusDot tone={mark.tone} label={mark.label} />
                <span className="w-fit text-sm">{mark.label}</span>
              </>
            );
          }}
        />
      </div>
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="manufacture-menu" onClose={() => setMenu(null)} /> : null}
      {focus ? (
        <WorkOrderDetail
          order={focus.order}
          x={focus.x}
          y={focus.y}
          initialTab={focus.tab ?? "order"}
          canEdit={view.level === "edit" || view.level === "admin"}
          onPrint={() => setTravelerId(focus.order.id)}
          onClose={() => setFocus(null)}
          onType={(woType) => void run(focus.order.id, "set-type", woType)}
          onSaved={async (order) => {
            setFocus((current) => (current ? { ...current, order } : current));
            await refresh();
          }}
        />
      ) : null}
      {creating ? <NewWorkOrder disciplines={view.disciplines} onClose={() => setCreating(false)} onSaved={refresh} /> : null}
      {settings ? (
        <ReleaseSettings
          approval={view.releaseApproval}
          threshold={view.releaseThreshold}
          prefixes={view.prefixes}
          onClose={() => setSettings(false)}
          onSaved={refresh}
        />
      ) : null}
    </div>
  );
}

function NewWorkOrder({
  disciplines,
  onClose,
  onSaved,
}: {
  disciplines: { code: string; label: string }[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [woType, setType] = useState<"ul" | "general">("general");
  const [discipline, setDiscipline] = useState(disciplines[0]?.code ?? "other");
  const [kind, setKind] = useState<"job" | "stock">("job");
  const [job, setJob] = useState<WorkOrderJobOption | null>(null);
  const [shell, setShell] = useState<{ id: number; kind: "shell" | "wo" } | null>(null);
  const [error, setError] = useState("");
  return (
    <Dialog label="New work order" onClose={onClose}>
      <Label className="w-fit">Title <Input className="w-72" value={title} onChange={(event) => setTitle(event.target.value)} /></Label>
      <Label className="w-fit">Type
        <Select className="w-36" value={woType} onChange={(event) => setType(event.target.value === "ul" ? "ul" : "general")}>
          <option value="general">General</option>
          <option value="ul">UL</option>
        </Select>
      </Label>
      <Label className="w-fit">Discipline
        <Select className="w-36" value={discipline} onChange={(event) => setDiscipline(event.target.value)}>
          {disciplines.map((row) => <option key={row.code} value={row.code}>{row.label}</option>)}
        </Select>
      </Label>
      <Label className="w-fit">Kind
        <Select className="w-36" value={kind} onChange={(event) => {
          setKind(event.target.value === "stock" ? "stock" : "job");
          setJob(null);
          setShell(null);
        }}>
          <option value="job">Job</option>
          <option value="stock">Stock</option>
        </Select>
      </Label>
      {kind === "job" ? <JobPicker value={job} onChange={(next) => { setJob(next); setShell(null); }} /> : null}
      {kind === "job" && job ? <ShellPicker fieldJobId={job.id} value={shell} onChange={setShell} /> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <Button
        type="button"
        className="w-fit"
        onClick={() => {
          if (kind === "job" && !job) {
            setError("Pick a job.");
            return;
          }
          void createWorkOrderFile({
            data: {
              title,
              woType,
              discipline,
              kind,
              fieldJobId: kind === "job" ? job!.id : null,
              shellId: shell?.kind === "shell" ? shell.id : null,
              parentWoId: shell?.kind === "wo" ? shell.id : null,
            },
          }).then(async (result) => {
            if (isModuleNotFound(result)) {
              setError("Not found");
              return;
            }
            await onSaved();
            onClose();
          }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save"));
        }}
      >
        Create
      </Button>
    </Dialog>
  );
}

function WorkOrderDetail({
  order,
  x,
  y,
  canEdit,
  onPrint,
  onClose,
  onType,
  onSaved,
  initialTab,
}: {
  order: WorkOrderRow;
  x: number;
  y: number;
  canEdit: boolean;
  onPrint: () => void;
  onClose: () => void;
  onType: (woType: "ul" | "general") => void;
  onSaved: (order: WorkOrderRow) => Promise<void>;
  initialTab: "order" | "bom" | "short" | "pick" | "route" | "qc";
}) {
  const [tab, setTab] = useState<"order" | "bom" | "short" | "pick" | "route" | "qc">(initialTab);
  const [amount, setAmount] = useState(money(order.amount));
  const [shell, setShell] = useState<{ id: number; kind: "shell" | "wo" } | null>(
    order.shellId ? { id: order.shellId, kind: "shell" } : order.parentWoId ? { id: order.parentWoId, kind: "wo" } : null,
  );
  const [error, setError] = useState("");
  const dirty = amount !== money(order.amount) || (shell?.kind === "shell" ? shell.id : null) !== order.shellId || (shell?.kind === "wo" ? shell.id : null) !== order.parentWoId;
  return (
    <Popover wide x={x} y={y} label={order.title} onClose={onClose}>
      <div role="tablist" aria-label="Work order" className="flex flex-wrap gap-1">
        {(["order", "bom", "short", "pick", "route", "qc"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            data-help={id === "bom" ? "manufacture-bom" : id === "qc" ? "manufacture-qc" : undefined}
            className={cn("h-8 w-fit rounded-sm border px-2 text-xs", tab === id ? "border-border bg-surface" : "border-transparent text-muted")}
            onClick={() => setTab(id)}
          >
            {id === "order" ? "Order" : id === "bom" ? "BOM" : id === "short" ? "Shortage" : id === "pick" ? "Pick" : id === "qc" ? "QC" : "Routing"}
          </button>
        ))}
      </div>
      {tab === "order" ? (
        <>
          <h2 className="font-display text-base font-semibold tracking-tight">{order.number || "Number assigned at release"}</h2>
          <p>{order.title}</p>
          <p className="flex w-fit items-center gap-2 text-muted">
            <StatusDot tone={workOrderStatusMark(order.status).tone} label={workOrderStatusMark(order.status).label} />
            <span>{order.woType === "ul" ? "UL" : "General"} · {order.discipline} · {workOrderStatusMark(order.status).label}</span>
          </p>
          <p className="text-muted">{order.fieldJobId == null ? (order.kind === "planning" ? "Planning, no job yet" : "Stock") : order.jobLabel}</p>
          {order.shellLabel && order.shellLabel !== "No shell" ? <p className="text-muted">{order.shellLabel}</p> : null}
          {order.approvalStatus === "pending" ? <p>Release is waiting on approval.</p> : null}
          {order.woType === "ul" ? <UlGateNote workOrderId={order.id} /> : null}
          {!order.typeLocked && canEdit ? (
            <div className="flex gap-2">
              <Button type="button" variant="secondary" className="w-fit" onClick={() => onType("ul")}>UL</Button>
              <Button type="button" variant="secondary" className="w-fit" onClick={() => onType("general")}>General</Button>
            </div>
          ) : null}
          {canEdit ? (
            <>
              <Label className="w-fit">Amount <Input className="w-28" value={amount} onChange={(event) => setAmount(event.target.value)} /></Label>
              <DueField id={order.id} />
              {order.fieldJobId ? <ShellPicker fieldJobId={order.fieldJobId} value={shell} onChange={setShell} /> : null}
              {error ? <p className="text-sm text-danger">{error}</p> : null}
              <Button
                type="button"
                className="w-fit"
                disabled={!dirty}
                onClick={() => {
                  void updateWorkOrderDetailsFile({
                    data: {
                      id: order.id,
                      amount: amount.trim() ? Number(amount) : null,
                      shellId: shell?.kind === "shell" ? shell.id : null,
                      parentWoId: shell?.kind === "wo" ? shell.id : null,
                    },
                  }).then(async (result) => {
                    if (isModuleNotFound(result)) {
                      setError("Not found");
                      return;
                    }
                    await onSaved(result as WorkOrderRow);
                  }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save"));
                }}
              >
                Save
              </Button>
            </>
          ) : null}
        </>
      ) : tab === "qc" ? (
        <WorkOrderQc workOrderId={order.id} canEdit={canEdit} />
      ) : tab === "route" ? (
        <WorkOrderRouting workOrderId={order.id} discipline={order.discipline} canEdit={canEdit} onPrint={onPrint} />
      ) : (
        <WorkOrderBomPanel
          workOrderId={order.id}
          projectId={order.projectId}
          canEdit={canEdit}
          mode={tab === "short" ? "short" : "bom"}
          workOrderLabel={order.number || order.title}
          jobLabel={order.fieldJobId == null ? "Stock" : order.jobLabel}
        />
      )}
      <Button type="button" className="w-fit" onClick={onClose}>Close</Button>
    </Popover>
  );
}

function JobPicker({ value, onChange }: { value: WorkOrderJobOption | null; onChange: (job: WorkOrderJobOption | null) => void }) {
  const [query, setQuery] = useState(value ? `${value.number} ${value.name}`.trim() : "");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const found = useQuery({
    queryKey: ["work-order-jobs", query],
    queryFn: () => searchWorkOrderJobsFile({ data: { q: query } }),
    enabled: open,
  });
  useEffect(() => {
    function onDoc(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);
  const rows = !found.data || isModuleNotFound(found.data) ? [] : found.data;
  return (
    <div ref={box} className="relative w-fit" data-testid="work-order-job-picker">
      <Label className="w-fit">Job
        <Input
          className="w-72"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          value={value ? `${value.number} ${value.name}`.trim() : query}
          placeholder="Search by number or name"
          onChange={(event) => {
            onChange(null);
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
        />
      </Label>
      {open ? (
        <ul className="absolute z-10 mt-1 max-h-48 w-56 overflow-auto rounded-sm border border-border bg-surface text-sm">
          {rows.map((job) => (
            <li key={job.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left hover:bg-raised"
                onClick={() => {
                  onChange(job);
                  setQuery(`${job.number} ${job.name}`.trim());
                  setOpen(false);
                }}
              >
                <span className="truncate"><span className="text-sm">{job.number}</span> {job.name}</span>
              </button>
            </li>
          ))}
          {query.trim() && found.isSuccess && !rows.length ? <li className="px-2 py-1.5 text-xs text-muted">No jobs match.</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

function ShellPicker({
  fieldJobId,
  value,
  onChange,
}: {
  fieldJobId: number;
  value: { id: number; kind: "shell" | "wo" } | null;
  onChange: (value: { id: number; kind: "shell" | "wo" } | null) => void;
}) {
  const query = useQueryClient();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const shells = useQuery({
    queryKey: ["work-order-shells", fieldJobId],
    queryFn: () => listWorkOrderShellsFile({ data: { fieldJobId } }),
  });
  const rows = !shells.data || isModuleNotFound(shells.data) ? [] : shells.data;
  const selected = value ? rows.find((row) => row.id === value.id && row.kind === value.kind) : null;
  const shown = selected?.name ?? typed;
  const matches = rows.filter((row) => !typed.trim() || row.name.toLowerCase().includes(typed.trim().toLowerCase()));
  const canCreate = Boolean(typed.trim()) && !rows.some((row) => row.kind === "shell" && row.name.toLowerCase() === typed.trim().toLowerCase());
  useEffect(() => {
    function onDoc(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);
  return (
    <div ref={box} className="relative w-fit" data-testid="work-order-shell-picker">
      <Label className="w-fit">Shell
        <Input
          className="w-72"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          value={open ? typed : shown}
          placeholder="Pick a shell or parent, or type a new name"
          onChange={(event) => {
            setTyped(event.target.value);
            onChange(null);
            setOpen(true);
          }}
          onFocus={() => {
            setTyped(selected?.name ?? "");
            setOpen(true);
          }}
        />
      </Label>
      {open ? (
        <ul className="absolute z-10 mt-1 max-h-48 w-56 overflow-auto rounded-sm border border-border bg-surface text-sm">
          <li>
            <button type="button" className="flex w-full px-2 py-1.5 text-left text-muted hover:bg-raised" onClick={() => { onChange(null); setTyped(""); setOpen(false); }}>
              None
            </button>
          </li>
          {matches.map((row) => (
            <li key={`${row.kind}:${row.id}`}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left hover:bg-raised"
                onClick={() => {
                  onChange({ id: row.id, kind: row.kind });
                  setTyped(row.name);
                  setOpen(false);
                }}
              >
                <span className="truncate">{row.name}</span>
                <span className="shrink-0 text-xs text-muted">{row.kind === "wo" ? "Work order" : "Shell"}</span>
              </button>
            </li>
          ))}
          {canCreate ? (
            <li>
              <button
                type="button"
                className="flex w-full px-2 py-1.5 text-left hover:bg-raised"
                onClick={() => {
                  setError("");
                  void createWorkOrderShellFile({ data: { fieldJobId, name: typed } }).then(async (result) => {
                    if (isModuleNotFound(result)) {
                      setError("Not found");
                      return;
                    }
                    const created = result as WorkOrderShellOption;
                    await query.invalidateQueries({ queryKey: ["work-order-shells", fieldJobId] });
                    onChange({ id: created.id, kind: "shell" });
                    setTyped(created.name);
                    setOpen(false);
                  }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not create"));
                }}
              >
                Create shell “{typed.trim()}”
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  );
}

function ReleaseSettings({
  approval,
  threshold,
  prefixes,
  onClose,
  onSaved,
}: {
  approval: boolean;
  threshold: number | null;
  prefixes: { ul: string; general: string };
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [on, setOn] = useState(approval);
  const [amount, setAmount] = useState(money(threshold));
  const [ulPrefix, setUlPrefix] = useState(prefixes.ul);
  const [generalPrefix, setGeneralPrefix] = useState(prefixes.general);
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const dirty = on !== approval || amount !== money(threshold) || ulPrefix !== prefixes.ul || generalPrefix !== prefixes.general || code.trim() !== "" || label.trim() !== "";
  return (
    <Dialog label="Release approval" onClose={onClose}>
      <label className="flex w-fit items-center gap-2">
        <input type="checkbox" checked={on} onChange={(event) => setOn(event.target.checked)} />
        Require approval to release
      </label>
      <Label className="w-fit">Dollar threshold <Input className="w-28" value={amount} onChange={(event) => setAmount(event.target.value)} /></Label>
      <p className="text-xs text-muted">Blank waits on every release once approval is on. A number waits only at or above it.</p>
      <Label className="w-fit">UL prefix <Input className="w-24" value={ulPrefix} onChange={(event) => setUlPrefix(event.target.value)} /></Label>
      <Label className="w-fit">General prefix <Input className="w-24" value={generalPrefix} onChange={(event) => setGeneralPrefix(event.target.value)} /></Label>
      <Label className="w-fit">Discipline code <Input className="w-28" value={code} onChange={(event) => setCode(event.target.value)} /></Label>
      <Label className="w-fit">Discipline name <Input className="w-48" value={label} onChange={(event) => setLabel(event.target.value)} /></Label>
      <Button
        type="button"
        className="w-fit"
        disabled={!dirty}
        onClick={() => {
          void saveWorkOrderSettingsFile({
            data: {
              releaseApproval: on,
              releaseThreshold: amount.trim() ? Number(amount) : null,
              disciplineCode: code,
              disciplineLabel: label,
              ulPrefix,
              generalPrefix,
            },
          }).then(async () => {
            await onSaved();
            onClose();
          });
        }}
      >
        Save
      </Button>
    </Dialog>
  );
}
