import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LookArt } from "@/components/look-art";
import { useEffect, useState } from "react";
import { DeskHelpButton } from "@/components/crok-helper";
import { DeviceStamp } from "@/components/device-stamp";
import { DetailSkeleton, ListSkeleton } from "@/components/skeleton";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { StatusDot, type StatusTone } from "@/components/ui/status-dot";
import { cn } from "@/lib/cn";
import { formatMoney, moneyInput } from "@/lib/money";
import { PHONE_TAPS } from "@/lib/tap";
import {
  addPurchaseQuote,
  claimPurchaseOrder,
  closePurchaseOrder,
  getPurchaseOrders,
  pickPurchaseQuote,
  placePurchaseOrder,
  receivePurchase,
  storePurchaseDocument,
} from "@/lib/purchasing";
import type { FulfillmentOrder } from "@/lib/purchasing-core";

const money = formatMoney;
const LABEL: Record<string, string> = {
  approved: "To price",
  quoting: "Quoting",
  ordered: "Ordered",
  partial: "Partial",
  received: "Received",
  closed: "Closed",
};
type DetailTab = "quotes" | "receive" | "documents";

function orderTone(status: string): StatusTone {
  if (status === "received" || status === "closed") return "ok";
  if (status === "partial") return "warn";
  if (status === "ordered" || status === "quoting") return "info";
  return "muted";
}

function firstTab(status: string): DetailTab {
  if (status === "ordered" || status === "partial" || status === "received") return "receive";
  if (status === "closed") return "documents";
  return "quotes";
}

/**
 * Purchasing fulfills approved orders. No approve or reject on this screen.
 * Open and Closed stay on one screen. An order's quotes, receipt, and documents
 * are tabs so the detail fits without a long column.
 */
