import { useQuery } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { listModalixReads, type ModalixShadowRow } from "@/lib/ingest";

function money(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n.toFixed(2) : "—";
}

function Mark({ v }: { v: boolean | null }) {
  if (v === null) return <span className="text-muted">·</span>;
  return v ? <Check className="size-3.5 text-ok" aria-label="Yes" /> : <X className="size-3.5 text-danger" aria-label="No" />;
}

/** Modalix receipt reads next to what the desk kept (the 4090 result, or the Modalix in live mode). */
export function ModalixReceipts() {
  const q = useQuery({
    queryKey: ["modalix-reads"],
    queryFn: () => listModalixReads(),
    refetchInterval: 30_000,
    retry: false,
  });
  if (q.isError) return null;
  const rows: ModalixShadowRow[] = q.data?.rows ?? [];
  const both = rows.filter((r) => r.agree.amount !== null);
  const sameAmount = both.filter((r) => r.agree.amount).length;
  const kept = rows.filter((r) => r.modalix.pass).length;
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
          Modalix receipts · not served here
        </p>
        <p className="text-xs text-muted">
          {rows.length} read · {kept} pass the gate · amount agrees {sameAmount}/{both.length}
        </p>
      </div>
      <p className="mt-2 text-sm text-muted">
        Receipts are not served by the Modalix. The 4090 reads them.
      </p>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No Modalix reads yet.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-muted">
              <tr>
                <th className="py-1 pr-2">#</th>
                <th className="py-1 pr-2">File</th>
                <th className="py-1 pr-2">Kept (by)</th>
                <th className="py-1 pr-2">Modalix</th>
                <th className="py-1 pr-2">Amt</th>
                <th className="py-1 pr-2">Date</th>
                <th className="py-1 pr-2">Vendor</th>
                <th className="py-1 pr-2">Gate</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border align-top">
                  <td className="py-1 pr-2">{r.id}</td>
                  <td className="max-w-[10rem] truncate py-1 pr-2" title={r.filename}>
                    {r.filename}
                  </td>
                  <td className="py-1 pr-2">
                    {money(r.gpu.amount)} {r.gpu.spentOn} {r.gpu.vendor.slice(0, 24)}
                    <span className="text-muted"> ({r.device || r.status})</span>
                  </td>
                  <td className="py-1 pr-2">
                    {r.modalix.error ? (
                      <span className="text-danger">{r.modalix.error.slice(0, 60)}</span>
                    ) : (
                      <>
                        {money(r.modalix.total)} {r.modalix.date} {r.modalix.vendor.slice(0, 24)}{" "}
                        {r.modalix.pay}
                        <span className="text-muted">
                          {" "}
                          sub {money(r.modalix.subtotal)} tax{" "}
                          {r.modalix.tax === null ? "—" : r.modalix.tax.toFixed(2)}
                          {r.modalix.ms !== null ? ` · ${(r.modalix.ms / 1000).toFixed(1)}s` : ""}
                        </span>
                      </>
                    )}
                  </td>
                  <td className="py-1 pr-2">
                    <Mark v={r.agree.amount} />
                  </td>
                  <td className="py-1 pr-2">
                    <Mark v={r.agree.date} />
                  </td>
                  <td className="py-1 pr-2">
                    <Mark v={r.agree.vendor} />
                  </td>
                  <td className="py-1 pr-2" title={r.modalix.why.join("; ")}>
                    {r.modalix.pass ? (
                      <span className="text-ok">pass</span>
                    ) : (
                      <span className="text-warn">{r.modalix.why[0] ?? "fail"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
