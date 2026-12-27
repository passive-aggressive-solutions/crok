import { useQuery } from "@tanstack/react-query";
import { Printer, X } from "lucide-react";
import { StatusDot } from "@/components/ui/status-dot";
import { readSccrFile } from "@/lib/manufacturing/api";
import { isModuleNotFound } from "@/lib/module-gate";
import { formatKa, sccrMethodNote } from "@/lib/manufacturing/ul-core";

function line(label: string, value: string) {
  return (
    <div className="flex justify-between gap-4 border-t border-current py-1">
      <span>{label}</span>
      <span className="font-medium">{value || "—"}</span>
    </div>
  );
}

/** Letter sheet for the SCCR worksheet on one UL work order. */
export function SccrPrint({ workOrderId, onClose }: { workOrderId: number; onClose: () => void }) {
  const sheet = useQuery({
    queryKey: ["ul-sccr", workOrderId],
    queryFn: () => readSccrFile({ data: { workOrderId } }),
  });
  if (sheet.isLoading) return <p className="p-4 text-sm text-muted">Loading</p>;
  if (!sheet.data || isModuleNotFound(sheet.data)) return <p className="p-4 text-sm text-muted">Not found</p>;
  const doc = sheet.data.sheet;
  const result = formatKa(doc.resultKa);
  return (
    <div className="proposal-sheet" data-testid="sccr-print">
      <div className="proposal-toolbar no-print">
        <button type="button" aria-label="Print" title="Print" data-testid="sccr-print-button" onClick={() => window.print()}>
          <Printer size={16} aria-hidden="true" />
        </button>
        <button type="button" aria-label="Close" title="Close" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <article className="proposal-page" data-testid="sccr-sheet">
        <header>
          <p className="text-[11px] uppercase tracking-wide">SCCR worksheet</p>
          <h1 className="text-lg font-semibold">{doc.number || "Draft"}</h1>
          <p>{doc.title}</p>
          <p>{doc.programCode ? `UL ${doc.programCode}` : "UL program not tied yet"}</p>
        </header>
        <div className="mt-4">
          {line("Voltage", doc.voltage == null ? "" : String(doc.voltage))}
          {line("Available fault current (kA)", formatKa(doc.availableKa))}
          {line("Main device interrupting rating (kA)", formatKa(doc.mainKa))}
          {line("Main device", doc.mainPart)}
          {line("Lowest component SCCR (kA)", formatKa(doc.branchKa))}
          {line("Lowest component", doc.branchPart)}
          {line("Let-through (kA)", formatKa(doc.letThroughKa))}
        </div>
        <div className="mt-4 flex items-center gap-2">
          <StatusDot tone={result ? "ok" : "warn"} label={result ? "Result" : "No result"} />
          <p className="text-sm font-semibold" data-testid="sccr-result">{result ? `${result} kA` : "No result yet"}</p>
        </div>
        <p className="mt-3 text-sm">{sccrMethodNote()}</p>
        <p className="mt-2 text-sm">This worksheet is the shop record. It is not a certification.</p>
        {doc.notes ? <p className="mt-2 text-sm">{doc.notes}</p> : null}
      </article>
    </div>
  );
}
