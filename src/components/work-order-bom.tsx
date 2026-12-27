import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ContextMenu, menuPointFromButton, menuRowHandlers, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { placeDestructiveLast } from "@/lib/ui/context-menu";
import { Dialog, Popover } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { StepUpButton } from "@/components/step-up-button";
import { StatusDot, type StatusTone } from "@/components/ui/status-dot";
import {
  assignShellToWorkOrderFile,
  createShortageRequestsFile,
  deleteWorkOrderBomFile,
  listKitShellsFile,
  listPickBinsFile,
  pickWorkOrderBomFile,
  readWorkOrderBomFile,
  searchHandoffTargetsFile,
  sendToManufacturingFile,
} from "@/lib/manufacturing/api";
import { groupByVendor, readyToBuild, shortageCsv, shortageVisible, showPurchaseRequest, type ShortageCsvRow } from "@/lib/manufacturing/supply-core";
import { isModuleNotFound } from "@/lib/module-gate";

type KitLine = {
  id: number;
  description: string;
  partNumber: string;
  qty: number;
  unit: string;
  pickedQty: number;
  shortQty: number;
  onHand: number;
  tone: StatusTone;
  vendor?: string;
  supplyRequestId?: number | null;
  supplyText?: string;
};

type Target = {
  id: number;
  label: string;
  projectId: number | null;
  fieldJobId: number | null;
  shellId: number | null;
};

const TONE_LABEL = { ok: "Covered", warn: "Short", danger: "Short", info: "Info", muted: "Open", off: "Off" } as const;

function linesOf(data: unknown): KitLine[] {
  if (!data || isModuleNotFound(data) || typeof data !== "object" || !("lines" in data)) return [];
  return (data as { lines: KitLine[] }).lines;
}

function purchasingOpenOf(data: unknown): boolean {
  return Boolean(data && typeof data === "object" && "purchasingOpen" in data && (data as { purchasingOpen?: boolean }).purchasingOpen);
}

