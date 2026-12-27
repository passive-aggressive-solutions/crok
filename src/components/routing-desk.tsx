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
import {
  copyRoutingTemplateFile,
  deleteRoutingTemplatesFile,
  importRoutingTemplatesFile,
  listRoutingTemplatesFile,
  listWorkOrderStepsFile,
  readRoutingTemplateFile,
  saveRoutingTemplateFile,
  setWorkOrderStepStatusFile,
} from "@/lib/manufacturing/api";
import { isModuleNotFound } from "@/lib/module-gate";
import {
  ROUTING_DISCIPLINES,
  routingFolders,
  routingMenu,
  stepMark,
  type RoutingDiscipline,
} from "@/lib/manufacturing/routing-core";
import { buildFolderTree } from "@/lib/ui/tree";

type TemplateRow = { id: number; discipline: string; name: string; stepCount: number };
type OrderPick = { id: number; number: string | null; title: string; discipline: string };
type StepDraft = { title: string; detail: string };

const STATUS = [
  { id: "open", label: "Open" },
  { id: "in_progress", label: "In progress" },
  { id: "done", label: "Done" },
  { id: "hold", label: "Hold" },
] as const;

export function RoutingDesk({
  level,
  orders,
}: {
  level: "view" | "edit" | "admin";
  orders: OrderPick[];
}) {
  const query = useQueryClient();
  const templates = useQuery({ queryKey: ["routing-templates"], queryFn: () => listRoutingTemplatesFile() });
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [editor, setEditor] = useState<{ id: number | null; discipline: RoutingDiscipline; x: number; y: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [removeOne, setRemoveOne] = useState<TemplateRow | null>(null);
  const [removeDiscipline, setRemoveDiscipline] = useState<string | null>(null);
  const [note, setNote] = useState("");

  if (templates.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!templates.data || isModuleNotFound(templates.data)) return <p className="text-sm text-muted">Not found</p>;
  const rows = templates.data;
  const tree = buildFolderTree(routingFolders(), rows, { folderId: (row) => row.discipline, keepEmpty: true });
  const refresh = () => query.invalidateQueries({ queryKey: ["routing-templates"] });
  const canEdit = level === "edit" || level === "admin";

  const openMenu = (point: MenuPoint, row: TemplateRow | null, discipline: string | null) => {
    const items: ContextMenuItem[] = routingMenu(level, row ? "leaf" : "folder").map((item) => ({
      id: item.id,
      label: item.label,
      separator: item.separator,
      onSelect: () => {
        if (item.id === "open" && row) setEditor({ id: row.id, discipline: row.discipline as RoutingDiscipline, x: point.clientX, y: point.clientY });
        if (item.id === "new" && discipline && (ROUTING_DISCIPLINES as readonly string[]).includes(discipline)) {
          setEditor({ id: null, discipline: discipline as RoutingDiscipline, x: point.clientX, y: point.clientY });
        }
        if (item.id === "import") setImporting(true);
        if (item.id === "delete" && row) setRemoveOne(row);
        if (item.id === "delete-all") setRemoveDiscipline(discipline);
      },
    }));
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };

  return (
    <div data-testid="routing-editor">
      <Tree
        label="Routing templates"
        testId="routing-tree"
        roots={tree.roots}
        loose={tree.loose}
        leafId={(row) => String(row.id)}
        leafLabel={(row) => row.name}
        empty="No routing templates yet."
        folderMoreTestId="routing-folder-more"
        leafMoreTestId="routing-template-more"
        onFolderMenu={(point, folder) => openMenu(point, null, folder.id)}
        onLeafMenu={(point, row) => openMenu(point, row, row.discipline)}
        onActivateLeaf={(row) => setEditor({ id: row.id, discipline: row.discipline as RoutingDiscipline, x: 24, y: 80 })}
        renderLeaf={(row) => (
          <>
            <span className="w-fit font-display text-sm font-semibold tracking-tight">{row.name}</span>
            <span className="text-xs text-muted">{row.stepCount} steps</span>
          </>
        )}
      />
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="routing-menu" onClose={() => setMenu(null)} /> : null}
      {editor ? (
        <TemplateEditor
          id={editor.id}
          discipline={editor.discipline}
          x={editor.x}
          y={editor.y}
          canEdit={canEdit}
          orders={orders}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            setNote("");
            await refresh();
          }}
          onNote={setNote}
        />
      ) : null}
      {importing ? (
        <ImportTemplates
          onClose={() => setImporting(false)}
          onSaved={async () => {
            setImporting(false);
            await refresh();
          }}
        />
      ) : null}
      {removeOne ? (
        <Dialog label="Delete template" onClose={() => setRemoveOne(null)}>
          <p>Delete {removeOne.name}?</p>
          <Button
            type="button"
            className="w-fit"
            onClick={() => {
              void deleteRoutingTemplatesFile({ data: { ids: [removeOne.id], bulk: false } }).then((result) => {
                if (isModuleNotFound(result)) setNote("Not found");
                setRemoveOne(null);
                return refresh();
              });
            }}
          >
            Delete
          </Button>
        </Dialog>
      ) : null}
      {removeDiscipline ? (
        <Dialog label="Delete templates" onClose={() => setRemoveDiscipline(null)}>
          <p>Delete the templates in this folder.</p>
          <StepUpButton
            label="Delete templates"
            action="manufacture.routing-delete"
            scope="routing-templates"
            idPrefix="routing-delete"
            onGranted={(grantId) => {
              const ids = rows.filter((row) => removeDiscipline === "all" || row.discipline === removeDiscipline).map((row) => row.id);
              if (!ids.length) {
                setRemoveDiscipline(null);
                return;
              }
              void deleteRoutingTemplatesFile({ data: { ids, bulk: true, grantId } }).then((result) => {
                if (isModuleNotFound(result)) setNote("Not found");
                setRemoveDiscipline(null);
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
  discipline,
  x,
  y,
  canEdit,
  orders,
  onClose,
  onSaved,
  onNote,
}: {
  id: number | null;
  discipline: RoutingDiscipline;
  x: number;
  y: number;
  canEdit: boolean;
  orders: OrderPick[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const existing = useQuery({
    queryKey: ["routing-template", id],
    queryFn: () => readRoutingTemplateFile({ data: { id: id! } }),
    enabled: id != null,
  });
  if (id != null && existing.isPending) {
    return (
      <Popover wide x={x} y={y} label="Routing template" onClose={onClose}>
        <p>Loading</p>
      </Popover>
    );
  }
  const loaded = existing.data && !isModuleNotFound(existing.data) ? existing.data : null;
  if (id != null && !loaded) {
    return (
      <Popover wide x={x} y={y} label="Routing template" onClose={onClose}>
        <p>Not found</p>
      </Popover>
    );
  }
  return (
    <TemplateForm
      id={id}
      discipline={discipline}
      x={x}
      y={y}
      canEdit={canEdit}
      orders={orders}
      loaded={loaded}
      onClose={onClose}
      onSaved={onSaved}
      onNote={onNote}
    />
  );
}

function TemplateForm({
  id,
  discipline,
  x,
  y,
  canEdit,
  orders,
  loaded,
  onClose,
  onSaved,
  onNote,
}: {
  id: number | null;
  discipline: RoutingDiscipline;
  x: number;
  y: number;
  canEdit: boolean;
  orders: OrderPick[];
  loaded: { template: { name: string }; steps: { title: string; detail: string }[] } | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [name, setName] = useState(loaded?.template.name ?? "");
  const [steps, setSteps] = useState<StepDraft[]>(loaded?.steps.map((step) => ({ title: step.title, detail: step.detail })) ?? [{ title: "", detail: "" }]);
  const [workOrderId, setWorkOrderId] = useState("");
  const [error, setError] = useState("");
  const baselineName = loaded?.template.name ?? "";
  const baselineSteps = JSON.stringify(loaded?.steps.map((step) => ({ title: step.title, detail: step.detail })) ?? [{ title: "", detail: "" }]);
  const dirty = name !== baselineName || JSON.stringify(steps) !== baselineSteps;
  const matches = orders.filter((order) => order.discipline === discipline);
  return (
    <Popover wide x={x} y={y} label={id ? "Routing template" : "New template"} onClose={onClose}>
      <h2 className="font-display text-base font-semibold tracking-tight">{discipline}</h2>
      <Label className="w-fit">Name
        <Input className="w-72" value={name} disabled={!canEdit} onChange={(event) => setName(event.target.value)} />
      </Label>
      {steps.map((step, index) => (
        <Label key={index} className="w-fit">
          Step {index + 1}
          <Input
            className="w-72"
            value={step.title}
            disabled={!canEdit}
            placeholder="Title"
            onChange={(event) => setSteps((current) => current.map((row, at) => at === index ? { ...row, title: event.target.value } : row))}
          />
        </Label>
      ))}
      {canEdit ? (
        <Button type="button" variant="secondary" className="w-fit" onClick={() => setSteps((current) => [...current, { title: "", detail: "" }])}>
          Add step
        </Button>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {canEdit ? (
        <StickySaveBar
          home="local"
          edge="inline"
          shortcut={false}
          warn={false}
          dirty={dirty}
          valid={name.trim().length > 0 && steps.some((step) => step.title.trim())}
          error={error || null}
          onSave={() => {
            void saveRoutingTemplateFile({
              data: { id, discipline, name, steps: steps.filter((step) => step.title.trim()) },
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
      {id && canEdit ? (
        <Label className="w-fit">Copy onto
          <Select className="w-72" value={workOrderId} onChange={(event) => setWorkOrderId(event.target.value)}>
            <option value="">Work order</option>
            {matches.map((order) => (
              <option key={order.id} value={String(order.id)}>{order.number || "Draft"} · {order.title}</option>
            ))}
          </Select>
        </Label>
      ) : null}
      {id && canEdit && workOrderId ? (
        <Button
          type="button"
          className="w-fit"
          onClick={() => {
            void copyRoutingTemplateFile({ data: { workOrderId: Number(workOrderId), templateId: id } }).then((result) => {
              if (isModuleNotFound(result)) onNote("Not found");
              else onNote("Copied onto the work order.");
              onClose();
            }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not copy"));
          }}
        >
          Copy
        </Button>
      ) : null}
      <Button type="button" variant="secondary" className="w-fit" onClick={onClose}>Close</Button>
    </Popover>
  );
}

function ImportTemplates({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }) {
  const [text, setText] = useState("mechanical | Panel build | Mount the backplate | Square the tub");
  const [error, setError] = useState("");
  return (
    <Dialog label="Import templates" onClose={onClose}>
      <p>One step per line: discipline | name | step | detail.</p>
      <Textarea className="w-72" rows={4} value={text} onChange={(event) => setText(event.target.value)} />
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <StepUpButton
        label="Import templates"
        action="manufacture.routing-import"
        scope="routing-import"
        idPrefix="routing-import"
        ready={text.trim().length > 0}
        onGranted={(grantId) => {
          void importRoutingTemplatesFile({ data: { text, grantId } }).then(async (result) => {
            if (isModuleNotFound(result)) {
              setError("Not found");
              return;
            }
            await onSaved();
          }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not import"));
        }}
      />
    </Dialog>
  );
}

export function WorkOrderRouting({
  workOrderId,
  discipline,
  canEdit,
  onPrint,
}: {
  workOrderId: number;
  discipline: string;
  canEdit: boolean;
  onPrint: () => void;
}) {
  const query = useQueryClient();
  const steps = useQuery({
    queryKey: ["work-order-steps", workOrderId],
    queryFn: () => listWorkOrderStepsFile({ data: { workOrderId } }),
  });
  const templates = useQuery({ queryKey: ["routing-templates"], queryFn: () => listRoutingTemplatesFile() });
  const [templateId, setTemplateId] = useState("");
  const [error, setError] = useState("");
  if (steps.isLoading) return <p>Loading</p>;
  if (!steps.data || isModuleNotFound(steps.data)) return <p>Not found</p>;
  const choices = !templates.data || isModuleNotFound(templates.data)
    ? []
    : templates.data.filter((row) => row.discipline === discipline);
  return (
    <div data-testid="work-order-routing">
      {steps.data.length ? steps.data.map((step) => {
        const mark = stepMark(step.status);
        return (
          <div key={step.id} className="flex flex-wrap items-center gap-2">
            <StatusDot tone={mark.tone} label={mark.label} />
            <span className="w-fit">{step.stepNo}. {step.title}</span>
            {canEdit ? (
              <Select
                className="w-fit"
                value={step.status}
                aria-label={`Status for ${step.title}`}
                onChange={(event) => {
                  void setWorkOrderStepStatusFile({ data: { stepId: step.id, status: event.target.value as "open" | "in_progress" | "done" | "hold" } })
                    .then(() => query.invalidateQueries({ queryKey: ["work-order-steps", workOrderId] }))
                    .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save"));
                }}
              >
                {STATUS.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
              </Select>
            ) : (
              <span>{mark.label}</span>
            )}
          </div>
        );
      }) : <p>No steps yet.</p>}
      {canEdit ? (
        <Label className="w-fit">Template
          <Select className="w-72" value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
            <option value="">Copy a template</option>
            {choices.map((row) => <option key={row.id} value={String(row.id)}>{row.name}</option>)}
          </Select>
        </Label>
      ) : null}
      {canEdit && templateId ? (
        <Button
          type="button"
          className="w-fit"
          onClick={() => {
            void copyRoutingTemplateFile({ data: { workOrderId, templateId: Number(templateId) } }).then((result) => {
              if (isModuleNotFound(result)) {
                setError("Not found");
                return;
              }
              setTemplateId("");
              return query.invalidateQueries({ queryKey: ["work-order-steps", workOrderId] });
            }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not copy"));
          }}
        >
          Copy
        </Button>
      ) : null}
      <Button type="button" variant="secondary" className="w-fit" data-testid="traveler-open" onClick={onPrint}>Print traveler</Button>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  );
}
