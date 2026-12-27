import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog, Popover } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { StepUpButton } from "@/components/step-up-button";
import { StatusDot } from "@/components/ui/status-dot";
import { Tree } from "@/components/ui/tree";
import { formatDeviceDateTime } from "@/lib/clock-time";
import {
  addNcrVisitFile,
  addQcCheckFileFile,
  askNcrCloseFile,
  attachQcTemplateFile,
  deleteNcrsFile,
  deleteQcTemplatesFile,
  importNcrsFile,
  importQcTemplatesFile,
  listNcrsFile,
  listQcCheckFilesFile,
  listQcTemplatesFile,
  listWorkOrderChecksFile,
  listWorkOrderStepsFile,
  raiseNcrFile,
  readNcrFile,
  readQcTemplateFile,
  recordQcCheckFile,
  saveQcTemplateFile,
  setNcrDispositionFile,
} from "@/lib/manufacturing/api";
import { isModuleNotFound } from "@/lib/module-gate";
import {
  NCR_DISPOSITIONS,
  QC_FILE_BYTES,
  dispositionMark,
  ncrFolders,
  ncrMenu,
  ncrStatusMark,
  qcFolders,
  qcResultMark,
  qcTemplateMenu,
  type NcrDisposition,
  type QcKind,
} from "@/lib/manufacturing/qc-core";
import { buildFolderTree } from "@/lib/ui/tree";
import { cn } from "@/lib/cn";

type TemplateRow = {
  id: number;
  name: string;
  kind: QcKind;
  itemCount: number;
  requiredForUl: boolean;
  requireUlInspector: boolean;
};
type NcrListRow = {
  id: number;
  number: string;
  title: string;
  status: string;
  disposition: string | null;
  approvalStatus: string;
};
type CheckRow = {
  id: number;
  label: string;
  result: string;
  notes: string;
  inspector: string;
  inspectedAt: string | null;
  required: boolean;
  fileCount: number;
  routingStepId: number | null;
};
type OrderPick = { id: number; number: string | null; title: string };

