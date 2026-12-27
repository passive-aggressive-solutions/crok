import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DeskHelpButton } from "@/components/crok-helper";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog, Popover } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { StepUpButton } from "@/components/step-up-button";
import { StatusDot } from "@/components/ui/status-dot";
import { Tree } from "@/components/ui/tree";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { cn } from "@/lib/cn";
import {
  createReceiptFile,
  deleteLedgerFile,
  importStockFile,
  inspectReceiptLineFile,
  moveStockFile,
  putAwayLineFile,
  readReceivingDeskFile,
  requestCycleCountFile,
  requestStockAdjustFile,
  returnLineToVendorFile,
  saveBinFile,
  saveLocationFile,
} from "@/lib/manufacturing/receiving-api";
import {
  binMenu,
  formatQty,
  incomingFolderMenu,
  inspectMark,
  ledgerKindLabel,
  ledgerMenu,
  locationMenu,
  receiptKindLabel,
  receiptLeafMenu,
  receiptStatusMark,
  type ReceiptKind,
} from "@/lib/manufacturing/receiving-core";
import { isModuleNotFound } from "@/lib/module-gate";
import { buildFolderTree, type Branch } from "@/lib/ui/tree";

type Desk = Awaited<ReturnType<typeof readReceivingDeskFile>>;
type View = Exclude<Desk, { status: 404 }>;
type Receipt = View["receipts"][number];
type Level = View["level"];

const KINDS: ReceiptKind[] = ["po", "blind", "customer", "return"];

