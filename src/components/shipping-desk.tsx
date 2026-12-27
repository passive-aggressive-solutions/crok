import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DeskHelpButton } from "@/components/crok-helper";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog, Popover } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { StatusDot } from "@/components/ui/status-dot";
import { StepUpButton } from "@/components/step-up-button";
import { ShippingPrint } from "@/components/shipping-print";
import { cn } from "@/lib/cn";
import { isModuleNotFound } from "@/lib/module-gate";
import {
  addShipmentLineFile,
  addShipmentPackageFile,
  addShipmentPodFile,
  addShipmentTrackingFile,
  cancelShipmentFile,
  createShipmentFile,
  deleteShipmentsFile,
  deliverShipmentFile,
  importShipmentsFile,
  listShipmentNoticesFile,
  listShipmentPodFile,
  packShipmentFile,
  readShippingDeskFile,
  shipShipmentFile,
} from "@/lib/manufacturing/shipping-api";
import { POD_FILE_BYTES, shipmentFolderMenu, shipmentLeafMenu, shipmentStatusMark, type ShipmentSource, type ShipToKind } from "@/lib/manufacturing/shipping-core";
import { buildFolderTree, type Branch } from "@/lib/ui/tree";
import { Tree } from "@/components/ui/tree";

type Desk = Awaited<ReturnType<typeof readShippingDeskFile>>;
type View = Exclude<Desk, { status: 404 }>;
type Row = View["shipments"][number];

const STATUSES = [
  ["draft", "Draft"],
  ["packed", "Packed"],
  ["shipped", "Shipped"],
  ["delivered", "Delivered"],
  ["cancelled", "Cancelled"],
] as const;

