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
  deleteUlLabelsFile,
  importUlLabelsFile,
  issueUlLabelFile,
  readSccrFile,
  readUlDeskFile,
  readUlGateFile,
  receiveUlLabelsFile,
  saveSccrFile,
  saveUlComponentFile,
  saveUlProgramFile,
  setUlAuthorizedFile,
  setWorkOrderProgramFile,
  signUlCheckFile,
  voidUlLabelsFile,
} from "@/lib/manufacturing/api";
import { isModuleNotFound } from "@/lib/module-gate";
import {
  approvalMark,
  formatKa,
  labelMark,
  parseKa,
  sccrMethodNote,
  ulLabelMenu,
  ulPeopleMenu,
  ulProgramMenu,
} from "@/lib/manufacturing/ul-core";
import { buildFolderTree } from "@/lib/ui/tree";
import { cn } from "@/lib/cn";
import { SccrPrint } from "@/components/sccr-print";

type Program = { id: number; code: string; name: string; active: boolean; notes: string };
type ComponentRow = {
  id: number;
  programId: number;
  partNumber: string;
  description: string;
  manufacturer: string;
  fileRef: string;
  listingRef: string;
  status: string;
  notes: string;
};
type LabelRow = {
  id: number;
  serial: string;
  status: string;
  programCode: string;
  workOrderId: number | null;
  panel: string;
  voidReason: string;
};
type Person = { userId: string; name: string; authorized: boolean };
type OrderPick = { id: number; number: string | null; title: string; woType: string; programId: number | null };
type Desk = {
  canAuthorize: boolean;
  programs: Program[];
  components: ComponentRow[];
  people: Person[];
  labels: LabelRow[];
  orders: OrderPick[];
  checks: { programId: number; code: string; label: string; kind: string }[];
};

function message(err: unknown): string {
  return err instanceof Error ? err.message : "That did not save.";
}

export function UlGateNote({ workOrderId }: { workOrderId: number }) {
  const gate = useQuery({
    queryKey: ["ul-gate", workOrderId],
    queryFn: () => readUlGateFile({ data: { workOrderId } }),
  });
  if (!gate.data || isModuleNotFound(gate.data)) return null;
  if (!gate.data.reasons.length) {
    return (
      <p className="flex items-center gap-2 text-sm">
        <StatusDot tone="ok" label="Ready" />
        <span>Ready to release</span>
      </p>
    );
  }
  return (
    <div data-testid="ul-release-reasons" className="flex flex-col gap-1">
      <p className="text-sm font-medium">Release and shipped-ready are blocked</p>
      {gate.data.reasons.map((reason) => (
        <p key={reason} className="flex items-start gap-2 text-sm">
          <StatusDot tone="danger" label="Blocked" />
          <span>{reason}</span>
        </p>
      ))}
    </div>
  );
}