export function QcDesk({ level, orders }: { level: "view" | "edit" | "admin"; orders: OrderPick[] }) {
  const [page, setPage] = useState<"templates" | "ncr">("templates");
  return (
    <div data-testid="qc-desk">
      <div role="tablist" aria-label="Quality" className="mb-2 flex flex-wrap gap-1">
        <button type="button" role="tab" aria-selected={page === "templates"} data-testid="qc-templates-tab" className={cn("h-8 w-fit rounded-sm border px-2 text-xs", page === "templates" ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setPage("templates")}>
          Templates
        </button>
        <button type="button" role="tab" aria-selected={page === "ncr"} data-testid="qc-ncr-tab" className={cn("h-8 w-fit rounded-sm border px-2 text-xs", page === "ncr" ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setPage("ncr")}>
          NCR
        </button>
      </div>
      {page === "templates" ? <TemplateTree level={level} /> : <NcrTree level={level} orders={orders} />}
    </div>
  );
}

function TemplateTree({ level }: { level: "view" | "edit" | "admin" }) {
  const query = useQueryClient();
  const templates = useQuery({ queryKey: ["qc-templates"], queryFn: () => listQcTemplatesFile() });
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [editor, setEditor] = useState<{ id: number | null; kind: QcKind; x: number; y: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [removeOne, setRemoveOne] = useState<TemplateRow | null>(null);
  const [removeFolder, setRemoveFolder] = useState<string | null>(null);
  const [note, setNote] = useState("");
  if (templates.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!templates.data || isModuleNotFound(templates.data)) return <p className="text-sm text-muted">Not found</p>;
  const rows = templates.data;
  const tree = buildFolderTree(qcFolders(), rows, { folderId: (row) => row.kind, keepEmpty: true });
  const refresh = () => query.invalidateQueries({ queryKey: ["qc-templates"] });
  const openMenu = (point: MenuPoint, row: TemplateRow | null, folder: string | null) => {
    const items: ContextMenuItem[] = qcTemplateMenu(level, row ? "leaf" : "folder").map((item) => ({
      id: item.id,
      label: item.label,
      separator: item.separator,
      onSelect: () => {
        if (item.id === "open" && row) setEditor({ id: row.id, kind: row.kind, x: point.clientX, y: point.clientY });
        if (item.id === "new" && folder) setEditor({ id: null, kind: folder === "ul_508a" ? "ul_508a" : "general", x: point.clientX, y: point.clientY });
        if (item.id === "import") setImporting(true);
        if (item.id === "delete" && row) setRemoveOne(row);
        if (item.id === "delete-all") setRemoveFolder(folder);
      },
    }));
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };
  return (
    <div data-testid="qc-templates">
      <Tree
        label="QC templates"
        testId="qc-template-tree"
        roots={tree.roots}
        loose={tree.loose}
        leafId={(row) => String(row.id)}
        leafLabel={(row) => row.name}
        empty="No QC templates yet."
        folderMoreTestId="qc-folder-more"
        leafMoreTestId="qc-template-more"
        onFolderMenu={(point, folder) => openMenu(point, null, folder.id)}
        onLeafMenu={(point, row) => openMenu(point, row, row.kind)}
        onActivateLeaf={(row) => setEditor({ id: row.id, kind: row.kind, x: 24, y: 80 })}
        renderLeaf={(row) => (
          <>
            <span className="w-fit font-display text-sm font-semibold tracking-tight">{row.name}</span>
            <span className="text-xs text-muted">{row.itemCount} checks</span>
            {row.requiredForUl ? <StatusDot tone="info" label="Required on UL" /> : null}
          </>
        )}
      />
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="qc-template-menu" onClose={() => setMenu(null)} /> : null}
      {editor ? (
        <TemplateEditor
          id={editor.id}
          kind={editor.kind}
          x={editor.x}
          y={editor.y}
          canEdit={level === "edit" || level === "admin"}
          onClose={() => setEditor(null)}
          onSaved={refresh}
        />
      ) : null}
      {importing ? (
        <ImportBox
          label="Import templates"
          action="manufacture.qc-import"
          scope="qc-import"
          hint="template|Name|general|no|no then item|Label"
          onClose={() => setImporting(false)}
          onGranted={(grantId, text) => importQcTemplatesFile({ data: { text, grantId } }).then((result) => {
            if (isModuleNotFound(result)) setNote("Not found");
            setImporting(false);
            return refresh();
          })}
        />
      ) : null}
      {removeOne ? (
        <Dialog label="Delete template" onClose={() => setRemoveOne(null)}>
          <p>Delete {removeOne.name}?</p>
          <Button type="button" className="w-fit" onClick={() => {
            void deleteQcTemplatesFile({ data: { ids: [removeOne.id], bulk: false } }).then((result) => {
              if (isModuleNotFound(result)) setNote("Not found");
              setRemoveOne(null);
              return refresh();
            });
          }}>Delete</Button>
        </Dialog>
      ) : null}
      {removeFolder ? (
        <Dialog label="Delete templates" onClose={() => setRemoveFolder(null)}>
          <p>Delete the templates in this folder.</p>
          <StepUpButton
            label="Delete templates"
            action="manufacture.qc-delete"
            scope="qc-templates"
            idPrefix="qc-delete"
            onGranted={(grantId) => {
              const ids = rows.filter((row) => removeFolder === "all" || row.kind === removeFolder).map((row) => row.id);
              if (!ids.length) {
                setRemoveFolder(null);
                return;
              }
              void deleteQcTemplatesFile({ data: { ids, bulk: true, grantId } }).then((result) => {
                if (isModuleNotFound(result)) setNote("Not found");
                setRemoveFolder(null);
                return refresh();
              });
            }}
          />
        </Dialog>
      ) : null}
    </div>
  );
}

function TemplateEditor({
  id,
  kind,
  x,
  y,
  canEdit,
  onClose,
  onSaved,
}: {
  id: number | null;
  kind: QcKind;
  x: number;
  y: number;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const existing = useQuery({
    queryKey: ["qc-template", id],
    queryFn: () => readQcTemplateFile({ data: { id: id! } }),
    enabled: id != null,
  });
  if (id != null && existing.isPending) {
    return <Popover wide x={x} y={y} label="QC template" onClose={onClose}><p>Loading</p></Popover>;
  }
  const loaded = existing.data && !isModuleNotFound(existing.data) ? existing.data : null;
  if (id != null && !loaded) return <Popover wide x={x} y={y} label="QC template" onClose={onClose}><p>Not found</p></Popover>;
  return <TemplateForm id={id} kind={loaded?.template.kind ?? kind} x={x} y={y} canEdit={canEdit} loaded={loaded} onClose={onClose} onSaved={onSaved} />;
}

function TemplateForm({
  id,
  kind,
  x,
  y,
  canEdit,
  loaded,
  onClose,
  onSaved,
}: {
  id: number | null;
  kind: QcKind;
  x: number;
  y: number;
  canEdit: boolean;
  loaded: { template: { name: string; notes: string; requiredForUl: boolean; requireUlInspector: boolean }; items: { label: string; detail: string; required: boolean }[] } | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(loaded?.template.name ?? "");
  const [notes, setNotes] = useState(loaded?.template.notes ?? "");
  const [requiredForUl, setRequiredForUl] = useState(kind === "ul_508a" || loaded?.template.requiredForUl === true);
  const [requireUlInspector, setRequireUlInspector] = useState(kind === "ul_508a" || loaded?.template.requireUlInspector === true);
  const [items, setItems] = useState(loaded?.items.map((item) => item.label) ?? [""]);
  const [error, setError] = useState("");
  const baseline = JSON.stringify({
    name: loaded?.template.name ?? "",
    notes: loaded?.template.notes ?? "",
    requiredForUl: kind === "ul_508a" || loaded?.template.requiredForUl === true,
    requireUlInspector: kind === "ul_508a" || loaded?.template.requireUlInspector === true,
    items: loaded?.items.map((item) => item.label) ?? [""],
  });
  const dirty = JSON.stringify({ name, notes, requiredForUl, requireUlInspector, items }) !== baseline;
  return (
    <Popover wide x={x} y={y} label={id ? "QC template" : "New template"} onClose={onClose}>
      <div data-testid="qc-template-editor">
        <h2 className="font-display text-base font-semibold tracking-tight">{kind === "ul_508a" ? "UL 508A" : "General"}</h2>
        <Label className="w-fit">Name
          <Input className="w-72" value={name} disabled={!canEdit} onChange={(event) => setName(event.target.value)} />
        </Label>
        <Label className="w-fit">Notes
          <Input className="w-72" value={notes} disabled={!canEdit} onChange={(event) => setNotes(event.target.value)} />
        </Label>
        {kind === "general" ? (
          <>
            <label className="flex w-fit items-center gap-2 text-sm">
              <input type="checkbox" checked={requiredForUl} disabled={!canEdit} onChange={(event) => setRequiredForUl(event.target.checked)} />
              Required on a UL work order
            </label>
            <label className="flex w-fit items-center gap-2 text-sm">
              <input type="checkbox" checked={requireUlInspector} disabled={!canEdit} onChange={(event) => setRequireUlInspector(event.target.checked)} />
              UL-authorized inspector
            </label>
          </>
        ) : (
          <p className="text-sm text-muted">Required on a UL work order. The inspector is UL-authorized.</p>
        )}
        {items.map((label, index) => (
          <Label key={index} className="w-fit">
            Check {index + 1}
            <Input className="w-72" value={label} disabled={!canEdit} onChange={(event) => setItems((current) => current.map((row, at) => at === index ? event.target.value : row))} />
          </Label>
        ))}
        {canEdit ? (
          <Button type="button" variant="secondary" className="w-fit" onClick={() => setItems((current) => [...current, ""])}>Add check</Button>
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        {canEdit ? (
          <StickySaveBar
            home="local"
            edge="inline"
            shortcut={false}
            warn={false}
            dirty={dirty}
            valid={name.trim().length > 0 && items.some((label) => label.trim())}
            error={error || null}
            onSave={() => {
              void saveQcTemplateFile({
                data: {
                  id,
                  name,
                  kind,
                  notes,
                  requiredForUl: kind === "ul_508a" ? true : requiredForUl,
                  requireUlInspector: kind === "ul_508a" ? true : requireUlInspector,
                  items: items.filter((label) => label.trim()).map((label) => ({ label, required: true })),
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
          />
        ) : null}
        <Button type="button" className="w-fit" onClick={onClose}>Close</Button>
      </div>
    </Popover>
  );
}

function NcrTree({ level, orders }: { level: "view" | "edit" | "admin"; orders: OrderPick[] }) {
  const query = useQueryClient();
  const listed = useQuery({ queryKey: ["ncrs"], queryFn: () => listNcrsFile() });
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [editor, setEditor] = useState<{ id: number | null; x: number; y: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [removeOne, setRemoveOne] = useState<NcrListRow | null>(null);
  const [removeFolder, setRemoveFolder] = useState<string | null>(null);
  const [note, setNote] = useState("");
  if (listed.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!listed.data || isModuleNotFound(listed.data)) return <p className="text-sm text-muted">Not found</p>;
  const rows = listed.data;
  const tree = buildFolderTree(ncrFolders(), rows, { folderId: (row) => row.status, keepEmpty: true });
  const refresh = () => query.invalidateQueries({ queryKey: ["ncrs"] });
  const openMenu = (point: MenuPoint, row: NcrListRow | null, folder: string | null) => {
    const items: ContextMenuItem[] = ncrMenu(level, row ? "leaf" : "folder").map((item) => ({
      id: item.id,
      label: item.label,
      separator: item.separator,
      onSelect: () => {
        if (item.id === "open" && row) setEditor({ id: row.id, x: point.clientX, y: point.clientY });
        if (item.id === "new") setEditor({ id: null, x: point.clientX, y: point.clientY });
        if (item.id === "import") setImporting(true);
        if (item.id === "delete" && row) setRemoveOne(row);
        if (item.id === "delete-all") setRemoveFolder(folder);
      },
    }));
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };
  return (
    <div data-testid="ncr-tree">
      <Tree
        label="Nonconformance reports"
        testId="ncr-rows"
        roots={tree.roots}
        loose={tree.loose}
        leafId={(row) => String(row.id)}
        leafLabel={(row) => `${row.number} ${row.title}`}
        empty="No reports yet."
        folderMoreTestId="ncr-folder-more"
        leafMoreTestId="ncr-more"
        onFolderMenu={(point, folder) => openMenu(point, null, folder.id)}
        onLeafMenu={(point, row) => openMenu(point, row, row.status)}
        onActivateLeaf={(row) => setEditor({ id: row.id, x: 24, y: 80 })}
        renderLeaf={(row) => {
          const mark = ncrStatusMark(row.status);
          const disp = dispositionMark(row.disposition);
          return (
            <>
              <span className="w-fit font-display text-sm font-semibold tracking-tight">{row.number || "NCR"}</span>
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              <StatusDot tone={mark.tone} label={mark.label} />
              <span className="text-xs">{mark.label}</span>
              {row.disposition ? (
                <>
                  <StatusDot tone={disp.tone} label={disp.label} />
                  <span className="text-xs">{disp.label}</span>
                </>
              ) : null}
            </>
          );
        }}
      />
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="ncr-menu" onClose={() => setMenu(null)} /> : null}
      {editor ? (
        <NcrEditor
          id={editor.id}
          x={editor.x}
          y={editor.y}
          canEdit={level === "edit" || level === "admin"}
          orders={orders}
          onClose={() => setEditor(null)}
          onSaved={refresh}
        />
      ) : null}
      {importing ? (
        <ImportBox
          label="Import NCRs"
          action="manufacture.ncr-import"
          scope="ncr-import"
          hint="Title | what happened | rework"
          onClose={() => setImporting(false)}
          onGranted={(grantId, text) => importNcrsFile({ data: { text, grantId } }).then((result) => {
            if (isModuleNotFound(result)) setNote("Not found");
            setImporting(false);
            return refresh();
          })}
        />
      ) : null}
      {removeOne ? (
        <Dialog label="Delete report" onClose={() => setRemoveOne(null)}>
          <p>Delete {removeOne.number || removeOne.title}?</p>
          <Button type="button" className="w-fit" onClick={() => {
            void deleteNcrsFile({ data: { ids: [removeOne.id], bulk: false } }).then(() => {
              setRemoveOne(null);
              return refresh();
            });
          }}>Delete</Button>
        </Dialog>
      ) : null}
      {removeFolder ? (
        <Dialog label="Delete reports" onClose={() => setRemoveFolder(null)}>
          <p>Delete the open reports in this folder. A closed report stays.</p>
          <StepUpButton
            label="Delete NCRs"
            action="manufacture.ncr-delete"
            scope="ncrs"
            idPrefix="ncr-delete"
            onGranted={(grantId) => {
              const ids = rows.filter((row) => row.status !== "closed" && (removeFolder === "all" || row.status === removeFolder)).map((row) => row.id);
              if (!ids.length) {
                setRemoveFolder(null);
                return;
              }
              void deleteNcrsFile({ data: { ids, bulk: true, grantId } }).then(() => {
                setRemoveFolder(null);
                return refresh();
              });
            }}
          />
        </Dialog>
      ) : null}
    </div>
  );
}

function NcrEditor({
  id,
  x,
  y,
  canEdit,
  orders,
  onClose,
  onSaved,
}: {
  id: number | null;
  x: number;
  y: number;
  canEdit: boolean;
  orders: OrderPick[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const existing = useQuery({
    queryKey: ["ncr", id],
    queryFn: () => readNcrFile({ data: { id: id! } }),
    enabled: id != null,
  });
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [workOrderId, setWorkOrderId] = useState("");
  const [disposition, setDisposition] = useState<NcrDisposition>("rework");
  const [dispNote, setDispNote] = useState("");
  const [visit, setVisit] = useState("");
  const [closeNote, setCloseNote] = useState("");
  const [error, setError] = useState("");
  if (id != null && existing.isPending) return <Popover wide x={x} y={y} label="Nonconformance" onClose={onClose}><p>Loading</p></Popover>;
  const loaded = existing.data && !isModuleNotFound(existing.data) ? existing.data : null;
  if (id != null && !loaded) return <Popover wide x={x} y={y} label="Nonconformance" onClose={onClose}><p>Not found</p></Popover>;
  const ncr = loaded?.ncr;
  const mark = ncr ? ncrStatusMark(ncr.status) : null;
  return (
    <Popover wide x={x} y={y} label={ncr ? ncr.number || "Nonconformance" : "New NCR"} onClose={onClose}>
      <div data-testid="ncr-editor">
        <h2 className="font-display text-base font-semibold tracking-tight">{ncr?.number || "New NCR"}</h2>
        {mark ? (
          <p className="flex w-fit items-center gap-2">
            <StatusDot tone={mark.tone} label={mark.label} />
            <span>{mark.label}</span>
            {ncr?.approvalStatus === "pending" ? <span className="text-xs text-muted">Waiting on approval</span> : null}
          </p>
        ) : null}
        {ncr ? <p>{ncr.title}</p> : (
          <>
            <Label className="w-fit">Title
              <Input className="w-72" value={title} onChange={(event) => setTitle(event.target.value)} />
            </Label>
            <Label className="w-fit">What happened
              <Textarea className="w-72" value={description} onChange={(event) => setDescription(event.target.value)} />
            </Label>
            <Label className="w-fit">Work order
              <Select className="w-72" value={workOrderId} onChange={(event) => setWorkOrderId(event.target.value)}>
                <option value="">None</option>
                {orders.map((order) => (
                  <option key={order.id} value={String(order.id)}>{order.number || "Draft"} · {order.title}</option>
                ))}
              </Select>
            </Label>
          </>
        )}
        {ncr ? <p className="text-sm text-muted">{ncr.description}</p> : null}
        {ncr?.disposition ? (
          <p className="flex w-fit items-center gap-2 text-sm">
            <StatusDot tone={dispositionMark(ncr.disposition).tone} label={dispositionMark(ncr.disposition).label} />
            <span>{dispositionMark(ncr.disposition).label}</span>
            <span className="text-muted">{ncr.dispositionNote}</span>
          </p>
        ) : null}
        {loaded?.visits.map((row) => (
          <p key={row.id} className="text-sm">
            {row.note}
            {row.visitedAt ? <span className="text-muted"> · {formatDeviceDateTime(new Date(row.visitedAt))}</span> : null}
          </p>
        ))}
        {canEdit && !ncr ? (
          <Button type="button" className="w-fit" onClick={() => {
            void raiseNcrFile({
              data: { title, description, workOrderId: workOrderId ? Number(workOrderId) : null, qcCheckId: null },
            }).then(async (result) => {
              if (isModuleNotFound(result)) setError("Not found");
              else {
                await onSaved();
                onClose();
              }
            }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not raise"));
          }}>Raise</Button>
        ) : null}
        {canEdit && ncr && ncr.status !== "closed" ? (
          <>
            <Label className="w-fit">Disposition
              <Select className="w-36" value={disposition} onChange={(event) => setDisposition(event.target.value as NcrDisposition)}>
                {NCR_DISPOSITIONS.map((value) => (
                  <option key={value} value={value}>{dispositionMark(value).label}</option>
                ))}
              </Select>
            </Label>
            <Label className="w-fit">Disposition note
              <Input className="w-72" value={dispNote} onChange={(event) => setDispNote(event.target.value)} />
            </Label>
            <Button type="button" variant="secondary" className="w-fit" onClick={() => {
              void setNcrDispositionFile({ data: { id: ncr.id, disposition, note: dispNote } }).then(async (result) => {
                if (isModuleNotFound(result)) setError("Not found");
                setDispNote("");
                await onSaved();
                await existing.refetch();
              }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save"));
            }}>Save disposition</Button>
            <Label className="w-fit">Follow-up visit
              <Input className="w-72" value={visit} onChange={(event) => setVisit(event.target.value)} />
            </Label>
            <Button type="button" variant="secondary" className="w-fit" onClick={() => {
              void addNcrVisitFile({ data: { id: ncr.id, note: visit } }).then(async (result) => {
                if (isModuleNotFound(result)) setError("Not found");
                setVisit("");
                await existing.refetch();
              }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save"));
            }}>Add visit</Button>
            {ncr.status === "dispositioned" ? (
              <>
                <Label className="w-fit">Close-out note
                  <Input className="w-72" value={closeNote} onChange={(event) => setCloseNote(event.target.value)} />
                </Label>
                <Button type="button" className="w-fit" onClick={() => {
                  void askNcrCloseFile({ data: { id: ncr.id, note: closeNote } }).then(async (result) => {
                    if (isModuleNotFound(result)) setError("Not found");
                    await onSaved();
                    await existing.refetch();
                  }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not close"));
                }}>Ask for sign-off</Button>
              </>
            ) : null}
          </>
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Button type="button" className="w-fit" onClick={onClose}>Close</Button>
      </div>
    </Popover>
  );
}

function ImportBox({
  label,
  action,
  scope,
  hint,
  onClose,
  onGranted,
}: {
  label: string;
  action: "manufacture.qc-import" | "manufacture.ncr-import";
  scope: string;
  hint: string;
  onClose: () => void;
  onGranted: (grantId: string, text: string) => Promise<unknown>;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  return (
    <Dialog label={label} onClose={onClose}>
      <p className="text-sm text-muted">{hint}</p>
      <Textarea className="w-72" value={text} onChange={(event) => setText(event.target.value)} />
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <StepUpButton
        label={label}
        action={action}
        scope={scope}
        idPrefix={scope}
        onGranted={(grantId) => {
          void onGranted(grantId, text).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not import"));
        }}
      />
    </Dialog>
  );
}

export function WorkOrderQc({
  workOrderId,
  canEdit,
}: {
  workOrderId: number;
  canEdit: boolean;
}) {
  const query = useQueryClient();
  const checks = useQuery({ queryKey: ["wo-qc", workOrderId], queryFn: () => listWorkOrderChecksFile({ data: { workOrderId } }) });
  const templates = useQuery({ queryKey: ["qc-templates"], queryFn: () => listQcTemplatesFile(), enabled: canEdit });
  const steps = useQuery({ queryKey: ["wo-steps", workOrderId], queryFn: () => listWorkOrderStepsFile({ data: { workOrderId } }), enabled: canEdit });
  const [templateId, setTemplateId] = useState("");
  const [stepId, setStepId] = useState("");
  const [recording, setRecording] = useState<CheckRow | null>(null);
  const [error, setError] = useState("");
  if (checks.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!checks.data || isModuleNotFound(checks.data)) return <p className="text-sm text-muted">Not found</p>;
  const rows = checks.data;
  const refresh = () => query.invalidateQueries({ queryKey: ["wo-qc", workOrderId] });
  return (
    <div data-testid="wo-qc-checks" className="grid gap-2">
      {rows.map((row) => {
        const mark = qcResultMark(row.result);
        return (
          <div key={row.id} className="flex w-fit flex-wrap items-center gap-2">
            <StatusDot tone={mark.tone} label={mark.label} />
            <span className="text-xs">{mark.label}</span>
            <span>{row.label}</span>
            {row.inspectedAt ? <span className="text-xs text-muted">{formatDeviceDateTime(new Date(row.inspectedAt))}</span> : null}
            {row.fileCount ? <span className="text-xs text-muted">{row.fileCount} files</span> : null}
            {canEdit && row.result === "pending" ? (
              <Button type="button" variant="secondary" className="w-fit" onClick={() => setRecording(row)}>Record</Button>
            ) : null}
            {canEdit && row.result === "fail" ? (
              <Button type="button" variant="secondary" className="w-fit" onClick={() => {
                void raiseNcrFile({ data: { title: row.label, description: row.notes, workOrderId, qcCheckId: row.id } }).then((result) => {
                  if (isModuleNotFound(result)) setError("Not found");
                  else setError("Nonconformance raised.");
                }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not raise"));
              }}>Raise NCR</Button>
            ) : null}
          </div>
        );
      })}
      {!rows.length ? <p className="text-sm text-muted">No checks on this work order yet.</p> : null}
      {canEdit && templates.data && !isModuleNotFound(templates.data) ? (
        <div className="flex flex-wrap items-end gap-2">
          <Label className="w-fit">Template
            <Select className="w-72" value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
              <option value="">Choose</option>
              {templates.data.map((row) => (
                <option key={row.id} value={String(row.id)}>{row.name}</option>
              ))}
            </Select>
          </Label>
          <Label className="w-fit">Routing step
            <Select className="w-72" value={stepId} onChange={(event) => setStepId(event.target.value)}>
              <option value="">Whole order</option>
              {steps.data && !isModuleNotFound(steps.data) ? steps.data.map((step) => (
                <option key={step.id} value={String(step.id)}>{step.stepNo}. {step.title}</option>
              )) : null}
            </Select>
          </Label>
          <Button type="button" className="w-fit" disabled={!templateId} onClick={() => {
            void attachQcTemplateFile({
              data: { workOrderId, templateId: Number(templateId), routingStepId: stepId ? Number(stepId) : null },
            }).then((result) => {
              if (isModuleNotFound(result)) setError("Not found");
              return refresh();
            }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not attach"));
          }}>Attach</Button>
        </div>
      ) : null}
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      {recording ? (
        <RecordCheck
          check={recording}
          onClose={() => setRecording(null)}
          onSaved={async () => {
            setRecording(null);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function RecordCheck({ check, onClose, onSaved }: { check: CheckRow; onClose: () => void; onSaved: () => Promise<void> }) {
  const files = useQuery({ queryKey: ["qc-files", check.id], queryFn: () => listQcCheckFilesFile({ data: { checkId: check.id } }) });
  const [result, setResult] = useState<"pass" | "fail" | "na">("pass");
  const [notes, setNotes] = useState(check.notes);
  const [error, setError] = useState("");
  const dirty = check.result === "pending" || notes !== check.notes || result !== "pass";
  return (
    <Dialog label="Record check" onClose={onClose}>
      <div data-testid="qc-record">
        <p className="font-medium">{check.label}</p>
        <Label className="w-fit">Result
          <Select className="w-36" value={result} onChange={(event) => setResult(event.target.value as "pass" | "fail" | "na")}>
            <option value="pass">Pass</option>
            <option value="fail">Fail</option>
            <option value="na">N/A</option>
          </Select>
        </Label>
        <Label className="w-fit">Notes
          <Input className="w-72" value={notes} onChange={(event) => setNotes(event.target.value)} />
        </Label>
        {files.data && !isModuleNotFound(files.data) ? files.data.map((file) => (
          <p key={file.id} className="text-xs text-muted">{file.filename}</p>
        )) : null}
        <Label className="w-fit">Photo or file
          <Input className="w-fit" type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.docx" onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            if (file.size > QC_FILE_BYTES) {
              setError("That file is over 8 MB.");
              return;
            }
            const reader = new FileReader();
            reader.onload = () => {
              const raw = String(reader.result ?? "");
              const bytes = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
              void addQcCheckFileFile({ data: { checkId: check.id, filename: file.name, bytes } }).then((saved) => {
                if (isModuleNotFound(saved)) setError("Not found");
                else return files.refetch();
              }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not attach"));
            };
            reader.readAsDataURL(file);
          }} />
        </Label>
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <StickySaveBar
          home="local"
          edge="inline"
          shortcut={false}
          warn={false}
          dirty={dirty}
          valid
          error={error || null}
          onSave={() => {
            void recordQcCheckFile({ data: { checkId: check.id, result, notes } }).then(async (saved) => {
              if (isModuleNotFound(saved)) {
                setError("Not found");
                return;
              }
              await onSaved();
            }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save"));
          }}
        />
      </div>
    </Dialog>
  );
}