export function WorkOrderBomPanel({
  workOrderId,
  projectId,
  canEdit,
  mode,
  workOrderLabel = "",
  jobLabel = "",
}: {
  workOrderId: number;
  projectId: number | null;
  canEdit: boolean;
  mode: "bom" | "short";
  workOrderLabel?: string;
  jobLabel?: string;
}) {
  const query = useQueryClient();
  const bom = useQuery({
    queryKey: ["work-order-bom", workOrderId],
    queryFn: () => readWorkOrderBomFile({ data: { workOrderId } }),
  });
  const shells = useQuery({
    queryKey: ["kit-shells", projectId],
    queryFn: () => listKitShellsFile({ data: { projectId: projectId! } }),
    enabled: mode === "bom" && projectId != null,
  });
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [pick, setPick] = useState<{ x: number; y: number; line: KitLine } | null>(null);
  const [note, setNote] = useState("");
  const [pendingShell, setPendingShell] = useState<number | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [requestLines, setRequestLines] = useState<KitLine[] | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = linesOf(bom.data);
  const purchasingOpen = purchasingOpenOf(bom.data);
  const canRequest = showPurchaseRequest(purchasingOpen, canEdit ? "edit" : "view");
  const shown = mode === "short"
    ? rows.filter((line) => shortageVisible({
      qty: line.qty,
      pickedQty: line.pickedQty,
      shortQty: line.shortQty,
      supplyRequestId: line.supplyRequestId ?? null,
    }))
    : rows;
  const ready = mode === "short" && readyToBuild(rows);
  const shellRows = !shells.data || isModuleNotFound(shells.data) ? [] : shells.data;

  const refresh = () => query.invalidateQueries({ queryKey: ["work-order-bom", workOrderId] });

  const openPick = (point: MenuPoint, line: KitLine) => {
    if (!canEdit) return;
    setPick({ x: point.clientX, y: point.clientY, line });
  };

  const removeOne = (line: KitLine) => {
    void deleteWorkOrderBomFile({ data: { workOrderId, lineIds: [line.id], bulk: false } })
      .then((result) => {
        if (isModuleNotFound(result)) setNote("Not found");
        else void refresh();
      })
      .catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not remove"));
  };

  return (
    <div data-testid="manufacture-bom" data-help="manufacture-bom" className="grid gap-2">
      {mode === "bom" && canEdit && projectId != null ? (
        <div
          className="flex flex-wrap gap-1"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const id = Number(event.dataTransfer.getData("text/plain"));
            if (id) setPendingShell(id);
          }}
        >
          {shellRows.map((shell) => (
            <button
              key={shell.id}
              type="button"
              draggable
              className="w-fit rounded-sm border border-border bg-raised px-2 py-1 text-xs"
              onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", String(shell.id));
                event.dataTransfer.effectAllowed = "copy";
              }}
            >
              {shell.name}
            </button>
          ))}
          {pendingShell != null ? (
            <StepUpButton
              label="Import shell"
              action="manufacture.bom-import"
              scope={`shell:${workOrderId}:${pendingShell}`}
              idPrefix="bom-shell"
              onGranted={(grantId) => {
                const shellId = pendingShell;
                setPendingShell(null);
                void assignShellToWorkOrderFile({ data: { workOrderId, shellId, grantId } })
                  .then((result) => {
                    if (isModuleNotFound(result)) setNote("Not found");
                    else void refresh();
                  })
                  .catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not import"));
              }}
            />
          ) : null}
        </div>
      ) : null}
      {mode === "short" ? (
        <div className="flex flex-wrap gap-1" data-testid="manufacture-shortage">
          {canRequest ? (
            <Button
              type="button"
              size="sm"
              className="w-fit"
              data-testid="manufacture-create-pr"
              disabled={busy || picked.length === 0}
              onClick={() => setRequestLines(shown.filter((line) => picked.includes(line.id)))}
            >
              Create purchase request
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="w-fit"
            data-testid="manufacture-shortage-csv"
            disabled={shown.length === 0}
            onClick={() => downloadShortageCsv(shown, workOrderLabel, jobLabel)}
          >
            Export CSV
          </Button>
        </div>
      ) : null}
      {shown.length === 0 ? (
        <p className="text-muted">{mode === "short" ? (ready ? "No shortages. Ready to build." : "No shortages.") : "No kit lines yet. Send an estimate, or drop a shell here."}</p>
      ) : (
        shown.map((line) => (
          <div
            key={line.id}
            tabIndex={0}
            className="flex items-center gap-2"
            {...(canEdit || canRequest ? menuRowHandlers((point) => {
              const items: ContextMenuItem[] = [];
              if (canEdit) {
                items.push({ id: "pick", label: "Pick", onSelect: () => openPick(point, line) });
                items.push({ id: "remove", label: "Remove", onSelect: () => removeOne(line) });
              }
              if (canRequest && mode === "short") {
                items.push({ id: "create-pr", label: "Create purchase request", onSelect: () => setRequestLines([line]) });
              }
              if (!items.length) return;
              setMenu({ x: point.clientX, y: point.clientY, items: placeDestructiveLast(items) });
            }) : {})}
          >
            {mode === "short" && canRequest ? (
              <input
                type="checkbox"
                className="w-fit"
                aria-label={`Select ${line.description}`}
                checked={picked.includes(line.id)}
                onChange={(event) => {
                  const on = event.target.checked;
                  setPicked((current) => on ? [...current, line.id] : current.filter((id) => id !== line.id));
                }}
              />
            ) : null}
            <StatusDot tone={line.tone === "ok" || line.tone === "warn" || line.tone === "danger" ? line.tone : "muted"} label={TONE_LABEL[line.tone] ?? "Short"} />
            <span className="min-w-0 flex-1 truncate">{line.partNumber ? `${line.partNumber} ${line.description}` : line.description}</span>
            <span className="w-fit text-xs text-muted">{lineQty(line)}</span>
            {mode === "short" ? <span className="w-fit text-xs" data-testid="manufacture-shortage-status">{line.supplyText || "No request"}</span> : null}
            {mode === "short" && canRequest ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="w-fit"
                aria-label="Shortage menu"
                onClick={(event) => {
                  const point = menuPointFromButton(event);
                  setMenu({
                    x: point.clientX,
                    y: point.clientY,
                    items: [{ id: "create-pr", label: "Create purchase request", onSelect: () => setRequestLines([line]) }],
                  });
                }}
              >
                …
              </Button>
            ) : null}
            {canEdit && mode === "bom" ? (
              <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={(event) => openPick(menuPointFromButton(event), line)}>
                Pick
              </Button>
            ) : null}
          </div>
        ))
      )}
      {canEdit && mode === "bom" && rows.length > 0 ? (
        <StepUpButton
          label="Delete kit"
          action="manufacture.bom-delete"
          scope={`kit:${workOrderId}`}
          idPrefix="bom-delete"
          danger
          onGranted={(grantId) => {
            void deleteWorkOrderBomFile({ data: { workOrderId, lineIds: rows.map((line) => line.id), bulk: true, grantId } })
              .then((result) => {
                if (isModuleNotFound(result)) setNote("Not found");
                else void refresh();
              })
              .catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not delete"));
          }}
        />
      ) : null}
      {note ? <p className="text-sm text-danger">{note}</p> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
      {requestLines ? (
        <RequestDialog
          lines={requestLines}
          busy={busy}
          onClose={() => { if (!busy) setRequestLines(null); }}
          onCreate={() => {
            if (busy || !requestLines.length) return;
            setBusy(true);
            const ids = requestLines.map((line) => line.id);
            void createShortageRequestsFile({ data: { workOrderId, lineIds: ids } })
              .then(async (result) => {
                if (isModuleNotFound(result)) {
                  setNote("Not found");
                  return;
                }
                setRequestLines(null);
                setPicked([]);
                setNote(result.requests.some((row) => row.created) ? "Purchase request created." : "That shortage already has a request.");
                await refresh();
              })
              .catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not create the request"))
              .finally(() => setBusy(false));
          }}
        />
      ) : null}
      {pick ? (
        <PickPopout
          x={pick.x}
          y={pick.y}
          line={pick.line}
          onClose={() => setPick(null)}
          onSaved={async () => {
            setPick(null);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function downloadShortageCsv(lines: KitLine[], workOrder: string, job: string) {
  const rows: ShortageCsvRow[] = lines.map((line) => ({
    workOrder,
    job,
    partNumber: line.partNumber,
    description: line.description,
    qty: line.qty,
    unit: line.unit,
    shortQty: line.shortQty,
    status: line.supplyText || "No request",
  }));
  const blob = new Blob([shortageCsv(rows)], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "shortages.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function RequestDialog({
  lines,
  busy,
  onClose,
  onCreate,
}: {
  lines: KitLine[];
  busy: boolean;
  onClose: () => void;
  onCreate: () => void;
}) {
  const groups = groupByVendor(lines.map((line) => ({ ...line, vendor: line.vendor ?? "" })));
  return (
    <Dialog label="Create purchase request" onClose={onClose}>
      <div data-testid="manufacture-pr-dialog" className="grid gap-2">
        {groups.map((group) => (
          <div key={group.vendor || "none"} className="grid gap-1">
            <p className="text-sm font-medium">{group.vendor || "No vendor yet"}</p>
            {group.lines.map((line) => (
              <p key={line.id} className="text-xs text-muted">{line.shortQty || line.qty} {line.unit} · {line.partNumber || line.description}</p>
            ))}
          </div>
        ))}
        <Button type="button" className="w-fit" disabled={busy} onClick={onCreate}>
          Create purchase request
        </Button>
      </div>
    </Dialog>
  );
}

function lineQty(line: KitLine): string {
  const picked = line.pickedQty > 0 ? `, picked ${line.pickedQty}` : "";
  const short = line.shortQty > 0 ? `, short ${line.shortQty}` : "";
  return `${line.qty} ${line.unit}${picked}${short}`;
}

function PickPopout({
  x,
  y,
  line,
  onClose,
  onSaved,
}: {
  x: number;
  y: number;
  line: KitLine;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [qty, setQty] = useState(String(Math.max(0, line.qty - line.pickedQty) || ""));
  const [binId, setBinId] = useState("");
  const [error, setError] = useState("");
  const bins = useQuery({
    queryKey: ["pick-bins", line.id],
    queryFn: () => listPickBinsFile({ data: { lineId: line.id } }),
  });
  const choices = bins.data && !isModuleNotFound(bins.data) ? bins.data : null;
  const selected = binId || (choices?.suggestedBinId ? String(choices.suggestedBinId) : "");
  const pick = (override: boolean, grantId = "") => {
    const take = Number(qty);
    void pickWorkOrderBomFile({
      data: { lineId: line.id, qty: take, binId: selected ? Number(selected) : null, override, grantId },
    }).then(async (result) => {
      if (isModuleNotFound(result)) {
        setError("Not found");
        return;
      }
      await onSaved();
    }).catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not pick"));
  };
  return (
    <Popover x={x} y={y} label="Pick" onClose={onClose}>
      <div data-testid="manufacture-pick" className="grid gap-2">
        <p>{line.description}</p>
        {choices && !choices.stockLive ? <p>Receiving is off, so this pick is recorded and not posted to a bin.</p> : null}
        {choices?.bins.length ? (
          <Label className="w-fit">Bin
            <Select className="w-72" value={selected} onChange={(event) => setBinId(event.target.value)}>
              {choices.bins.map((bin) => (
                <option key={bin.binId} value={bin.binId}>{bin.locationCode} {bin.binCode} ({bin.qty})</option>
              ))}
            </Select>
          </Label>
        ) : null}
        <Label className="w-fit">Qty
          <Input className="w-20" inputMode="decimal" value={qty} onChange={(event) => setQty(event.target.value)} />
        </Label>
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Button type="button" className="w-fit" onClick={() => pick(false)}>Pick</Button>
        {error.includes("enough on hand") ? (
          <StepUpButton
            label="Pick anyway"
            action="stock.negative-override"
            scope={`kit:${line.id}`}
            idPrefix="kit-override"
            onGranted={(grantId) => pick(true, grantId)}
          />
        ) : null}
      </div>
    </Popover>
  );
}

export function SendToManufacturing({
  open,
  onOpen,
  onClose,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <Button type="button" className="w-fit" data-testid="manufacture-send" onClick={onOpen}>
        Send to manufacturing
      </Button>
      {open ? <SendDialog onClose={onClose} /> : null}
    </>
  );
}

function SendDialog({ onClose }: { onClose: () => void }) {
  const query = useQueryClient();
  const [source, setSource] = useState<"estimate" | "job" | "shell">("estimate");
  const [text, setText] = useState("");
  const [target, setTarget] = useState<Target | null>(null);
  const [note, setNote] = useState("");
  const found = useQuery({
    queryKey: ["handoff-targets", source, text],
    queryFn: () => searchHandoffTargetsFile({ data: { source, q: text } }),
  });
  const rows = !found.data || isModuleNotFound(found.data) ? [] : found.data;
  return (
    <Dialog label="Send to manufacturing" onClose={onClose}>
      <Label className="w-fit">Source
        <Select
          className="w-fit"
          value={source}
          onChange={(event) => {
            const next = event.target.value;
            setSource(next === "job" || next === "shell" ? next : "estimate");
            setTarget(null);
          }}
        >
          <option value="estimate">Estimate</option>
          <option value="job">Job</option>
          <option value="shell">Shell</option>
        </Select>
      </Label>
      <Label className="w-fit">Find
        <Input className="w-56" value={text} placeholder="Number or name" onChange={(event) => { setText(event.target.value); setTarget(null); }} />
      </Label>
      <div className="grid gap-1">
        {rows.map((row) => (
          <button
            key={`${source}:${row.id}`}
            type="button"
            className={target?.id === row.id ? "w-fit text-left text-sm font-medium" : "w-fit text-left text-sm text-muted"}
            onClick={() => setTarget(row)}
          >
            {row.label}
          </button>
        ))}
      </div>
      {note ? <p className="text-sm text-danger">{note}</p> : null}
      <StepUpButton
        label="Send"
        action="manufacture.bom-import"
        scope={`send:${source}:${target?.projectId ?? 0}:${target?.fieldJobId ?? 0}:${target?.shellId ?? 0}`}
        idPrefix="bom-send"
        ready={target != null}
        onGranted={(grantId) => {
          if (!target) return;
          void sendToManufacturingFile({
            data: {
              source,
              projectId: target.projectId,
              fieldJobId: target.fieldJobId,
              shellId: target.shellId,
              grantId,
            },
          })
            .then(async (result) => {
              if (isModuleNotFound(result)) {
                setNote("Not found");
                return;
              }
              await query.invalidateQueries({ queryKey: ["work-orders"] });
              onClose();
            })
            .catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not send"));
        }}
      />
    </Dialog>
  );
}
