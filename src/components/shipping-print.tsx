import { useQuery } from "@tanstack/react-query";
import { Printer, X } from "lucide-react";
import { readShipmentPrintFile } from "@/lib/manufacturing/shipping-api";
import { isModuleNotFound } from "@/lib/module-gate";

function qty(value: number): string {
  const text = String(value);
  return text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/** Letter sheet for a packing list or a bill of lading. */
export function ShippingPrint({
  id,
  kind,
  onClose,
}: {
  id: number;
  kind: "pack" | "bol";
  onClose: () => void;
}) {
  const doc = useQuery({
    queryKey: ["shipment-print", id, kind],
    queryFn: () => readShipmentPrintFile({ data: { id, kind } }),
  });
  if (doc.isLoading) return <p className="p-4 text-sm text-muted">Loading</p>;
  if (!doc.data || isModuleNotFound(doc.data)) return <p className="p-4 text-sm text-muted">Not found</p>;
  const sheet = doc.data;
  const testId = kind === "bol" ? "bill-of-lading" : "packing-list";
  return (
    <div className="proposal-sheet" data-testid="shipping-print">
      <div className="proposal-toolbar no-print">
        <button type="button" aria-label="Print" title="Print" data-testid="shipping-print-button" onClick={() => window.print()}>
          <Printer size={16} aria-hidden="true" />
        </button>
        <button type="button" aria-label="Close" title="Close" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <article className="proposal-page" data-testid={testId}>
        <header>
          <p className="text-sm">{sheet.title}</p>
          <h1 className="text-lg">{sheet.number}</h1>
          <p>{sheet.statusLabel}</p>
        </header>
        <h2 className="mt-4 text-sm">Ship to</h2>
        {sheet.shipTo.length ? sheet.shipTo.map((line) => <p key={line}>{line}</p>) : <p>No address</p>}
        {kind === "bol" ? (
          <>
            <h2 className="mt-4 text-sm">Carrier</h2>
            <p>{[sheet.carrier, sheet.service].filter(Boolean).join(" · ") || "No carrier"}</p>
            <h2 className="mt-4 text-sm">Tracking</h2>
            {sheet.tracking.length ? sheet.tracking.map((number) => <p key={number}>{number}</p>) : <p>No tracking number</p>}
          </>
        ) : null}
        <h2 className="mt-4 text-sm">Lines</h2>
        {sheet.lines.length ? (
          <table className="mt-2 w-full text-left text-sm">
            <thead>
              <tr>
                <th className="pr-2">Part</th>
                <th className="pr-2">Description</th>
                <th>Qty</th>
              </tr>
            </thead>
            <tbody>
              {sheet.lines.map((line) => (
                <tr key={`${line.partNumber}-${line.description}`} className="border-t border-current">
                  <td className="pr-2">{line.partNumber}</td>
                  <td className="pr-2">{line.description}</td>
                  <td>{qty(line.qty)} {line.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>No lines</p>
        )}
        <h2 className="mt-4 text-sm">Packages</h2>
        {sheet.packages.length ? sheet.packages.map((item) => (
          <p key={item.id}>
            {item.label || "Package"} {item.weight} {item.weightUnit} {item.length} x {item.width} x {item.height} {item.dimUnit}
          </p>
        )) : <p>No packages</p>}
        {sheet.stockNote ? <p className="mt-4">{sheet.stockNote}</p> : null}
      </article>
    </div>
  );
}