export function UlDesk({ level }: { level: "view" | "edit" | "admin" }) {
  const query = useQueryClient();
  const desk = useQuery({ queryKey: ["ul-desk"], queryFn: () => readUlDeskFile() });
  const [tab, setTab] = useState<"programs" | "sccr" | "labels" | "people">("programs");
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [programEditor, setProgramEditor] = useState<{ id: number | null } | null>(null);
  const [componentEditor, setComponentEditor] = useState<{ id: number | null; programId: number } | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [issuing, setIssuing] = useState<LabelRow | null>(null);
  const [labelFocus, setLabelFocus] = useState<{ row: LabelRow; x: number; y: number } | null>(null);
  const [voiding, setVoiding] = useState<LabelRow | null>(null);
  const [deleting, setDeleting] = useState<{ ids: number[]; bulk: boolean } | null>(null);
  const [person, setPerson] = useState<Person | null>(null);
  const [printId, setPrintId] = useState<number | null>(null);
  const [note, setNote] = useState("");

  if (desk.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!desk.data || isModuleNotFound(desk.data)) return <p className="text-sm text-muted">Not found</p>;
  if (printId != null) return <SccrPrint workOrderId={printId} onClose={() => setPrintId(null)} />;

  const view = desk.data as Desk;
  const refresh = () => query.invalidateQueries({ queryKey: ["ul-desk"] });
  const canEdit = level === "edit" || level === "admin";
  const tabs = [
    ["programs", "Programs"],
    ["sccr", "SCCR"],
    ["labels", "Labels"],
    ...(view.canAuthorize ? [["people", "People"] as const] : []),
  ] as const;
  const shown = tabs.some((item) => item[0] === tab) ? tab : "programs";

  const openProgramMenu = (point: MenuPoint, row: ComponentRow | null, programId: number | null) => {
    const items = ulProgramMenu(level, row ? "leaf" : "folder").map((item) => ({
      id: item.id,
      label: item.label,
      separator: item.separator,
      onSelect: () => {
        if (item.id === "open" && row) setComponentEditor({ id: row.id, programId: row.programId });
        if (item.id === "new-program") setProgramEditor({ id: null });
        if (item.id === "new-component" && programId) setComponentEditor({ id: null, programId });
        if (item.id === "revoke" && row) {
          void saveUlComponentFile({
            data: { ...row, status: "revoked" },
          }).then((result) => {
            if (isModuleNotFound(result)) setNote("Not found");
            return refresh();
          }).catch((err: unknown) => setNote(message(err)));
        }
      },
    }));
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };

  const openLabelMenu = (point: MenuPoint, row: LabelRow | null, status: string) => {
    const items = ulLabelMenu(level, row ? "leaf" : "folder", row?.status ?? status).map((item) => ({
      id: item.id,
      label: item.label,
      separator: item.separator,
      onSelect: () => {
        if (item.id === "open" && row) setLabelFocus({ row, x: point.clientX, y: point.clientY });
        if (item.id === "receive") setReceiving(true);
        if (item.id === "import") setImporting(true);
        if (item.id === "issue" && row) setIssuing(row);
        if (item.id === "void" && row) setVoiding(row);
        if (item.id === "delete" && row) setDeleting({ ids: [row.id], bulk: false });
        if (item.id === "delete-all") {
          const ids = view.labels.filter((label) => label.status === status).map((label) => label.id);
          if (ids.length) setDeleting({ ids, bulk: true });
        }
      },
    }));
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };

  const programTree = buildFolderTree(
    view.programs.map((program) => ({ id: String(program.id), parentId: null, name: program.name })),
    view.components,
    { folderId: (row) => String(row.programId), keepEmpty: true },
  );
  const labelTree = buildFolderTree(
    [
      { id: "stock", parentId: null, name: "In stock" },
      { id: "issued", parentId: null, name: "Issued" },
      { id: "void", parentId: null, name: "Void" },
    ],
    view.labels,
    { folderId: (row) => (row.status === "issued" || row.status === "void" ? row.status : "stock"), keepEmpty: true },
  );
  const peopleTree = buildFolderTree(
    [{ id: "people", parentId: null, name: "People" }],
    view.people,
    { folderId: () => "people", keepEmpty: true },
  );

  return (
    <div data-testid="ul-desk" className="flex flex-col gap-3">
      <div role="tablist" aria-label="UL" className="flex shrink-0 flex-wrap items-end gap-1">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={shown === id}
            data-testid={`ul-tab-${id}`}
            className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium", shown === id ? "border-border bg-surface" : "border-transparent text-muted")}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {shown === "programs" ? (
        <div data-testid="ul-programs">
          <Tree
            label="UL programs"
            testId="ul-program-tree"
            roots={programTree.roots}
            loose={programTree.loose}
            leafId={(row) => String(row.id)}
            leafLabel={(row) => row.partNumber}
            empty="No UL programs yet."
            folderMoreTestId="ul-program-more"
            leafMoreTestId="ul-component-more"
            onFolderMenu={(point, folder) => openProgramMenu(point, null, Number(folder.id))}
            onLeafMenu={(point, row) => openProgramMenu(point, row, row.programId)}
            onActivateLeaf={(row) => setComponentEditor({ id: row.id, programId: row.programId })}
            renderLeaf={(row) => {
              const mark = approvalMark(row.status);
              return (
                <>
                  <span className="w-fit font-display text-sm font-semibold tracking-tight">{row.partNumber}</span>
                  <span className="min-w-0 flex-1 truncate text-sm">{row.description}</span>
                  <StatusDot tone={mark.tone} label={mark.label} />
                  <span className="w-fit text-xs">{mark.label}</span>
                  {row.fileRef ? <span className="w-fit text-xs text-muted">{row.fileRef}</span> : null}
                </>
              );
            }}
          />
        </div>
      ) : null}
      {shown === "sccr" ? (
        <SccrPanel
          orders={view.orders.filter((order) => order.woType === "ul")}
          programs={view.programs}
          canEdit={canEdit}
          onPrint={setPrintId}
          onNote={setNote}
        />
      ) : null}
      {shown === "labels" ? (
        <div data-testid="ul-labels">
          <Tree
            label="UL label stock"
            testId="ul-label-tree"
            roots={labelTree.roots}
            loose={labelTree.loose}
            leafId={(row) => String(row.id)}
            leafLabel={(row) => row.serial}
            empty="No labels yet."
            folderMoreTestId="ul-label-folder-more"
            leafMoreTestId="ul-label-more"
            onFolderMenu={(point, folder) => openLabelMenu(point, null, folder.id)}
            onLeafMenu={(point, row) => openLabelMenu(point, row, row.status)}
            onActivateLeaf={(row) => setLabelFocus({ row, x: 24, y: 80 })}
            renderLeaf={(row) => {
              const mark = labelMark(row.status);
              return (
                <>
                  <span className="w-fit font-display text-sm font-semibold tracking-tight">{row.serial}</span>
                  <StatusDot tone={mark.tone} label={mark.label} />
                  <span className="w-fit text-xs">{mark.label}</span>
                  {row.panel ? <span className="w-fit text-xs text-muted">{row.panel}</span> : null}
                </>
              );
            }}
          />
        </div>
      ) : null}
      {shown === "people" && view.canAuthorize ? (
        <div data-testid="ul-people">
          <Tree
            label="UL authorized people"
            testId="ul-people-tree"
            roots={peopleTree.roots}
            loose={peopleTree.loose}
            leafId={(row) => row.userId}
            leafLabel={(row) => row.name}
            empty="No people on this shop."
            leafMoreTestId="ul-person-more"
            onLeafMenu={(point, row) => {
              const items = ulPeopleMenu(true, row.authorized).map((item) => ({
                id: item.id,
                label: item.label,
                separator: item.separator,
                onSelect: () => setPerson(row),
              }));
              if (items.length) setMenu({ x: point.clientX, y: point.clientY, items });
            }}
            renderLeaf={(row) => (
              <>
                <span className="w-fit font-display text-sm font-semibold tracking-tight">{row.name}</span>
                <StatusDot tone={row.authorized ? "ok" : "off"} label={row.authorized ? "UL authorized" : "Not authorized"} />
                <span className="w-fit text-xs">{row.authorized ? "UL authorized" : "Not authorized"}</span>
              </>
            )}
          />
        </div>
      ) : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="ul-menu" onClose={() => setMenu(null)} /> : null}
      {labelFocus ? (
        <Popover wide x={labelFocus.x} y={labelFocus.y} label={labelFocus.row.serial} onClose={() => setLabelFocus(null)}>
          <div data-testid="ul-label-detail" className="grid gap-2">
            <h2 className="font-display text-base font-semibold tracking-tight">{labelFocus.row.serial}</h2>
            <p className="flex w-fit items-center gap-2">
              <StatusDot tone={labelMark(labelFocus.row.status).tone} label={labelMark(labelFocus.row.status).label} />
              <span>{labelMark(labelFocus.row.status).label}</span>
            </p>
            <p className="text-sm">{labelFocus.row.programCode}</p>
            {labelFocus.row.panel ? <p className="text-sm">Panel {labelFocus.row.panel}</p> : null}
            {labelFocus.row.workOrderId ? (
              <p className="text-sm">
                Work order {view.orders.find((order) => order.id === labelFocus.row.workOrderId)?.number || labelFocus.row.workOrderId}
              </p>
            ) : null}
            {labelFocus.row.voidReason ? <p className="text-sm text-muted">{labelFocus.row.voidReason}</p> : null}
            <Button type="button" className="w-fit" onClick={() => setLabelFocus(null)}>Close</Button>
          </div>
        </Popover>
      ) : null}
      {programEditor ? (
        <ProgramForm
          program={view.programs.find((row) => row.id === programEditor.id) ?? null}
          onClose={() => setProgramEditor(null)}
          onSaved={async () => {
            setProgramEditor(null);
            await refresh();
          }}
          onNote={setNote}
        />
      ) : null}
      {componentEditor ? (
        <ComponentForm
          programs={view.programs}
          component={view.components.find((row) => row.id === componentEditor.id) ?? null}
          programId={componentEditor.programId}
          onClose={() => setComponentEditor(null)}
          onSaved={async () => {
            setComponentEditor(null);
            await refresh();
          }}
          onNote={setNote}
        />
      ) : null}
      {receiving ? (
        <ReceiveForm
          programs={view.programs.filter((row) => row.active)}
          onClose={() => setReceiving(false)}
          onSaved={async () => {
            setReceiving(false);
            await refresh();
          }}
          onNote={setNote}
        />
      ) : null}
      {importing ? (
        <ImportForm
          programs={view.programs.filter((row) => row.active)}
          onClose={() => setImporting(false)}
          onSaved={async () => {
            setImporting(false);
            await refresh();
          }}
          onNote={setNote}
        />
      ) : null}
      {issuing ? (
        <IssueForm
          label={issuing}
          orders={view.orders.filter((order) => order.woType === "ul")}
          onClose={() => setIssuing(null)}
          onSaved={async () => {
            setIssuing(null);
            await refresh();
          }}
          onNote={setNote}
        />
      ) : null}
      {voiding ? (
        <Dialog label="Void label" onClose={() => setVoiding(null)}>
          <VoidForm
            label={voiding}
            onClose={() => setVoiding(null)}
            onSaved={async () => {
              setVoiding(null);
              await refresh();
            }}
            onNote={setNote}
          />
        </Dialog>
      ) : null}
      {deleting ? (
        <Dialog label="Delete labels" onClose={() => setDeleting(null)}>
          <p>{deleting.bulk ? "Delete these labels." : "Delete this label."}</p>
          {deleting.bulk ? (
            <StepUpButton
              label="Delete labels"
              action="manufacture.ul-label-delete"
              scope="ul-labels"
              idPrefix="ul-label-delete"
              onGranted={(grantId) => {
                void deleteUlLabelsFile({ data: { ids: deleting.ids, bulk: true, grantId } }).then((result) => {
                  if (isModuleNotFound(result)) setNote("Not found");
                  setDeleting(null);
                  return refresh();
                }).catch((err: unknown) => setNote(message(err)));
              }}
            />
          ) : (
            <Button
              type="button"
              className="w-fit"
              onClick={() => {
                void deleteUlLabelsFile({ data: { ids: deleting.ids, bulk: false } }).then((result) => {
                  if (isModuleNotFound(result)) setNote("Not found");
                  setDeleting(null);
                  return refresh();
                }).catch((err: unknown) => setNote(message(err)));
              }}
            >
              Delete
            </Button>
          )}
        </Dialog>
      ) : null}
      {person ? (
        <PersonForm
          person={person}
          onClose={() => setPerson(null)}
          onSaved={async () => {
            setPerson(null);
            await refresh();
          }}
          onNote={setNote}
        />
      ) : null}
    </div>
  );
}

