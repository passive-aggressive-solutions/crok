import { useQuery } from "@tanstack/react-query";
import { Select } from "@/components/ui/input";
import { receiptCoding } from "@/lib/job-materials";

/**
 * Cost code (required, never TBD) and optional job material line for a job receipt. Shows nothing
 * until job material is live on this deployment; then Accept waits for a code.
 */
export function ReceiptCoding({
  projectId,
  costCodeId,
  materialId,
  onChange,
}: {
  projectId: number | null;
  costCodeId: number | null;
  materialId: number | null;
  onChange: (v: { costCodeId: number | null; materialId: number | null }) => void;
}) {
  const q = useQuery({
    queryKey: ["receipt-coding", projectId],
    queryFn: () => receiptCoding({ data: { projectId: projectId! } }),
    enabled: Boolean(projectId),
    staleTime: 30_000,
  });
  if (!projectId || !q.data?.ready) return null;
  if (!q.data.fieldJobId || !q.data.codes.length) {
    return (
      <>
        <dt className="text-xs text-muted">Cost code</dt>
        <dd className="min-w-0 max-w-full break-words text-xs text-danger">Add a cost code to this job on the Jobs screen first.</dd>
      </>
    );
  }
  return (
    <>
      <dt className="text-xs text-muted">Cost code</dt>
      <dd className="min-w-0 max-w-full">
        <Select
          value={costCodeId ? String(costCodeId) : ""}
          aria-label="Cost code"
          onChange={(e) => onChange({ costCodeId: e.target.value ? Number(e.target.value) : null, materialId })}
        >
          <option value="">Select</option>
          {q.data.codes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.code}
              {c.description ? ` · ${c.description}` : ""}
            </option>
          ))}
        </Select>
      </dd>
      {q.data.materials.length ? (
        <>
          <dt className="text-xs text-muted">Material</dt>
          <dd className="min-w-0 max-w-full">
            <Select
              value={materialId ? String(materialId) : ""}
              aria-label="Job material line (optional)"
              onChange={(e) => {
                const id = e.target.value ? Number(e.target.value) : null;
                const m = q.data?.materials.find((x) => x.id === id);
                onChange({ costCodeId: m ? m.costCodeId : costCodeId, materialId: id });
              }}
            >
              <option value="">None (optional)</option>
              {q.data.materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
          </dd>
        </>
      ) : null}
    </>
  );
}