export function ShippingDesk() {
  const desk = useQuery({ queryKey: ["shipping-desk"], queryFn: () => readShippingDeskFile() });
  const [tab, setTab] = useState<"desk" | "notices">("desk");
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const [focus, setFocus] = useState<{ x: number; y: number; row: Row } | null>(null);
  const [print, setPrint] = useState<{ id: number; kind: "pack" | "bol" } | null>(null);
  const [note, setNote] = useState("");
  const query = useQueryClient();

  useEffect(() => {
    if (!desk.data || isModuleNotFound(desk.data) || focus) return;
    const id = Number(new URLSearchParams(window.location.search).get("shipment"));
    const row = desk.data.shipments.find((item) => item.id === id);
    if (row) setFocus({ x: 24, y: 80, row });
  }, [desk.data, focus]);

  if (desk.isLoading) return <p className="p-4 text-sm text-muted">Loading</p>;
  if (!desk.data || isModuleNotFound(desk.data)) return <p className="p-4 text-sm text-muted">Not found</p>;
  const view = desk.data;
  const refresh = async () => {
    await query.invalidateQueries({ queryKey: ["shipping-desk"] });
    await query.invalidateQueries({ queryKey: ["shipping-notices"] });
  };
  const live = (id: number) => view.shipments.find((item) => item.id === id) ?? null;

  const openMenu = (point: MenuPoint, row: Row | null) => {
    const items = (row ? shipmentLeafMenu(view.level, row.status) : shipmentFolderMenu(view.level)).map((item) => ({
      id: item.id,
      label: item.label,
      separator: item.separator,
      onSelect: () => {
        if (item.id === "new") setCreating(true);
        else if (row && item.id === "open") setFocus({ x: point.clientX, y: point.clientY, row });
        else if (row && item.id === "print-pack") setPrint({ id: row.id, kind: "pack" });
        else if (row && item.id === "print-bol") setPrint({ id: row.id, kind: "bol" });
        else if (row && item.id === "pack") void packShipmentFile({ data: { id: row.id } }).then(refresh);
        else if (row && item.id === "ship") void shipShipmentFile({ data: { id: row.id } }).then(refresh).catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not ship"));
        else if (row && item.id === "deliver") void deliverShipmentFile({ data: { id: row.id } }).then(refresh);
        else if (row && item.id === "void") void cancelShipmentFile({ data: { id: row.id } }).then(refresh);
        else if (row && item.id === "delete") void deleteShipmentsFile({ data: { ids: [row.id], bulk: false } }).then(refresh);
      },
    }));
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };

  const folders = STATUSES.map(([id, name]) => ({ id, parentId: "outgoing", name }));
  const tree = buildFolderTree(
    [{ id: "outgoing", parentId: null, name: "Outgoing" }, ...folders],
    view.shipments,
    { folderId: (row) => row.status, keepEmpty: true },
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" data-testid="shipping-desk">
      <div className="flex items-center gap-2">
        <h1 className="font-display text-lg font-semibold tracking-tight">Shipping</h1>
        <DeskHelpButton testId="shipping-help" />
      </div>
      {view.level === "admin" ? <ShipmentImport onChanged={refresh} /> : null}
      {view.stockNote ? <p className="text-sm">{view.stockNote}</p> : null}
      {view.manufactureNote ? <p className="text-sm">{view.manufactureNote}</p> : null}
      <div role="tablist" aria-label="Shipping" className="flex shrink-0 flex-wrap items-end gap-1">
        {(["desk", "notices"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={cn("h-8 rounded-t-sm border border-b-0 px-3 text-sm", tab === id ? "border-border bg-surface text-fg" : "border-transparent text-muted")}
            onClick={() => setTab(id)}
          >
            {id === "desk" ? "Desk" : "Notices"}
          </button>
        ))}
      </div>
      {tab === "desk" ? (
        <div data-help="shipping-tree" data-testid="shipping-tree">
          <Tree
            label="Shipping"
            testId="shipping-folders"
            roots={tree.roots}
            loose={tree.loose}
            leafId={(row) => String(row.id)}
            leafLabel={(row) => row.number}
            empty="Nothing in this folder."
            folderMoreTestId="shipping-folder-more"
            leafMoreTestId="shipping-row-more"
            onFolderMenu={(point, branch: Branch<Row>) => {
              if (branch.id === "outgoing" || STATUSES.some(([id]) => id === branch.id)) openMenu(point, null);
            }}
            onLeafMenu={(point, row) => openMenu(point, row)}
            onActivateLeaf={(row) => setFocus({ x: 24, y: 80, row })}
            renderLeaf={(row) => {
              const mark = shipmentStatusMark(row.status);
              return (
                <>
                  <span className="font-display text-sm font-semibold tracking-tight">{row.number}</span>
                  <span className="min-w-0 flex-1 truncate">{row.shipToName || row.jobLabel || "Shipment"}</span>
                  <StatusDot tone={mark.tone} label={mark.label} />
                  <span className="w-fit text-sm">{mark.label}</span>
                </>
              );
            }}
          />
        </div>
      ) : (
        <Notices />
      )}
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="shipping-menu" onClose={() => setMenu(null)} /> : null}
      {creating ? (
        <NewShipment
          view={view}
          onClose={() => setCreating(false)}
          onCreated={async (row) => {
            setCreating(false);
            await refresh();
            setFocus({ x: 24, y: 80, row });
          }}
        />
      ) : null}
      {focus && live(focus.row.id) ? (
        <ShipmentDetail
          view={view}
          row={live(focus.row.id)!}
          x={focus.x}
          y={focus.y}
          onClose={() => setFocus(null)}
          onPrint={(kind) => setPrint({ id: focus.row.id, kind })}
          onChanged={refresh}
        />
      ) : null}
      {print ? <ShippingPrint id={print.id} kind={print.kind} onClose={() => setPrint(null)} /> : null}
    </div>
  );
}

function ShipmentImport({ onChanged }: { onChanged: () => Promise<void> }) {
  const [error, setError] = useState("");
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Label className="w-fit">Import
        <Input className="w-fit" type="file" accept=".csv,text/csv" data-testid="shipping-import" />
      </Label>
      <StepUpButton
        label="Import"
        action="shipping.import"
        scope="shipments"
        idPrefix="ship-import"
        onGranted={(grantId) => {
          const input = document.querySelector<HTMLInputElement>("[data-testid=shipping-import]");
          const file = input?.files?.[0];
          if (!file) {
            setError("Choose a CSV first.");
            return;
          }
          const reader = new FileReader();
          reader.onload = () => {
            const raw = String(reader.result ?? "");
            const bytes = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
            void importShipmentsFile({ data: { filename: file.name, bytes, grantId } })
              .then(onChanged)
              .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not import"));
          };
          reader.readAsDataURL(file);
        }}
      />
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  );
}

function Notices() {
  const notices = useQuery({ queryKey: ["shipping-notices"], queryFn: () => listShipmentNoticesFile() });
  if (notices.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!notices.data || isModuleNotFound(notices.data)) return <p className="text-sm text-muted">Not found</p>;
  return (
    <div data-testid="shipping-notices" className="grid gap-2">
      {notices.data.length ? notices.data.map((row) => (
        <a key={row.id} href={row.href} className="grid gap-1 rounded-sm border border-border p-2 text-sm" data-testid="shipping-notice">
          <span>{row.statusLabel}</span>
          <span>{row.title}</span>
          {row.detail ? <span className="text-muted">{row.detail}</span> : null}
        </a>
      )) : <p className="text-sm text-muted">No shipment notices yet.</p>}
    </div>
  );
}

