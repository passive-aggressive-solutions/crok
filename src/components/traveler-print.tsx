import { useQuery } from "@tanstack/react-query";
import { Printer, X } from "lucide-react";
import { StatusDot } from "@/components/ui/status-dot";
import { readTravelerFile } from "@/lib/manufacturing/api";
import { isModuleNotFound } from "@/lib/module-gate";
import { stepMark } from "@/lib/manufacturing/routing-core";

function qty(value: number): string {
  const text = String(value);
  return text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/** Letter sheet for one work order: steps, kit summary, and sign-off boxes. */
export function TravelerPrint({ workOrderId, onClose }: { workOrderId: number; onClose: () => void }) {
  const traveler = useQuery({
    queryKey: ["traveler", workOrderId],
    queryFn: () => readTravelerFile({ data: { workOrderId } }),
  });
  if (traveler.isLoading) return <p className="p-4 text-sm text-muted">Loading</p>;
  if (!traveler.data || isModuleNotFound(traveler.data)) return <p className="p-4 text-sm text-muted">Not found</p>;
  const doc = traveler.data;
  return (
    <div className="proposal-sheet" data-testid="traveler-print">
      <div className="proposal-toolbar no-print">
        <button type="button" aria-label="Print" title="Print" data-testid="traveler-print-button" onClick={() => window.print()}>
          <Printer size={16} aria-hidden="true" />
        </button>
        <button type="button" aria-label="Close" title="Close" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <article className="proposal-page" data-testid="traveler-sheet">
        <header>
          <p className="text-[11px] uppercase tracking-wide">Traveler</p>
          <h1 className="text-lg font-semibold">{doc.number}</h1>
          <p>{doc.title}</p>
          <p>{doc.woType} · {doc.discipline} · {doc.jobLabel}</p>
        </header>
        <h2 className="mt-4 text-sm font-semibold">Steps</h2>
        {doc.steps.length ? (
          <ol className="mt-2 space-y-3">
            {doc.steps.map((step) => {
              const mark = stepMark(step.status);
              return (
                <li key={step.stepNo} className="border-t border-current pt-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{step.stepNo}. {step.title}</span>
                    <StatusDot tone={mark.tone} label={mark.label} />
                    <span>{mark.label}</span>
                  </div>
                  {step.detail ? <p className="mt-1">{step.detail}</p> : null}
                  <div className="mt-2 flex flex-wrap gap-3">
                    {doc.signOff.map((box) => (
                      <div key={box} className="w-24">
                        <div className="h-8 border border-current" data-testid={`signoff-${step.stepNo}-${box}`} />
                        <p className="text-[11px]">{box}</p>
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="mt-2">No steps on this work order.</p>
        )}
        <h2 className="mt-4 text-sm font-semibold">Kit</h2>
        {doc.lines.length ? (
          <table className="mt-2 w-full text-left">
            <thead>
              <tr>
                <th className="pr-2 font-medium">Part</th>
                <th className="pr-2 font-medium">Description</th>
                <th className="pr-2 font-medium">Qty</th>
                <th className="font-medium">Picked</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((line) => (
                <tr key={`${line.partNumber}-${line.description}`} className="border-t border-current">
                  <td className="pr-2">{line.partNumber}</td>
                  <td className="pr-2">{line.description}</td>
                  <td className="pr-2">{qty(line.qty)} {line.unit}</td>
                  <td>{qty(line.pickedQty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-2">No kit lines.</p>
        )}
      </article>
    </div>
  );
}