function ProgramForm({
  program,
  onClose,
  onSaved,
  onNote,
}: {
  program: Program | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [code, setCode] = useState(program?.code ?? "");
  const [name, setName] = useState(program?.name ?? "");
  const [notes, setNotes] = useState(program?.notes ?? "");
  const [active, setActive] = useState(program?.active ?? true);
  const [error, setError] = useState("");
  const dirty = code !== (program?.code ?? "") || name !== (program?.name ?? "") || notes !== (program?.notes ?? "") || active !== (program?.active ?? true);
  return (
    <Dialog label={program ? "UL program" : "New UL program"} onClose={onClose}>
      <Label className="w-fit">Code <Input className="w-24" value={code} onChange={(event) => setCode(event.target.value)} /></Label>
      <Label className="w-fit">Name <Input className="w-48" value={name} onChange={(event) => setName(event.target.value)} /></Label>
      <Label className="w-fit">Notes <Input className="w-64" value={notes} onChange={(event) => setNotes(event.target.value)} /></Label>
      <label className="flex w-fit items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />
        Active
      </label>
      <StickySaveBar
        home="local"
        edge="inline"
        shortcut={false}
        warn={false}
        dirty={dirty}
        valid={code.trim().length > 0 && name.trim().length > 0}
        error={error || null}
        onSave={() => {
          void saveUlProgramFile({ data: { id: program?.id ?? null, code, name, notes, active } }).then(async (result) => {
            if (isModuleNotFound(result)) {
              onNote("Not found");
              return;
            }
            await onSaved();
          }).catch((err: unknown) => setError(message(err)));
        }}
      />
    </Dialog>
  );
}

function ComponentForm({
  programs,
  component,
  programId,
  onClose,
  onSaved,
  onNote,
}: {
  programs: Program[];
  component: ComponentRow | null;
  programId: number;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [part, setPart] = useState(component?.partNumber ?? "");
  const [description, setDescription] = useState(component?.description ?? "");
  const [manufacturer, setManufacturer] = useState(component?.manufacturer ?? "");
  const [fileRef, setFileRef] = useState(component?.fileRef ?? "");
  const [listingRef, setListingRef] = useState(component?.listingRef ?? "");
  const [notes, setNotes] = useState(component?.notes ?? "");
  const [error, setError] = useState("");
  const dirty = part !== (component?.partNumber ?? "") || description !== (component?.description ?? "") || fileRef !== (component?.fileRef ?? "") || listingRef !== (component?.listingRef ?? "");
  return (
    <Dialog label={component ? "Component approval" : "New component"} onClose={onClose}>
      <p className="text-sm text-muted">{programs.find((row) => row.id === programId)?.name ?? "Program"}</p>
      <Label className="w-fit">Part <Input className="w-36" value={part} onChange={(event) => setPart(event.target.value)} /></Label>
      <Label className="w-fit">Description <Input className="w-56" value={description} onChange={(event) => setDescription(event.target.value)} /></Label>
      <Label className="w-fit">Manufacturer <Input className="w-40" value={manufacturer} onChange={(event) => setManufacturer(event.target.value)} /></Label>
      <Label className="w-fit">File <Input className="w-36" value={fileRef} onChange={(event) => setFileRef(event.target.value)} /></Label>
      <Label className="w-fit">Listing <Input className="w-36" value={listingRef} onChange={(event) => setListingRef(event.target.value)} /></Label>
      <Label className="w-fit">Notes <Input className="w-56" value={notes} onChange={(event) => setNotes(event.target.value)} /></Label>
      <StickySaveBar
        home="local"
        edge="inline"
        shortcut={false}
        warn={false}
        dirty={dirty}
        valid={part.trim().length > 0}
        error={error || null}
        onSave={() => {
          void saveUlComponentFile({
            data: {
              id: component?.id ?? null,
              programId,
              partNumber: part,
              description,
              manufacturer,
              fileRef,
              listingRef,
              notes,
              status: "approved",
            },
          }).then(async (result) => {
            if (isModuleNotFound(result)) {
              onNote("Not found");
              return;
            }
            await onSaved();
          }).catch((err: unknown) => setError(message(err)));
        }}
      />
    </Dialog>
  );
}

function SccrPanel({
  orders,
  programs,
  canEdit,
  onPrint,
  onNote,
}: {
  orders: OrderPick[];
  programs: Program[];
  canEdit: boolean;
  onPrint: (id: number) => void;
  onNote: (note: string) => void;
}) {
  const [workOrderId, setWorkOrderId] = useState(orders[0]?.id ?? 0);
  if (!orders.length) return <p className="text-sm text-muted">Flag a work order as UL on the floor.</p>;
  const order = orders.find((row) => row.id === workOrderId) ?? orders[0]!;
  return (
    <div data-testid="ul-sccr" className="flex w-fit flex-col gap-2">
      <Label className="w-fit">
        Work order
        <Select className="w-72" value={String(order.id)} onChange={(event) => setWorkOrderId(Number(event.target.value))}>
          {orders.map((row) => (
            <option key={row.id} value={row.id}>{row.number || "Draft"} · {row.title}</option>
          ))}
        </Select>
      </Label>
      <ProgramTie order={order} programs={programs} canEdit={canEdit} onNote={onNote} />
      <SccrFields key={order.id} workOrderId={order.id} canEdit={canEdit} onPrint={() => onPrint(order.id)} onNote={onNote} />
    </div>
  );
}

function ProgramTie({
  order,
  programs,
  canEdit,
  onNote,
}: {
  order: OrderPick;
  programs: Program[];
  canEdit: boolean;
  onNote: (note: string) => void;
}) {
  const query = useQueryClient();
  return (
    <Label className="w-fit">
      Program
      <Select
        className="w-fit"
        value={order.programId == null ? "" : String(order.programId)}
        disabled={!canEdit}
        onChange={(event) => {
          const programId = event.target.value ? Number(event.target.value) : null;
          void setWorkOrderProgramFile({ data: { workOrderId: order.id, programId } }).then((result) => {
            if (isModuleNotFound(result)) onNote("Not found");
            return query.invalidateQueries({ queryKey: ["ul-desk"] });
          }).catch((err: unknown) => onNote(message(err)));
        }}
      >
        <option value="">Choose</option>
        {programs.filter((row) => row.active).map((row) => (
          <option key={row.id} value={row.id}>{row.code} · {row.name}</option>
        ))}
      </Select>
    </Label>
  );
}

function SccrFields({
  workOrderId,
  canEdit,
  onPrint,
  onNote,
}: {
  workOrderId: number;
  canEdit: boolean;
  onPrint: () => void;
  onNote: (note: string) => void;
}) {
  const loaded = useQuery({
    queryKey: ["ul-sccr", workOrderId],
    queryFn: () => readSccrFile({ data: { workOrderId } }),
  });
  if (loaded.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!loaded.data || isModuleNotFound(loaded.data)) return <p className="text-sm text-muted">Not found</p>;
  return <SccrEditor sheet={loaded.data.sheet} reasons={loaded.data.reasons} canEdit={canEdit} onPrint={onPrint} onNote={onNote} />;
}

function SccrEditor({
  sheet,
  reasons,
  canEdit,
  onPrint,
  onNote,
}: {
  sheet: {
    workOrderId: number;
    voltage: number | null;
    availableKa: number | null;
    mainKa: number | null;
    mainPart: string;
    branchKa: number | null;
    branchPart: string;
    letThroughKa: number | null;
    notes: string;
    resultKa: number | null;
  };
  reasons: string[];
  canEdit: boolean;
  onPrint: () => void;
  onNote: (note: string) => void;
}) {
  const query = useQueryClient();
  const [voltage, setVoltage] = useState(sheet.voltage == null ? "" : String(sheet.voltage));
  const [availableKa, setAvailableKa] = useState(formatKa(sheet.availableKa));
  const [mainKa, setMainKa] = useState(formatKa(sheet.mainKa));
  const [mainPart, setMainPart] = useState(sheet.mainPart);
  const [branchKa, setBranchKa] = useState(formatKa(sheet.branchKa));
  const [branchPart, setBranchPart] = useState(sheet.branchPart);
  const [letThroughKa, setLetThroughKa] = useState(formatKa(sheet.letThroughKa));
  const [notes, setNotes] = useState(sheet.notes);
  const [error, setError] = useState("");
  const initial = [formatKa(sheet.voltage), formatKa(sheet.availableKa), formatKa(sheet.mainKa), sheet.mainPart, formatKa(sheet.branchKa), sheet.branchPart, formatKa(sheet.letThroughKa), sheet.notes].join("|");
  const dirty = [voltage, availableKa, mainKa, mainPart, branchKa, branchPart, letThroughKa, notes].join("|") !== initial;
  const preview = parseKa(availableKa) != null && parseKa(mainKa) != null && parseKa(branchKa) != null;
  return (
    <div className="flex w-fit flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Label className="w-fit">Voltage <Input className="w-24" value={voltage} onChange={(event) => setVoltage(event.target.value)} /></Label>
        <Label className="w-fit">Available kA <Input className="w-24" value={availableKa} onChange={(event) => setAvailableKa(event.target.value)} /></Label>
        <Label className="w-fit">Main kA <Input className="w-24" value={mainKa} onChange={(event) => setMainKa(event.target.value)} /></Label>
        <Label className="w-fit">Main device <Input className="w-36" value={mainPart} onChange={(event) => setMainPart(event.target.value)} /></Label>
        <Label className="w-fit">Lowest component kA <Input className="w-24" value={branchKa} onChange={(event) => setBranchKa(event.target.value)} /></Label>
        <Label className="w-fit">Component <Input className="w-36" value={branchPart} onChange={(event) => setBranchPart(event.target.value)} /></Label>
        <Label className="w-fit">Let-through kA <Input className="w-24" value={letThroughKa} onChange={(event) => setLetThroughKa(event.target.value)} /></Label>
      </div>
      <p className="flex items-center gap-2 text-sm">
        <StatusDot tone={sheet.resultKa != null && !dirty ? "ok" : "warn"} label={sheet.resultKa != null && !dirty ? "Result" : "No result"} />
        <span data-testid="sccr-result">{sheet.resultKa != null && !dirty ? `${formatKa(sheet.resultKa)} kA` : preview ? "Save to store the result" : "No result yet"}</span>
      </p>
      <p className="max-w-sm text-xs text-muted">{sccrMethodNote()}</p>
      <Label className="w-fit">Notes <Input className="w-64" value={notes} onChange={(event) => setNotes(event.target.value)} /></Label>
      {reasons.length ? (
        <div data-testid="ul-release-reasons">
          <p className="text-sm font-medium">Release and shipped-ready are blocked</p>
          {reasons.map((reason) => (
            <p key={reason} className="flex items-start gap-2 text-sm">
              <StatusDot tone="danger" label="Blocked" />
              <span>{reason}</span>
            </p>
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm">
          <StatusDot tone="ok" label="Ready" />
          <span>Ready to release</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {canEdit ? (
          <StickySaveBar
            home="local"
            edge="inline"
            shortcut={false}
            warn={false}
            dirty={dirty}
            error={error || null}
            onSave={() => {
              void saveSccrFile({
                data: { workOrderId: sheet.workOrderId, voltage, availableKa, mainKa, mainPart, branchKa, branchPart, letThroughKa, notes },
              }).then(async (result) => {
                if (isModuleNotFound(result)) {
                  onNote("Not found");
                  return;
                }
                await query.invalidateQueries({ queryKey: ["ul-sccr", sheet.workOrderId] });
                await query.invalidateQueries({ queryKey: ["ul-gate"] });
              }).catch((err: unknown) => setError(message(err)));
            }}
          />
        ) : null}
        <Button type="button" variant="secondary" className="w-fit" onClick={onPrint}>Print</Button>
        {canEdit ? (
          <Button
            type="button"
            variant="secondary"
            className="w-fit"
            onClick={() => {
              void signUlCheckFile({ data: { workOrderId: sheet.workOrderId, code: "release", note: "" } }).then(async (result) => {
                if (isModuleNotFound(result)) {
                  onNote("Not found");
                  return;
                }
                await query.invalidateQueries({ queryKey: ["ul-sccr", sheet.workOrderId] });
              }).catch((err: unknown) => onNote(message(err)));
            }}
          >
            Sign release
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ReceiveForm({
  programs,
  onClose,
  onSaved,
  onNote,
}: {
  programs: Program[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [programId, setProgramId] = useState(programs[0]?.id ?? 0);
  const [prefix, setPrefix] = useState(programs[0]?.code ?? "");
  const [start, setStart] = useState("100");
  const [end, setEnd] = useState("104");
  return (
    <Dialog label="Receive label range" onClose={onClose}>
      <Label className="w-fit">
        Program
        <Select className="w-72" value={String(programId)} onChange={(event) => setProgramId(Number(event.target.value))}>
          {programs.map((row) => <option key={row.id} value={row.id}>{row.code}</option>)}
        </Select>
      </Label>
      <Label className="w-fit">Prefix <Input className="w-24" value={prefix} onChange={(event) => setPrefix(event.target.value)} /></Label>
      <Label className="w-fit">Start <Input className="w-24" value={start} onChange={(event) => setStart(event.target.value)} /></Label>
      <Label className="w-fit">End <Input className="w-24" value={end} onChange={(event) => setEnd(event.target.value)} /></Label>
      <StepUpButton
        label="Receive labels"
        action="manufacture.ul-label-import"
        scope="ul-labels"
        idPrefix="ul-label-receive"
        ready={programId > 0 && prefix.trim().length > 0 && Number(start) > 0 && Number(end) >= Number(start)}
        onGranted={(grantId) => {
          void receiveUlLabelsFile({
            data: { programId, prefix, start: Number(start), end: Number(end), grantId },
          }).then(async (result) => {
            if (isModuleNotFound(result)) {
              onNote("Not found");
              return;
            }
            await onSaved();
          }).catch((err: unknown) => onNote(message(err)));
        }}
      />
    </Dialog>
  );
}

function ImportForm({
  programs,
  onClose,
  onSaved,
  onNote,
}: {
  programs: Program[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [programId, setProgramId] = useState(programs[0]?.id ?? 0);
  const [text, setText] = useState("508A, 200, 204");
  return (
    <Dialog label="Import label serials" onClose={onClose}>
      <Label className="w-fit">
        Program
        <Select className="w-72" value={String(programId)} onChange={(event) => setProgramId(Number(event.target.value))}>
          {programs.map((row) => <option key={row.id} value={row.id}>{row.code}</option>)}
        </Select>
      </Label>
      <Label className="w-fit">
        Ranges
        <Textarea className="w-64" value={text} onChange={(event) => setText(event.target.value)} />
      </Label>
      <p className="text-xs text-muted">One range a line: prefix, start, end.</p>
      <StepUpButton
        label="Import serials"
        action="manufacture.ul-label-import"
        scope="ul-labels"
        idPrefix="ul-label-import"
        ready={programId > 0 && text.trim().length > 0}
        onGranted={(grantId) => {
          void importUlLabelsFile({ data: { programId, text, grantId } }).then(async (result) => {
            if (isModuleNotFound(result)) {
              onNote("Not found");
              return;
            }
            await onSaved();
          }).catch((err: unknown) => onNote(message(err)));
        }}
      />
    </Dialog>
  );
}

function IssueForm({
  label,
  orders,
  onClose,
  onSaved,
  onNote,
}: {
  label: LabelRow;
  orders: OrderPick[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [workOrderId, setWorkOrderId] = useState(orders[0]?.id ?? 0);
  const [panel, setPanel] = useState("");
  const [error, setError] = useState("");
  return (
    <Dialog label={`Issue ${label.serial}`} onClose={onClose}>
      <Label className="w-fit">
        Work order
        <Select className="w-72" value={String(workOrderId)} onChange={(event) => setWorkOrderId(Number(event.target.value))}>
          {orders.map((row) => <option key={row.id} value={row.id}>{row.number || "Draft"} · {row.title}</option>)}
        </Select>
      </Label>
      <Label className="w-fit">Panel <Input className="w-32" value={panel} onChange={(event) => setPanel(event.target.value)} /></Label>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button
        type="button"
        className="w-fit"
        disabled={!panel.trim() || !workOrderId}
        onClick={() => {
          void issueUlLabelFile({ data: { labelId: label.id, workOrderId, panel } }).then(async (result) => {
            if (isModuleNotFound(result)) {
              onNote("Not found");
              return;
            }
            await onSaved();
          }).catch((err: unknown) => setError(message(err)));
        }}
      >
        Issue
      </Button>
    </Dialog>
  );
}

function VoidForm({
  label,
  onClose,
  onSaved,
  onNote,
}: {
  label: LabelRow;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <>
      <p className="text-sm">{label.serial}</p>
      <Label className="w-fit">Reason <Input className="w-56" value={reason} onChange={(event) => setReason(event.target.value)} /></Label>
      <StepUpButton
        label="Void label"
        action="manufacture.ul-label-void"
        scope="ul-labels"
        idPrefix="ul-label-void"
        ready={reason.trim().length > 0}
        onGranted={(grantId) => {
          void voidUlLabelsFile({ data: { ids: [label.id], reason, grantId } }).then(async (result) => {
            if (isModuleNotFound(result)) {
              onNote("Not found");
              onClose();
              return;
            }
            await onSaved();
          }).catch((err: unknown) => onNote(message(err)));
        }}
      />
    </>
  );
}

function PersonForm({
  person,
  onClose,
  onSaved,
  onNote,
}: {
  person: Person;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onNote: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const next = !person.authorized;
  return (
    <Dialog label={next ? "Set UL authorized" : "Remove UL authorization"} onClose={onClose}>
      <p className="text-sm">{person.name}</p>
      <Label className="w-fit">Note <Input className="w-56" value={note} onChange={(event) => setNote(event.target.value)} /></Label>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button
        type="button"
        className="w-fit"
        onClick={() => {
          void setUlAuthorizedFile({ data: { userId: person.userId, authorized: next, note } }).then(async (result) => {
            if (isModuleNotFound(result)) {
              onNote("Not found");
              return;
            }
            await onSaved();
          }).catch((err: unknown) => setError(message(err)));
        }}
      >
        Save
      </Button>
    </Dialog>
  );
}