export function PurchasingDesk() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"open" | "closed">("open");
  const [openId, setOpenId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const q = useQuery({ queryKey: ["purchase-orders", tab], queryFn: () => getPurchaseOrders({ data: { tab } }) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["purchase-orders"] });
  };
  const orders = q.data?.orders ?? [];
  const selected = orders.find((o) => o.id === openId) ?? null;

  return (
    <div className={cn("flex min-h-0 w-full min-w-0 flex-1 flex-col gap-2 overflow-hidden", PHONE_TAPS)} data-testid="purchasing-desk">
      <div className="flex shrink-0 items-start gap-2">
        <div>
        <h1 className="font-display text-lg font-semibold tracking-tight">Purchasing</h1>
        <p className="text-sm text-muted">
          Approved orders arrive here to fulfill. Check vendor prices, place the PO, receive it, and close it.
          Approval stays with the Project Manager.
        </p>
        </div>
        <DeskHelpButton testId="purchasing-help" />
      </div>
      <div role="tablist" aria-label="Purchasing" className="flex shrink-0 flex-wrap gap-1">
        {(["open", "closed"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => {
              setTab(t);
              setOpenId(null);
            }}
            className={cn("h-10 rounded-sm px-3 text-sm font-medium", tab === t ? "bg-raised text-fg" : "text-muted hover:text-fg")}
          >
            {t === "open" ? "Open" : "Closed"}
          </button>
        ))}
      </div>
      {q.data && !q.data.ready ? <p className="shrink-0 text-sm text-muted">Purchasing turns on when this change reaches production.</p> : null}
      {q.data && q.data.ready && !q.data.canWork ? (
        <p className="shrink-0 text-sm text-muted">Only Purchasing, an owner or an admin works this list.</p>
      ) : null}
      {note ? <p className="shrink-0 text-sm text-muted" role="status">{note}</p> : null}
      {error ? <p className="shrink-0 text-sm text-danger" role="alert">{error}</p> : null}
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <ul className="min-h-0 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-surface" data-testid="purchasing-list">
          {q.isPending ? (
            <li className="list-none px-2 py-2">
              <ListSkeleton rows={5} label="Loading purchasing" />
            </li>
          ) : null}
          {q.data && orders.length === 0 ? <li className="px-4 py-6 text-center text-sm text-muted"><LookArt kind="items" />Nothing here.</li> : null}
          {orders.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                onClick={() => setOpenId(o.id)}
                className={cn("grid w-full min-w-0 gap-1 px-4 py-3 text-left", openId === o.id ? "bg-raised" : "hover:bg-raised/60")}
                data-testid="purchase-order"
              >
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-display text-sm font-semibold tracking-tight">#{o.id} · Job {o.jobNumber}</span>
                  <StatusDot tone={orderTone(o.status)} label={LABEL[o.status] ?? o.status} />
                  <span className="text-sm">{LABEL[o.status] ?? o.status}</span>
                </span>
                <span className="truncate text-xs text-muted">
                  {o.ownerName ? `Owner ${o.ownerName}` : "Unassigned"}
                  {o.vendor ? ` · ${o.vendor}` : ""}
                  {o.orderRef ? ` · ${o.orderRef}` : ""}
                  {" · "}
                  {[...new Set(o.lines.map((l) => l.costCode).filter(Boolean))].join(", ") || "no cost code"}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-h-0 min-w-0">
          {selected ? (
            <OrderDetail
              key={selected.id}
              order={selected}
              closed={tab === "closed"}
              onDone={(msg) => {
                setNote(msg);
                setError("");
                refresh();
              }}
              onError={(msg) => setError(msg)}
            />
          ) : q.isPending ? (
            <DetailSkeleton label="Loading the order" />
          ) : (
            <p className="rounded-xl border border-border bg-surface px-4 py-6 text-sm text-muted">Select an order to price it, place it, or receive it.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function OrderDetail({
  order,
  closed,
  onDone,
  onError,
}: {
  order: FulfillmentOrder;
  closed: boolean;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [panel, setPanel] = useState<DetailTab>(firstTab(order.status));
  const fail = (err: unknown) => onError(err instanceof Error ? err.message : "Could not save");
  const claim = useMutation({ mutationFn: () => claimPurchaseOrder({ data: { id: order.id } }), onSuccess: () => onDone(`You own order #${order.id}.`), onError: fail });
  const codes = [...new Set(order.lines.map((l) => l.costCode).filter(Boolean))];
  const tabs: { id: DetailTab; label: string }[] = [
    { id: "quotes", label: "Quotes" },
    { id: "receive", label: "Receive" },
    { id: "documents", label: "Documents" },
  ];
  return (
    <section className="flex h-full min-h-0 flex-col gap-2 overflow-hidden rounded-xl border border-border bg-surface p-3" data-testid="purchase-order-detail">
      <div className="shrink-0">
        <h2 className="font-display text-base font-semibold tracking-tight">Order #{order.id}</h2>
        <p className="text-sm">
          {order.jobNumber === "Stock" ? "Stock" : <a className="text-fg" href="/field?tab=jobs">Job {order.jobNumber}</a>}
          {" · "}
          {order.jobName}
        </p>
        {order.workOrders.length ? (
          <p className="text-xs" data-testid="purchase-linked-wo">
            {order.workOrders.map((row) => `Work order ${row.number || row.title} · ${row.jobLabel}`).join("; ")}
          </p>
        ) : null}
        <p className="text-xs text-muted">
          <a className="text-fg" href="/approvals?tab=purchase">Approved request #{order.requestId}</a>
          {codes.length ? ` · ${codes.join(", ")}` : ""}
          {" · "}
          {order.ownerName ? `Owner ${order.ownerName}` : "Unassigned"}
          {" · "}
          {LABEL[order.status] ?? order.status}
          {order.requestedAt ? <> · Requested <DeviceStamp iso={order.requestedAt} /></> : null}
        </p>
        <ul className="mt-1 max-h-16 overflow-y-auto text-xs text-muted">
          {order.lines.map((m) => (
            <li key={m.id}>
              {m.qty} {m.unit} · {m.partNumber || m.description} · {m.costCode}
              {m.receivedQty ? ` · received ${m.receivedQty}` : ""}
            </li>
          ))}
        </ul>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <p className="text-sm">{order.poCost != null ? money(order.poCost) : money(order.total)}</p>
          {!closed && !order.ownerUserId ? (
            <Button type="button" size="sm" variant="secondary" disabled={claim.isPending} onClick={() => claim.mutate()}>
              Take this order
            </Button>
          ) : null}
          {!closed && order.ownerUserId ? (
            <Button type="button" size="sm" variant="ghost" disabled={claim.isPending} onClick={() => claim.mutate()}>
              Make me the owner
            </Button>
          ) : null}
        </div>
      </div>
      <div role="tablist" aria-label="Order" className="flex shrink-0 flex-wrap gap-1" data-testid="purchase-detail-tabs">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={panel === t.id}
            onClick={() => setPanel(t.id)}
            className={cn("h-10 rounded-sm px-3 text-sm font-medium", panel === t.id ? "bg-raised text-fg" : "text-muted hover:text-fg")}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {panel === "quotes" ? <QuoteForm order={order} closed={closed} onDone={onDone} onError={fail} /> : null}
        {panel === "receive" ? <ReceiveForm order={order} closed={closed} onDone={onDone} onError={fail} /> : null}
        {panel === "documents" ? <DocumentForm order={order} onDone={onDone} onError={fail} /> : null}
      </div>
    </section>
  );
}

function QuoteForm({
  order,
  closed,
  onDone,
  onError,
}: {
  order: FulfillmentOrder;
  closed: boolean;
  onDone: (m: string) => void;
  onError: (e: unknown) => void;
}) {
  const [vendor, setVendor] = useState("");
  const [amount, setAmount] = useState("");
  const [expectedOn, setExpectedOn] = useState("");
  const pricing = !closed && (order.status === "approved" || order.status === "quoting");
  const add = useMutation({
    mutationFn: () =>
      addPurchaseQuote({
        data: { id: order.id, vendor, amount: Number(amount), expectedOn: expectedOn || undefined },
      }),
    onSuccess: () => {
      setVendor("");
      setAmount("");
      onDone("Quote recorded.");
    },
    onError,
  });
  const pick = useMutation({
    mutationFn: (quoteId: number) => pickPurchaseQuote({ data: { id: order.id, quoteId } }),
    onSuccess: () => onDone("Quote picked."),
    onError,
  });
  const picked = order.quotes.find((c) => c.picked);
  const pickedId = picked?.id ?? 0;
  const pickedAmount = picked?.amount;
  const pickedOn = picked?.expectedOn ?? "";
  const [orderRef, setOrderRef] = useState("");
  const [placeOn, setPlaceOn] = useState(pickedOn);
  const [cost, setCost] = useState(picked ? moneyInput(picked.amount) : "");
  useEffect(() => {
    if (!pickedId) return;
    setPlaceOn(pickedOn);
    setCost(pickedAmount == null ? "" : moneyInput(pickedAmount));
  }, [pickedId, pickedAmount, pickedOn]);
  const place = useMutation({
    mutationFn: () =>
      placePurchaseOrder({
        data: { id: order.id, orderRef, expectedOn: placeOn || undefined, cost: cost === "" ? undefined : Number(cost) },
      }),
    onSuccess: () => onDone(`Order #${order.id} placed.`),
    onError,
  });
  return (
    <div className="grid gap-2">
      <ul className="grid gap-1 text-sm">
        {order.quotes.length === 0 ? <li className="text-xs text-muted">No vendor quotes yet.</li> : null}
        {order.quotes.map((c) => (
          <li key={c.id} className="flex min-w-0 flex-wrap items-center gap-2" data-testid="vendor-quote" data-picked={c.picked ? "yes" : "no"}>
            <span className="min-w-0 flex-1 truncate">
              {c.vendor} · {money(c.amount)}
              {c.picked ? " · Selected" : ""}
              {c.expectedOn ? ` · expected ${c.expectedOn}` : ""}
            </span>
            {pricing && !c.picked ? (
              <Button type="button" size="sm" variant="secondary" disabled={pick.isPending} onClick={() => pick.mutate(c.id)}>
                Pick
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {pricing ? (
        <form
          className="grid w-fit gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Label className="w-fit">Vendor
            <Input className="h-10 w-72" aria-label="Vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} />
          </Label>
          <Label className="w-fit">Amount
            <Input className="h-10 w-28" aria-label="Quote amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Label>
          <Label className="w-fit">Expected
            <Input className="h-10 w-36" type="date" aria-label="Expected date" value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} />
          </Label>
          <Button type="submit" size="sm" className="w-fit" disabled={!vendor.trim() || !(Number(amount) >= 0) || add.isPending}>
            Add quote
          </Button>
        </form>
      ) : null}
      {pricing ? (
        <form
          className="grid w-fit gap-2 border-t border-border pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            place.mutate();
          }}
        >
          <Label className="w-fit">PO number
            <Input className="h-10 w-36" aria-label="PO number" value={orderRef} onChange={(e) => setOrderRef(e.target.value)} />
          </Label>
          <Label className="w-fit">Cost
            <Input className="h-10 w-28" aria-label="Order cost" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
          </Label>
          <Label className="w-fit">Expected
            <Input className="h-10 w-36" type="date" aria-label="Expected on" value={placeOn} onChange={(e) => setPlaceOn(e.target.value)} />
          </Label>
          <Button type="submit" size="sm" className="w-fit" disabled={!picked || !orderRef.trim() || place.isPending}>
            Place order
          </Button>
        </form>
      ) : (
        <p className="text-xs text-muted">{picked ? `${picked.vendor} is the selected quote.` : "Quotes are recorded before the order is placed."}</p>
      )}
    </div>
  );
}

function ReceiveForm({
  order,
  closed,
  onDone,
  onError,
}: {
  order: FulfillmentOrder;
  closed: boolean;
  onDone: (m: string) => void;
  onError: (e: unknown) => void;
}) {
  const [qty, setQty] = useState<Record<number, string>>({});
  const [recvNote, setRecvNote] = useState("");
  const canReceive = !closed && (order.status === "ordered" || order.status === "partial");
  const receive = useMutation({
    mutationFn: () => {
      const lines = order.lines
        .map((m) => ({ materialId: m.id, qty: Number(qty[m.id]) }))
        .filter((l) => l.qty > 0);
      return receivePurchase({ data: { id: order.id, lines, note: recvNote } });
    },
    onSuccess: (r) => onDone(r.status === "received" ? "Fully received." : "Partial receipt recorded."),
    onError,
  });
  const close = useMutation({
    mutationFn: () => closePurchaseOrder({ data: { id: order.id } }),
    onSuccess: () => onDone(`Order #${order.id} closed.`),
    onError,
  });
  if (!canReceive && order.status !== "received") {
    return <p className="text-sm text-muted">Place the order on Quotes before receiving it.</p>;
  }
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (canReceive) receive.mutate();
      }}
    >
      {order.lines.map((m) => {
        const unit = m.unit.trim() || "ea";
        const name = m.partNumber || m.description;
        return (
          <div key={m.id} className="grid min-w-0 gap-1">
            <span className="truncate text-sm">{name}</span>
            <span className="text-xs text-muted">
              {m.receivedQty} of {m.qty} {unit} already in
            </span>
            {canReceive ? (
              <Label className="w-fit">
                Received now ({unit})
                <Input
                  className="h-10 w-24"
                  inputMode="decimal"
                  aria-label={`Received now (${unit})`}
                  value={qty[m.id] ?? ""}
                  onChange={(e) => setQty((c) => ({ ...c, [m.id]: e.target.value }))}
                />
              </Label>
            ) : null}
          </div>
        );
      })}
      {canReceive ? (
        <>
          <Label className="w-fit">Note
            <Input className="h-10 w-72" aria-label="Receipt note" value={recvNote} onChange={(e) => setRecvNote(e.target.value)} />
          </Label>
          <Button type="submit" size="sm" className="w-fit" disabled={receive.isPending}>
            Record receipt
          </Button>
        </>
      ) : null}
      {!closed && order.status === "received" ? (
        <Button type="button" size="sm" className="w-fit" disabled={close.isPending} onClick={() => close.mutate()}>
          Close order
        </Button>
      ) : null}
    </form>
  );
}

function DocumentForm({ order, onDone, onError }: { order: FulfillmentOrder; onDone: (m: string) => void; onError: (e: unknown) => void }) {
  const [filename, setFilename] = useState("");
  const [docNote, setDocNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      const name = (file?.name || filename).trim();
      let contentBase64: string | undefined;
      if (file) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (const b of bytes) binary += String.fromCharCode(b);
        contentBase64 = btoa(binary);
      }
      return storePurchaseDocument({ data: { id: order.id, filename: name, note: docNote, contentBase64 } });
    },
    onSuccess: () => {
      setFilename("");
      setDocNote("");
      setFile(null);
      onDone("Document stored.");
    },
    onError,
  });
  return (
    <div className="grid gap-2">
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Label className="w-fit">File name
          <Input className="h-10 w-72" aria-label="Document name" value={filename} onChange={(e) => setFilename(e.target.value)} />
        </Label>
        <input
          type="file"
          aria-label="Document file"
          className="text-sm"
          onChange={(e) => {
            const next = e.target.files?.[0] ?? null;
            setFile(next);
            if (next) setFilename(next.name);
          }}
        />
        <Label className="w-fit">Note
          <Input className="h-10 w-72" aria-label="Document note" value={docNote} onChange={(e) => setDocNote(e.target.value)} />
        </Label>
        <Button type="submit" size="sm" className="w-fit" variant="secondary" disabled={!(file?.name || filename).trim() || save.isPending}>
          Store document
        </Button>
      </form>
      {order.documents.length ? (
        <ul className="text-xs text-muted">
          {order.documents.map((d) => (
            <li key={d.id}>
              {d.filename}
              {d.note ? ` · ${d.note}` : ""} · <DeviceStamp iso={d.storedAt} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">No documents stored yet.</p>
      )}
    </div>
  );
}
