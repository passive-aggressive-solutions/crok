import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DrawingCompare } from "@/components/drawing-compare";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { browseDrawingVault, getDrawingHistory } from "@/lib/engineering/api";
import { COMPARE_INSTRUCTION, comparable, comparePlan, type CompareArgs, type ComparePick } from "@/lib/engineering/compare-pick";
import { isEngineeringNotFound } from "@/lib/engineering/gate";
import { vaultRowLabel } from "@/lib/engineering/vault-browser";

const FIELD = "h-8 w-auto max-w-56 py-0 text-xs";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function drawingLabel(row: { drawingNumber?: string; title?: string; filename?: string; jobNumber?: string }): string {
  const head = vaultRowLabel(row);
  const job = (row.jobNumber ?? "").trim();
  return job ? `${head} · Job ${job}` : head;
}

type HistoryData = Awaited<ReturnType<typeof getDrawingHistory>>;

function revisionsOf(data: HistoryData | undefined) {
  return data && !isEngineeringNotFound(data) && "revisions" in data ? data.revisions : [];
}

function historyLabel(data: HistoryData | undefined): string | null {
  if (!data || isEngineeringNotFound(data) || !("drawingId" in data)) return null;
  return drawingLabel({ drawingNumber: data.drawingNumber, title: data.title, filename: "", jobNumber: data.jobNumber });
}

function ComparePicker({
  side,
  pick,
  onPick,
  autoFocus,
}: {
  side: "A" | "B";
  pick: Partial<ComparePick>;
  onPick: (next: Partial<ComparePick>) => void;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  const found = useQuery({
    queryKey: ["vault-compare-find", side, q],
    queryFn: () => browseDrawingVault({ data: { q: q.trim() || undefined, pageSize: 40, loadtest: "hide" } }),
  });
  const history = useQuery({
    queryKey: ["vault-compare-history", pick.drawingId],
    queryFn: () => getDrawingHistory({ data: { drawingId: pick.drawingId ?? "" } }),
    enabled: Boolean(pick.drawingId),
  });
  const rows = useMemo(() => {
    const list = found.data && !isEngineeringNotFound(found.data) && "rows" in found.data ? found.data.rows.filter((row) => comparable(row.kind)) : [];
    return list;
  }, [found.data]);
  const revisions = revisionsOf(history.data);
  const selectedLabel = historyLabel(history.data);
  const selectedInList = rows.some((row) => row.id === pick.drawingId);
  const lower = side.toLowerCase();
  return (
    <fieldset className="flex w-fit max-w-full flex-col gap-1" data-testid={`vault-compare-pick-${lower}`}>
      <legend className="text-xs font-medium text-fg">{side}</legend>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Find
          <Input
            className="h-8 w-40 py-0 text-xs"
            value={q}
            autoFocus={autoFocus}
            placeholder="Number, title, or file name"
            data-testid={`vault-compare-find-${lower}`}
            onChange={(event) => setQ(event.target.value)}
          />
        </label>
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Drawing
          <Select
            className={FIELD}
            value={pick.drawingId ?? ""}
            data-testid={`vault-compare-drawing-${lower}`}
            onChange={(event) => {
              const id = event.target.value;
              onPick(id ? { drawingId: id } : {});
            }}
          >
            <option value="">Select</option>
            {pick.drawingId && !selectedInList ? (
              <option value={pick.drawingId}>{selectedLabel || "Selected drawing"}</option>
            ) : null}
            {rows.map((row) => (
              <option key={row.id} value={row.id}>
                {drawingLabel(row)}
              </option>
            ))}
          </Select>
        </label>
        {pick.drawingId ? (
          <label className="flex w-fit flex-col gap-1 text-xs text-muted">
            Revision
            <Select
              className={FIELD}
              value={pick.revisionId ?? ""}
              data-testid={`vault-compare-${lower}-revision`}
              onChange={(event) => onPick({ drawingId: pick.drawingId, revisionId: event.target.value || undefined })}
            >
              <option value="">Newest</option>
              {revisions.map((revision, index) => (
                <option key={revision.id} value={revision.id}>
                  {index === 0 ? "Newest · " : ""}
                  {revision.filename} · {formatDate(revision.createdAt)}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
      </div>
    </fieldset>
  );
}

export function VaultCompareTab({
  initialA = {},
  initialB = {},
  focus = null,
}: {
  initialA?: Partial<ComparePick>;
  initialB?: Partial<ComparePick>;
  focus?: "A" | "B" | null;
} = {}) {
  const [a, setA] = useState<Partial<ComparePick>>(initialA);
  const [b, setB] = useState<Partial<ComparePick>>(initialB);
  const [open, setOpen] = useState<CompareArgs | null>(null);
  const plan = comparePlan(a, b);
  if (open) {
    return <DrawingCompare {...open} onBack={() => setOpen(null)} />;
  }
  return (
    <div data-help="vault-compare" className="flex flex-col gap-3" data-testid="vault-compare-tab">
      <p className="text-sm" data-testid="vault-compare-instruction">
        {COMPARE_INSTRUCTION}
      </p>
      <div className="flex flex-wrap items-start gap-4">
        <ComparePicker side="A" pick={a} onPick={setA} autoFocus={focus === "A" || !focus} />
        <ComparePicker side="B" pick={b} onPick={setB} autoFocus={focus === "B"} />
      </div>
      <div className="flex w-fit flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          data-testid="vault-compare-open"
          disabled={!plan.ok}
          onClick={() => {
            if (!plan.ok) return;
            setOpen(plan.args);
          }}
        >
          Compare
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            setA(b);
            setB(a);
          }}
        >
          Swap A and B
        </Button>
        {!plan.ok ? (
          <p className="text-sm" role="status" data-testid="vault-compare-reason">
            {plan.message}
          </p>
        ) : null}
      </div>
    </div>
  );
}