export function ReceivingDesk() {
  const desk = useQuery({ queryKey: ["receiving-desk"], queryFn: () => readReceivingDeskFile() });
  const [tab, setTab] = useState<"incoming" | "inventory" | "ledger">("incoming");
  if (desk.isLoading) return <p className="p-4 text-sm text-muted">Loading</p>;
  if (!desk.data || isModuleNotFound(desk.data)) return <p className="p-4 text-sm text-muted">Not found</p>;
  const view = desk.data;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" data-testid="receiving-desk">
      <div className="flex items-center gap-2">
        <h1 className="font-display text-lg font-semibold tracking-tight">Receiving</h1>
        <DeskHelpButton testId="receiving-help" />
      </div>
      <div role="tablist" aria-label="Receiving" data-help="receiving-tabs" className="flex shrink-0 flex-wrap items-end gap-1">
        {(
          [
            ["incoming", "Incoming"],
            ["inventory", "Inventory"],
            ["ledger", "Ledger"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            data-help={`receiving-tab-${id}`}
            aria-selected={tab === id}
            className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium", tab === id ? "border-border bg-surface text-fg" : "border-transparent text-muted")}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "incoming" ? <Incoming view={view} /> : null}
      {tab === "inventory" ? <Inventory view={view} /> : null}
      {tab === "ledger" ? <Ledger view={view} /> : null}
    </div>
  );
}

function noteOf(err: unknown): string {
  return err instanceof Error ? err.message : "That did not save.";
}

function Incoming({ view }: { view: View }) {
  const qc = useQueryClient();
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [focus, setFocus] = useState<{ id: number; x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<ReceiptKind | null>(null);
  const [error, setError] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["receiving-desk"] });
  const folders = KINDS.map((kind) => ({ id: kind, parentId: null, name: receiptKindLabel(kind) }));
  const tree = buildFolderTree(
    folders,
    view.receipts,
    { folderId: (row) => row.kind, keepEmpty: true },
  );
  const open = view.receipts.find((row) => row.id === focus?.id) ?? null;
  const openMenu = (point: MenuPoint, items: ContextMenuItem[]) => {
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };
  return (
    <div className="grid gap-3" data-help="receiving-tree" data-testid="receiving-incoming">
      <Tree
        label="Incoming"
        testId="receiving-tree"
        roots={tree.roots}
        loose={tree.loose}
        leafId={(row) => String(row.id)}
        leafLabel={(row) => row.number}
        empty="Nothing in this folder."
        folderMoreTestId="receiving-folder-more"
        leafMoreTestId="receiving-leaf-more"
        onFolderMenu={(point, branch: Branch<Receipt>) => {
          const kind = branch.id as ReceiptKind;
          openMenu(point, incomingFolderMenu(view.level).map((item) => ({
            id: item.id,
            label: item.label,
            separator: item.separator,
            onSelect: () => setDialog(kind),
          })));
        }}
        onLeafMenu={(point, row) => {
          openMenu(point, receiptLeafMenu(view.level, row.lines).map((item) => ({
            id: item.id,
            label: item.label,
            separator: item.separator,
            onSelect: () => {
              setFocus({ id: row.id, x: point.clientX, y: point.clientY });
              if (item.id === "inspect" || item.id === "put-away" || item.id === "vendor-return") setDialog(null);
            },
          })));
        }}
        onActivateLeaf={(row) => setFocus({ id: row.id, x: 24, y: 80 })}
        renderLeaf={(row) => {
          const mark = receiptStatusMark(row.status);
          return (
            <span className="flex min-w-0 items-center gap-2 text-sm">
              <span className="font-display text-sm font-semibold tracking-tight">{row.number}</span>
              <StatusDot tone={mark.tone} label={mark.label} />
              <span>{mark.label}</span>
              <span className="text-muted">{row.party}</span>
            </span>
          );
        }}
      />
      {open && focus ? (
        <Popover wide x={focus.x} y={focus.y} label={open.number} onClose={() => setFocus(null)}>
          <ReceiptPanel receipt={open} level={view.level} locations={view.locations} bins={view.bins} onError={setError} onDone={refresh} />
          <Button type="button" className="w-fit" onClick={() => setFocus(null)}>Close</Button>
        </Popover>
      ) : null}
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="receiving-menu" onClose={() => setMenu(null)} /> : null}
      {dialog ? (
        <NewReceipt
          kind={dialog}
          orders={view.openOrders}
          onClose={() => setDialog(null)}
          onSaved={async (id) => {
            setDialog(null);
            setFocus({ id, x: 24, y: 80 });
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function ReceiptPanel({
  receipt,
  level,
  locations,
  bins,
  onError,
  onDone,
}: {
  receipt: Receipt;
  level: Level;
  locations: View["locations"];
  bins: View["bins"];
  onError: (text: string) => void;
  onDone: () => Promise<void>;
}) {
  const [lineId, setLineId] = useState<number | null>(receipt.lines[0]?.id ?? null);
  const [mode, setMode] = useState<"inspect" | "put" | "vendor" | null>(null);
  const line = receipt.lines.find((row) => row.id === lineId) ?? null;
  const mark = receiptStatusMark(receipt.status);
  return (
    <section className="grid w-fit gap-2 rounded-md border border-border p-3" data-testid="receiving-receipt">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-base font-semibold tracking-tight">{receipt.number}</h2>
        <StatusDot tone={mark.tone} label={mark.label} />
        <span className="text-sm">{mark.label}</span>
        <span className="text-sm text-muted">{receiptKindLabel(receipt.kind)}</span>
        {receipt.party ? <span className="text-sm">{receipt.party}</span> : null}
      </div>
      {receipt.note ? <p className="text-sm text-muted">{receipt.note}</p> : null}
      <ul className="grid gap-1">
        {receipt.lines.map((row) => {
          const item = inspectMark(row.inspectStatus);
          return (
            <li key={row.id}>
              <button type="button" className="flex w-fit items-center gap-2 text-left text-sm" onClick={() => setLineId(row.id)}>
                <StatusDot tone={item.tone} label={item.label} />
                <span>{item.label}</span>
                <span>{row.partNumber || row.description}</span>
                <span>{row.qty} {row.unit}</span>
                {row.putawayAt ? <span className="text-muted">In a bin</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
      {level === "admin" && line?.inspectStatus === "pending" ? (
        <Button type="button" size="sm" className="w-fit" onClick={() => setMode("inspect")}>Inspect</Button>
      ) : null}
      {level === "admin" && line?.inspectStatus === "pass" && !line.putawayAt ? (
        <Button type="button" size="sm" className="w-fit" onClick={() => setMode("put")}>Put away</Button>
      ) : null}
      {level === "admin" && line?.inspectStatus === "hold" ? (
        <Button type="button" size="sm" className="w-fit" onClick={() => setMode("vendor")}>Return to vendor</Button>
      ) : null}
      {mode === "inspect" && line ? (
        <InspectDialog
          onClose={() => setMode(null)}
          onSave={async (result, note) => {
            const saved = await inspectReceiptLineFile({ data: { lineId: line.id, result, note } });
            if (isModuleNotFound(saved)) {
              onError("Not found");
              return;
            }
            setMode(null);
            await onDone();
          }}
        />
      ) : null}
      {mode === "put" && line ? (
        <PutDialog
          locations={locations}
          bins={bins}
          onClose={() => setMode(null)}
          onSave={async (locationId, binId) => {
            const saved = await putAwayLineFile({ data: { lineId: line.id, locationId, binId } });
            if (isModuleNotFound(saved)) {
              onError("Not found");
              return;
            }
            setMode(null);
            await onDone();
          }}
        />
      ) : null}
      {mode === "vendor" && line ? (
        <NoteDialog
          label="Return to vendor"
          action="Return"
          onClose={() => setMode(null)}
          onSave={async (note) => {
            const saved = await returnLineToVendorFile({ data: { lineId: line.id, note } });
            if (isModuleNotFound(saved)) {
              onError("Not found");
              return;
            }
            setMode(null);
            await onDone();
          }}
        />
      ) : null}
    </section>
  );
}

function InspectDialog({ onClose, onSave }: { onClose: () => void; onSave: (result: "pass" | "hold", note: string) => Promise<void> }) {
  const [result, setResult] = useState<"pass" | "hold">("pass");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  return (
    <Dialog label="Inspect" onClose={onClose}>
      <Label className="w-fit">Result
        <Select className="w-36" value={result} onChange={(event) => setResult(event.target.value as "pass" | "hold")}>
          <option value="pass">Pass</option>
          <option value="hold">Hold</option>
        </Select>
      </Label>
      <Label className="w-fit">Note
        <Input className="w-72" value={note} onChange={(event) => setNote(event.target.value)} />
      </Label>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button type="button" className="w-fit" onClick={() => void onSave(result, note).catch((err) => setError(noteOf(err)))}>Inspect</Button>
    </Dialog>
  );
}

function PutDialog({
  locations,
  bins,
  onClose,
  onSave,
}: {
  locations: View["locations"];
  bins: View["bins"];
  onClose: () => void;
  onSave: (locationId: number, binId: number) => Promise<void>;
}) {
  const [locationId, setLocationId] = useState(locations[0]?.id ?? 0);
  const choices = bins.filter((bin) => bin.locationId === locationId);
  const [binId, setBinId] = useState(choices[0]?.id ?? 0);
  const [error, setError] = useState("");
  return (
    <Dialog label="Put away" onClose={onClose}>
      {locations.length ? (
        <>
          <Label className="w-fit">Location
            <Select className="w-72" value={String(locationId)} onChange={(event) => {
              const next = Number(event.target.value);
              setLocationId(next);
              setBinId(bins.find((bin) => bin.locationId === next)?.id ?? 0);
            }}>
              {locations.map((row) => <option key={row.id} value={row.id}>{row.code}</option>)}
            </Select>
          </Label>
          <Label className="w-fit">Bin
            <Select className="w-72" value={String(binId)} onChange={(event) => setBinId(Number(event.target.value))}>
              {choices.map((row) => <option key={row.id} value={row.id}>{row.code}</option>)}
            </Select>
          </Label>
        </>
      ) : <p className="text-sm">Add a location and a bin on Inventory first.</p>}
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button type="button" className="w-fit" disabled={!binId} onClick={() => void onSave(locationId, binId).catch((err) => setError(noteOf(err)))}>Put away</Button>
    </Dialog>
  );
}

function NoteDialog({ label, action, onClose, onSave }: { label: string; action: string; onClose: () => void; onSave: (note: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  return (
    <Dialog label={label} onClose={onClose}>
      <Label className="w-fit">Note
        <Input className="w-72" value={note} onChange={(event) => setNote(event.target.value)} />
      </Label>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button type="button" className="w-fit" onClick={() => void onSave(note).catch((err) => setError(noteOf(err)))}>{action}</Button>
    </Dialog>
  );
}

function NewReceipt({
  kind,
  orders,
  onClose,
  onSaved,
}: {
  kind: ReceiptKind;
  orders: View["openOrders"];
  onClose: () => void;
  onSaved: (id: number) => Promise<void>;
}) {
  const [requestId, setRequestId] = useState(orders[0]?.id ?? 0);
  const order = orders.find((row) => row.id === requestId) ?? null;
  const [qty, setQty] = useState<Record<number, string>>({});
  const [party, setParty] = useState("");
  const [part, setPart] = useState("");
  const [description, setDescription] = useState("");
  const [unit, setUnit] = useState("ea");
  const [oneQty, setOneQty] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const save = async () => {
    const lines = kind === "po"
      ? (order?.lines ?? []).flatMap((line) => {
          const n = Number(qty[line.materialId] ?? "");
          if (!(n > 0)) return [];
          return [{ materialId: line.materialId, partNumber: line.partNumber, description: line.description, unit: line.unit, qty: n }];
        })
      : [{ materialId: null, partNumber: part, description, unit, qty: Number(oneQty) }];
    if (!lines.length || lines.some((line) => !(line.qty > 0) || !line.description.trim())) {
      setError(kind === "po" ? "Enter a quantity received." : "Enter the description and quantity.");
      return;
    }
    const saved = await createReceiptFile({ data: { kind, requestId: kind === "po" ? requestId : null, party, note, lines } });
    if (isModuleNotFound(saved)) {
      setError("Not found");
      return;
    }
    await onSaved(saved.id);
  };
  return (
    <Dialog label={`New ${receiptKindLabel(kind).toLowerCase()}`} onClose={onClose}>
      {kind === "po" ? (
        orders.length ? (
          <>
            <Label className="w-fit">Purchase order
              <Select className="w-72" value={String(requestId)} onChange={(event) => setRequestId(Number(event.target.value))}>
                {orders.map((row) => <option key={row.id} value={row.id}>{row.orderRef} {row.vendor}</option>)}
              </Select>
            </Label>
            {order?.lines.map((line) => (
              <Label key={line.materialId} className="w-fit">
                {line.partNumber || line.description} ({Math.round((line.qty - line.received) * 10000) / 10000} {line.unit} out)
                <Input className="w-24" inputMode="decimal" value={qty[line.materialId] ?? ""} onChange={(event) => setQty((cur) => ({ ...cur, [line.materialId]: event.target.value }))} />
              </Label>
            ))}
          </>
        ) : <p className="text-sm">No purchase order is waiting.</p>
      ) : (
        <>
          <Label className="w-fit">{kind === "customer" ? "Customer" : kind === "return" ? "From" : "Party"}
            <Input className="w-72" value={party} onChange={(event) => setParty(event.target.value)} />
          </Label>
          <Label className="w-fit">Part
            <Input className="w-72" value={part} onChange={(event) => setPart(event.target.value)} />
          </Label>
          <Label className="w-fit">Description
            <Input className="w-72" value={description} onChange={(event) => setDescription(event.target.value)} />
          </Label>
          <Label className="w-fit">Qty
            <Input className="w-24" inputMode="decimal" value={oneQty} onChange={(event) => setOneQty(event.target.value)} />
          </Label>
          <Label className="w-fit">Unit
            <Input className="w-20" value={unit} onChange={(event) => setUnit(event.target.value)} />
          </Label>
        </>
      )}
      <Label className="w-fit">Note
        <Input className="w-72" value={note} onChange={(event) => setNote(event.target.value)} />
      </Label>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button type="button" className="w-fit" onClick={() => void save().catch((err) => setError(noteOf(err)))}>Receive</Button>
    </Dialog>
  );
}

function Inventory({ view }: { view: View }) {
  const qc = useQueryClient();
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [dialog, setDialog] = useState<
    | { type: "location" }
    | { type: "bin"; locationId: number }
    | { type: "adjust" | "cycle" | "move"; stockItemId: number; locationId: number; binId: number }
    | null
  >(null);
  const [error, setError] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["receiving-desk"] });
  const folders = [
    ...view.locations.map((row) => ({ id: `loc-${row.id}`, parentId: null, name: `${row.code} ${row.name}` })),
    ...view.bins.map((row) => ({ id: `bin-${row.id}`, parentId: `loc-${row.locationId}`, name: row.code })),
  ];
  const tree = buildFolderTree(folders, view.onHand, {
    folderId: (row) => `bin-${row.binId}`,
    keepEmpty: true,
  });
  return (
    <div className="grid gap-3" data-help="receiving-inventory" data-testid="receiving-inventory">
      {view.level !== "view" ? (
        <Button type="button" size="sm" className="w-fit" onClick={() => setDialog({ type: "location" })}>Add location</Button>
      ) : null}
      <Tree
        label="Inventory"
        testId="receiving-bins"
        roots={tree.roots}
        loose={tree.loose}
        leafId={(row) => `${row.stockItemId}-${row.binId}`}
        leafLabel={(row) => row.partNumber || row.description}
        empty="No bins yet."
        folderMoreTestId="receiving-bin-more"
        onFolderMenu={(point, branch) => {
          const items: ContextMenuItem[] = [];
          if (branch.id.startsWith("loc-")) {
            const locationId = Number(branch.id.slice(4));
            for (const item of locationMenu(view.level)) {
              items.push({ id: item.id, label: item.label, separator: item.separator, onSelect: () => setDialog({ type: "bin", locationId }) });
            }
          }
          if (branch.id.startsWith("bin-")) {
            const bin = view.bins.find((row) => row.id === Number(branch.id.slice(4)));
            if (!bin) return;
            const sample = view.onHand.find((row) => row.binId === bin.id);
            for (const item of binMenu(view.level)) {
              if (!sample && item.id !== "cycle") continue;
              items.push({
                id: item.id,
                label: item.label,
                separator: item.separator,
                onSelect: () => {
                  if (!sample) return;
                  setDialog({ type: item.id === "cycle" ? "cycle" : item.id === "move" ? "move" : "adjust", stockItemId: sample.stockItemId, locationId: bin.locationId, binId: bin.id });
                },
              });
            }
          }
          if (!items.length) return;
          setMenu({ x: point.clientX, y: point.clientY, items });
        }}
        renderLeaf={(row) => (
          <span className="flex items-center gap-2 text-sm">
            <span>{row.partNumber || row.description}</span>
            <span className="text-sm">{formatQty(row.qty)} {row.unit}</span>
            {row.materialId != null ? <span className="text-muted">Material {row.materialId}</span> : null}
          </span>
        )}
      />
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="receiving-bin-menu" onClose={() => setMenu(null)} /> : null}
      {dialog?.type === "location" ? (
        <PlaceDialog
          label="Add location"
          action="Add location"
          onClose={() => setDialog(null)}
          onSave={async (code, name) => {
            const saved = await saveLocationFile({ data: { code, name, notes: "" } });
            if (isModuleNotFound(saved)) return setError("Not found");
            setDialog(null);
            await refresh();
          }}
        />
      ) : null}
      {dialog?.type === "bin" ? (
        <PlaceDialog
          label="Add bin"
          action="Add bin"
          onClose={() => setDialog(null)}
          onSave={async (code, name) => {
            const saved = await saveBinFile({ data: { locationId: dialog.locationId, code, name } });
            if (isModuleNotFound(saved)) return setError("Not found");
            setDialog(null);
            await refresh();
          }}
        />
      ) : null}
      {dialog && (dialog.type === "adjust" || dialog.type === "cycle" || dialog.type === "move") ? (
        <StockDialog
          mode={dialog.type}
          bins={view.bins}
          locations={view.locations}
          onClose={() => setDialog(null)}
          onSave={async (body) => {
            if (dialog.type === "move") {
              const saved = await moveStockFile({
                data: {
                  stockItemId: dialog.stockItemId,
                  fromLocationId: dialog.locationId,
                  fromBinId: dialog.binId,
                  toLocationId: body.locationId,
                  toBinId: body.binId,
                  qty: body.qty,
                },
              });
              if (isModuleNotFound(saved)) return setError("Not found");
            } else if (dialog.type === "cycle") {
              const saved = await requestCycleCountFile({
                data: { stockItemId: dialog.stockItemId, locationId: dialog.locationId, binId: dialog.binId, counted: body.qty, note: body.note },
              });
              if (isModuleNotFound(saved)) return setError("Not found");
            } else {
              const saved = await requestStockAdjustFile({
                data: { stockItemId: dialog.stockItemId, locationId: dialog.locationId, binId: dialog.binId, qty: body.qty, note: body.note, reason: "adjust" },
              });
              if (isModuleNotFound(saved)) return setError("Not found");
            }
            setDialog(null);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function PlaceDialog({ label, action, onClose, onSave }: { label: string; action: string; onClose: () => void; onSave: (code: string, name: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  return (
    <Dialog label={label} onClose={onClose}>
      <Label className="w-fit">Code
        <Input className="w-24" value={code} onChange={(event) => setCode(event.target.value)} />
      </Label>
      <Label className="w-fit">Name
        <Input className="w-72" value={name} onChange={(event) => setName(event.target.value)} />
      </Label>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button type="button" className="w-fit" onClick={() => void onSave(code, name).catch((err) => setError(noteOf(err)))}>{action}</Button>
    </Dialog>
  );
}

function StockDialog({
  mode,
  bins,
  locations,
  onClose,
  onSave,
}: {
  mode: "adjust" | "cycle" | "move";
  bins: View["bins"];
  locations: View["locations"];
  onClose: () => void;
  onSave: (body: { qty: number; note: string; locationId: number; binId: number }) => Promise<void>;
}) {
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [locationId, setLocationId] = useState(locations[0]?.id ?? 0);
  const choices = bins.filter((bin) => bin.locationId === locationId);
  const [binId, setBinId] = useState(choices[0]?.id ?? 0);
  const [error, setError] = useState("");
  const title = mode === "cycle" ? "Cycle count" : mode === "move" ? "Move" : "Adjust";
  return (
    <Dialog label={title} onClose={onClose}>
      <p className="text-sm">{mode === "cycle" ? "Counted quantity. The difference waits on Approvals." : mode === "adjust" ? "Signed quantity. It waits on Approvals." : "Quantity to move into another bin."}</p>
      <Label className="w-fit">{mode === "cycle" ? "Counted" : "Qty"}
        <Input className="w-24" inputMode="decimal" value={qty} onChange={(event) => setQty(event.target.value)} />
      </Label>
      {mode === "move" ? (
        <>
          <Label className="w-fit">To location
            <Select className="w-72" value={String(locationId)} onChange={(event) => {
              const next = Number(event.target.value);
              setLocationId(next);
              setBinId(bins.find((bin) => bin.locationId === next)?.id ?? 0);
            }}>
              {locations.map((row) => <option key={row.id} value={row.id}>{row.code}</option>)}
            </Select>
          </Label>
          <Label className="w-fit">To bin
            <Select className="w-72" value={String(binId)} onChange={(event) => setBinId(Number(event.target.value))}>
              {choices.map((row) => <option key={row.id} value={row.id}>{row.code}</option>)}
            </Select>
          </Label>
        </>
      ) : (
        <Label className="w-fit">Note
          <Input className="w-72" value={note} onChange={(event) => setNote(event.target.value)} />
        </Label>
      )}
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <Button
        type="button"
        className="w-fit"
        onClick={() => void onSave({ qty: Number(qty), note, locationId, binId }).catch((err) => setError(noteOf(err)))}
      >
        {mode === "move" ? "Move" : "Ask approval"}
      </Button>
    </Dialog>
  );
}

function Ledger({ view }: { view: View }) {
  const qc = useQueryClient();
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [dialog, setDialog] = useState<"import" | "delete" | null>(null);
  const [error, setError] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["receiving-desk"] });
  const tree = buildFolderTree(
    [{ id: "moves", parentId: null, name: "Movements" }],
    view.ledger,
    { folderId: () => "moves", keepEmpty: true },
  );
  return (
    <div className="grid gap-3" data-help="receiving-ledger" data-testid="receiving-ledger">
      <Tree
        label="Stock ledger"
        testId="receiving-ledger-tree"
        roots={tree.roots}
        loose={tree.loose}
        leafId={(row) => String(row.id)}
        leafLabel={(row) => `${ledgerKindLabel(row.kind)} ${row.partNumber || row.description}`}
        empty="No movements yet."
        folderMoreTestId="receiving-ledger-more"
        onFolderMenu={(point) => {
          const items = ledgerMenu(view.level).map((item) => ({
            id: item.id,
            label: item.label,
            separator: item.separator,
            onSelect: () => setDialog(item.id === "import" ? "import" : "delete"),
          }));
          if (!items.length) return;
          setMenu({ x: point.clientX, y: point.clientY, items });
        }}
        renderLeaf={(row) => (
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <span>{ledgerKindLabel(row.kind)}</span>
            <span>{row.partNumber || row.description}</span>
            <span className="text-sm">{formatQty(row.qty)}</span>
            <span>{row.locationCode}{row.binCode ? ` / ${row.binCode}` : ""}</span>
            <span className="text-muted">{row.at ? formatDeviceDateTime(new Date(row.at)) : ""}</span>
          </span>
        )}
      />
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="receiving-ledger-menu" onClose={() => setMenu(null)} /> : null}
      {dialog === "import" ? (
        <ImportDialog
          onClose={() => setDialog(null)}
          onDone={async () => {
            setDialog(null);
            await refresh();
          }}
        />
      ) : null}
      {dialog === "delete" ? (
        <DeleteDialog
          ids={view.ledger.map((row) => row.id)}
          onClose={() => setDialog(null)}
          onDone={async () => {
            setDialog(null);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [text, setText] = useState("CB-1|Breaker|4|DOCK|A1|ea");
  const [error, setError] = useState("");
  return (
    <Dialog label="Import stock" onClose={onClose}>
      <p className="text-sm">part, description, quantity, location, bin, unit. One line each.</p>
      <Textarea className="w-fit" rows={4} value={text} onChange={(event) => setText(event.target.value)} />
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <StepUpButton
        label="Import stock"
        action="receiving.stock-import"
        scope="stock-import"
        idPrefix="recv-import"
        onGranted={(grantId) => {
          void importStockFile({ data: { text, grantId } }).then(async (saved) => {
            if (isModuleNotFound(saved)) {
              setError("Not found");
              return;
            }
            await onDone();
          }).catch((err: unknown) => setError(noteOf(err)));
        }}
      />
    </Dialog>
  );
}

function DeleteDialog({ ids, onClose, onDone }: { ids: number[]; onClose: () => void; onDone: () => Promise<void> }) {
  const [error, setError] = useState("");
  return (
    <Dialog label="Delete ledger rows" onClose={onClose}>
      <p className="text-sm">{ids.length} movement{ids.length === 1 ? "" : "s"} on this list. The ledger does not edit a row in place.</p>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      <StepUpButton
        label="Delete ledger rows"
        action="receiving.ledger-delete"
        scope="ledger"
        idPrefix="recv-ledger"
        danger
        ready={ids.length > 0}
        onGranted={(grantId) => {
          void deleteLedgerFile({ data: { ids, grantId } }).then(async (saved) => {
            if (isModuleNotFound(saved)) {
              setError("Not found");
              return;
            }
            await onDone();
          }).catch((err: unknown) => setError(noteOf(err)));
        }}
      />
    </Dialog>
  );
}