function NewShipment({ view, onClose, onCreated }: { view: View; onClose: () => void; onCreated: (row: Row) => Promise<void> }) {
  const [source, setSource] = useState<ShipmentSource>(view.manufactureOpen ? "wo" : "adhoc");
  const [workOrderId, setWorkOrderId] = useState("");
  const [jobId, setJobId] = useState("");
  const [carrier, setCarrier] = useState("");
  const [service, setService] = useState("");
  const [shipToKind, setShipToKind] = useState<ShipToKind>(view.manufactureOpen ? "job_site" : "free");
  const [shipToName, setShipToName] = useState("");
  const [shipToLine1, setShipToLine1] = useState("");
  const [description, setDescription] = useState("");
  const [qty, setQty] = useState("1");
  const [stockKey, setStockKey] = useState("");
  const [error, setError] = useState("");
  const ready = source === "wo" ? Boolean(workOrderId) : source === "job" ? Boolean(jobId) : description.trim().length > 0;
  const stock = stockKey ? view.stock.find((item) => `${item.stockItemId}:${item.binId}` === stockKey) : null;
  return (
    <Dialog label="New shipment" onClose={onClose}>
      <div data-testid="shipping-new" className="grid gap-2">
        <Label className="w-fit">From
          <Select className="w-36" value={source} onChange={(event) => setSource(event.target.value as ShipmentSource)}>
            {view.manufactureOpen ? <option value="wo">Work order</option> : null}
            <option value="job">Job</option>
            <option value="adhoc">Ad hoc</option>
          </Select>
        </Label>
        {source === "wo" ? (
          <Label className="w-fit">Work order
            <Select className="w-72" value={workOrderId} onChange={(event) => setWorkOrderId(event.target.value)}>
              <option value="">Choose</option>
              {view.completedOrders.map((order) => (
                <option key={order.id} value={order.id}>{order.number || order.title}</option>
              ))}
            </Select>
          </Label>
        ) : null}
        {source === "job" ? (
          <Label className="w-fit">Job
            <Select className="w-72" value={jobId} onChange={(event) => setJobId(event.target.value)}>
              <option value="">Choose</option>
              {view.jobs.map((job) => (
                <option key={job.id} value={job.id}>{job.number} {job.name}</option>
              ))}
            </Select>
          </Label>
        ) : null}
        <Label className="w-fit">Carrier
          <Input className="w-32" value={carrier} onChange={(event) => setCarrier(event.target.value)} />
        </Label>
        <Label className="w-fit">Service
          <Input className="w-32" value={service} onChange={(event) => setService(event.target.value)} />
        </Label>
        <Label className="w-fit">Ship to
          <Select className="w-36" value={shipToKind} onChange={(event) => setShipToKind(event.target.value as ShipToKind)}>
            <option value="job_site">Job site</option>
            <option value="customer">Customer</option>
            <option value="free">Free text</option>
          </Select>
        </Label>
        <Label className="w-fit">Name
          <Input className="w-72" value={shipToName} onChange={(event) => setShipToName(event.target.value)} />
        </Label>
        <Label className="w-fit">Address
          <Input className="w-72" value={shipToLine1} onChange={(event) => setShipToLine1(event.target.value)} />
        </Label>
        {source !== "wo" ? (
          <>
            <Label className="w-fit">Line
              <Input className="w-72" value={description} onChange={(event) => setDescription(event.target.value)} />
            </Label>
            <Label className="w-fit">Qty
              <Input className="w-20" inputMode="decimal" value={qty} onChange={(event) => setQty(event.target.value)} />
            </Label>
          </>
        ) : null}
        {view.stockLive && view.stock.length ? (
          <Label className="w-fit">Stock
            <Select className="w-72" value={stockKey} onChange={(event) => setStockKey(event.target.value)}>
              <option value="">Description only</option>
              {view.stock.map((item) => (
                <option key={`${item.stockItemId}:${item.binId}`} value={`${item.stockItemId}:${item.binId}`}>
                  {item.partNumber || item.description} {item.binCode} ({item.qty})
                </option>
              ))}
            </Select>
          </Label>
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Button
          type="button"
          className="w-fit"
          disabled={!ready}
          onClick={() => {
            const line = description.trim() || stock
              ? [{
                  description: description.trim() || stock?.description || "Line",
                  qty: Number(qty) || 1,
                  unit: stock?.unit || "ea",
                  partNumber: stock?.partNumber,
                  stockItemId: stock?.stockItemId ?? null,
                  binId: stock?.binId ?? null,
                }]
              : [];
            void createShipmentFile({
              data: {
                source,
                workOrderId: workOrderId ? Number(workOrderId) : null,
                jobId: jobId ? Number(jobId) : null,
                workOrderIds: [],
                carrier,
                service,
                shipToKind,
                shipToName,
                shipToLine1,
                shipToLine2: "",
                shipToCity: "",
                shipToRegion: "",
                shipToPostal: "",
                note: "",
                lines: line,
              },
            }).then(async (result) => {
              if (isModuleNotFound(result)) {
                setError("Not found");
                return;
              }
              await onCreated(result);
            }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not create"));
          }}
        >
          Create
        </Button>
      </div>
    </Dialog>
  );
}

function ShipmentDetail({
  view,
  row,
  x,
  y,
  onClose,
  onPrint,
  onChanged,
}: {
  view: View;
  row: Row;
  x: number;
  y: number;
  onClose: () => void;
  onPrint: (kind: "pack" | "bol") => void;
  onChanged: () => Promise<void>;
}) {
  const [tab, setTab] = useState<"goods" | "pack" | "proof">("pack");
  const [track, setTrack] = useState("");
  const [label, setLabel] = useState("1");
  const [weight, setWeight] = useState("");
  const [length, setLength] = useState("");
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [description, setDescription] = useState("");
  const [qty, setQty] = useState("1");
  const [error, setError] = useState("");
  const canEdit = view.level === "edit" || view.level === "admin";
  const admin = view.level === "admin";
  const pod = useQuery({
    queryKey: ["shipment-pod", row.id],
    queryFn: () => listShipmentPodFile({ data: { shipmentId: row.id } }),
    enabled: tab === "proof",
  });
  const query = useQueryClient();
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : "Could not save");
  return (
    <Popover wide x={x} y={y} label={row.number} onClose={onClose}>
      <div data-testid="shipping-detail" className="grid gap-2">
        <h2 className="font-display text-base font-semibold tracking-tight">{row.number}</h2>
        <p className="flex w-fit items-center gap-2">
          <StatusDot tone={shipmentStatusMark(row.status).tone} label={shipmentStatusMark(row.status).label} />
          <span>{row.statusLabel}</span>
        </p>
        <p>{row.jobLabel || row.shipToName || "No job"}</p>
        <div role="tablist" aria-label="Shipment" className="flex flex-wrap gap-1">
          {(["goods", "pack", "proof"] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={cn("h-8 w-fit rounded-sm border px-2 text-sm", tab === id ? "border-border bg-surface" : "border-transparent text-muted")} onClick={() => setTab(id)}>
              {id === "goods" ? "Goods" : id === "pack" ? "Pack" : "Proof"}
            </button>
          ))}
        </div>
        {tab === "goods" ? (
          <div className="grid gap-1">
            {row.lines.map((line) => (
              <p key={line.id}>{line.partNumber ? `${line.partNumber} ` : ""}{line.description} {line.qty} {line.unit}</p>
            ))}
            {canEdit && row.status === "draft" ? (
              <>
                <Label className="w-fit">Line
                  <Input className="w-72" value={description} onChange={(event) => setDescription(event.target.value)} />
                </Label>
                <Label className="w-fit">Qty
                  <Input className="w-20" inputMode="decimal" value={qty} onChange={(event) => setQty(event.target.value)} />
                </Label>
                <Button type="button" className="w-fit" disabled={!description.trim()} onClick={() => {
                  void addShipmentLineFile({ data: { shipmentId: row.id, line: { description, qty: Number(qty) || 1, unit: "ea" } } }).then(onChanged).catch(fail);
                }}>Add line</Button>
              </>
            ) : null}
          </div>
        ) : null}
        {tab === "pack" ? (
          <div className="grid gap-2" data-testid="shipping-packages">
            <div data-testid="shipping-tracking">
              {row.tracking.map((item) => <p key={item.id}>{item.trackingNumber}</p>)}
              {canEdit && row.status !== "delivered" && row.status !== "cancelled" ? (
                <Label className="w-fit">Tracking
                  <Input className="w-72" value={track} onChange={(event) => setTrack(event.target.value)} />
                </Label>
              ) : null}
              {canEdit && track.trim() ? (
                <Button type="button" className="w-fit" onClick={() => {
                  void addShipmentTrackingFile({ data: { shipmentId: row.id, trackingNumber: track } }).then(async () => {
                    setTrack("");
                    await onChanged();
                  }).catch(fail);
                }}>Add tracking</Button>
              ) : null}
            </div>
            {row.packages.map((item) => (
              <p key={item.id}>{item.label || "Package"} {item.weight} {item.weightUnit} {item.length} x {item.width} x {item.height} {item.dimUnit}</p>
            ))}
            {canEdit && (row.status === "draft" || row.status === "packed") ? (
              <>
                <Label className="w-fit">Package
                  <Input className="w-16" value={label} onChange={(event) => setLabel(event.target.value)} />
                </Label>
                <Label className="w-fit">Weight lb
                  <Input className="w-20" inputMode="decimal" value={weight} onChange={(event) => setWeight(event.target.value)} />
                </Label>
                <Label className="w-fit">L
                  <Input className="w-16" inputMode="decimal" value={length} onChange={(event) => setLength(event.target.value)} />
                </Label>
                <Label className="w-fit">W
                  <Input className="w-16" inputMode="decimal" value={width} onChange={(event) => setWidth(event.target.value)} />
                </Label>
                <Label className="w-fit">H
                  <Input className="w-16" inputMode="decimal" value={height} onChange={(event) => setHeight(event.target.value)} />
                </Label>
                <Button type="button" className="w-fit" disabled={weight === ""} onClick={() => {
                  void addShipmentPackageFile({
                    data: {
                      shipmentId: row.id,
                      label,
                      weight: Number(weight) || 0,
                      weightUnit: "lb",
                      length: Number(length) || 0,
                      width: Number(width) || 0,
                      height: Number(height) || 0,
                      dimUnit: "in",
                    },
                  }).then(onChanged).catch(fail);
                }}>Add package</Button>
              </>
            ) : null}
          </div>
        ) : null}
        {tab === "proof" ? (
          <div data-testid="shipping-pod" className="grid gap-2">
            {pod.data && !isModuleNotFound(pod.data) ? pod.data.map((file) => <p key={file.id}>{file.filename}</p>) : null}
            {canEdit && (row.status === "shipped" || row.status === "delivered") ? (
              <Label className="w-fit">Proof photo
                <Input className="w-fit" type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.pdf" data-testid="shipping-pod-file" onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  if (file.size > POD_FILE_BYTES) {
                    setError("That file is over 8 MB.");
                    return;
                  }
                  const reader = new FileReader();
                  reader.onload = () => {
                    const raw = String(reader.result ?? "");
                    const bytes = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
                    void addShipmentPodFile({ data: { shipmentId: row.id, filename: file.name, bytes } }).then(async (saved) => {
                      if (isModuleNotFound(saved)) setError("Not found");
                      else await query.invalidateQueries({ queryKey: ["shipment-pod", row.id] });
                    }).catch(fail);
                  };
                  reader.readAsDataURL(file);
                }} />
              </Label>
            ) : <p>Proof is added after the shipment ships.</p>}
          </div>
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" className="w-fit" onClick={() => onPrint("pack")}>Print packing list</Button>
          <Button type="button" className="w-fit" onClick={() => onPrint("bol")}>Print bill of lading</Button>
          {canEdit && row.status === "draft" ? <Button type="button" className="w-fit" onClick={() => void packShipmentFile({ data: { id: row.id } }).then(onChanged).catch(fail)}>Pack</Button> : null}
          {admin && row.status === "packed" ? <Button type="button" className="w-fit" onClick={() => void shipShipmentFile({ data: { id: row.id } }).then(onChanged).catch(fail)}>Ship</Button> : null}
          {admin && row.status === "packed" ? (
            <StepUpButton label="Ship anyway" action="stock.negative-override" scope={`ship:${row.id}`} idPrefix="ship-override" onGranted={(grantId) => {
              void shipShipmentFile({ data: { id: row.id, override: true, grantId } }).then(onChanged).catch(fail);
            }} />
          ) : null}
          {admin && row.status === "shipped" ? <Button type="button" className="w-fit" onClick={() => void deliverShipmentFile({ data: { id: row.id } }).then(onChanged).catch(fail)}>Mark delivered</Button> : null}
          <Button type="button" className="w-fit" onClick={onClose}>Close</Button>
        </div>
        {row.stockNote ? <p>{row.stockNote}</p> : null}
      </div>
    </Popover>
  );
}
