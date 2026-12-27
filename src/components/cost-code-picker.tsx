import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { listCostCodes } from "@/lib/cost-codes";
import { searchCostCodes, type CostCode } from "@/lib/cost-codes-core";

/** Message from a failed cost-code lookup, so a refusal is visible instead of an empty picker. */
export function costCodeLookupError(err: unknown): string | null {
  if (!err) return null;
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "object" && err && "message" in err && typeof err.message === "string" && err.message.trim()) return err.message.trim();
  return "Could not load cost codes.";
}

export function useJobCostCodes(fieldJobId: number | null) {
  const q = useQuery({
    queryKey: ["cost-codes", fieldJobId],
    queryFn: () => listCostCodes({ data: { fieldJobId: fieldJobId as number } }),
    enabled: fieldJobId != null && fieldJobId > 0,
    staleTime: 30_000,
  });
  const active = (q.data?.codes ?? []).filter((c) => c.active);
  const error = costCodeLookupError(q.error);
  return { available: Boolean(q.data?.available), codes: q.data?.codes ?? [], active, loading: q.isLoading, error };
}

/**
 * Searchable list of a job's active cost codes. Type to filter by code or description,
 * arrow keys to move, Enter to pick. `onEnter` fires on Enter when the pick is already made.
 */
export function CostCodePicker({
  codes,
  value,
  onChange,
  onEnter,
  autoFocus,
  className,
}: {
  codes: CostCode[];
  value: number | null;
  onChange: (id: number | null) => void;
  onEnter?: () => void;
  autoFocus?: boolean;
  className?: string;
}) {
  const [typed, setTyped] = useState("");
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const matches = searchCostCodes(codes, typed);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  useEffect(() => setCursor(0), [typed]);
  const chosen = codes.find((c) => c.id === value);
  return (
    <div className={className}>
      <input
        ref={input}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder={chosen ? `${chosen.code} · search` : "Search code or description"}
        aria-label="Cost code"
        className="w-full rounded-sm border border-border bg-transparent px-1.5 py-1 text-xs text-fg placeholder:text-muted focus:border-fg focus:outline-none"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setCursor((n) => Math.min(n + 1, matches.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setCursor((n) => Math.max(n - 1, 0)); }
          else if (e.key === "Enter") {
            e.preventDefault();
            const hit = typed.trim() ? matches[cursor] : undefined;
            if (hit) { onChange(hit.id); setTyped(""); }
            else if (chosen) onEnter?.();
            else if (matches[cursor]) onChange(matches[cursor].id);
          } else if (e.key === "Escape") setTyped("");
        }}
      />
      <ul className="mt-1 max-h-56 overflow-y-auto" role="listbox" aria-label="Cost codes">
        {matches.length === 0 ? <li className="px-1 py-1.5 text-xs text-muted">No match.</li> : matches.map((c, i) => (
          <li key={c.id} role="option" aria-selected={c.id === value}>
            <button
              type="button"
              onClick={() => { onChange(c.id); setTyped(""); input.current?.focus(); }}
              className={cn(
                "flex w-full items-baseline gap-1 border-t border-border px-1 py-1.5 text-left text-xs",
                c.id === value ? "bg-raised text-fg" : "text-muted hover:text-fg",
                typed.trim() && i === cursor ? "outline outline-1 outline-border-strong" : "",
              )}
            >
              <span className={cn("font-mono", c.isDefault ? "text-warn" : "text-fg")}>{c.code}</span>
              <span className={cn("min-w-0 truncate", c.isDefault && "italic")}>{c.description}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Small warning mark for entries still on the job's TBD default. */
export function TbdMark({ className }: { className?: string }) {
  return (
    <span title="On TBD: recode before submitting" className={cn("rounded-sm border border-warn/50 px-1 font-mono text-[10px] text-warn", className)}>
      TBD
    </span>
  );
}

type RecodeEntry = { id: number; fieldJobId: number | null; workDate: string; inMin: number | null; outMin: number | null; hours: number };

/** Entries on TBD with an inline pick of a real code. Submit stays blocked until this list is empty. */
export function RecodeList({
  rows,
  label,
  clock,
  onRecode,
  big,
}: {
  rows: RecodeEntry[];
  label: (row: RecodeEntry) => string;
  clock: (min: number | null) => string;
  onRecode: (id: number, costCodeId: number) => Promise<unknown>;
  big?: boolean;
}) {
  if (!rows.length) return null;
  return (
    <div className="mt-3 rounded-sm border border-warn/50 p-3" role="alert">
      <p className={cn("font-medium text-warn", big ? "text-base" : "text-sm")}>
        {rows.length === 1 ? "1 entry is" : `${rows.length} entries are`} on TBD. Pick a real cost code to submit.
      </p>
      <ul className="mt-2 space-y-2">
        {rows.map((row) => <RecodeRow key={row.id} row={row} label={label} clock={clock} onRecode={onRecode} big={big} />)}
      </ul>
    </div>
  );
}

function RecodeRow({ row, label, clock, onRecode, big }: { row: RecodeEntry; label: (row: RecodeEntry) => string; clock: (min: number | null) => string; onRecode: (id: number, costCodeId: number) => Promise<unknown>; big?: boolean }) {
  const { active, error: lookupError } = useJobCostCodes(row.fieldJobId);
  const real = active.filter((c) => !c.isDefault);
  const [err, setErr] = useState<string | null>(null);
  const day = new Date(`${row.workDate}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "numeric", day: "numeric" });
  return (
    <li className={cn("flex flex-wrap items-center gap-2", big ? "text-base" : "text-xs")}>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-mono">{day}</span> {row.inMin != null ? `${clock(row.inMin)}–${clock(row.outMin)}` : `${row.hours}h`} · {label(row)}
      </span>
      {lookupError ? (
        <span className="text-warn" role="alert">{lookupError}</span>
      ) : real.length ? (
        <select
          aria-label="Recode to"
          defaultValue=""
          className={cn("rounded-sm border border-border bg-bg text-fg", big ? "h-12 w-full px-2 text-base" : "h-7 px-1 text-xs")}
          onChange={(e) => { const id = Number(e.target.value); if (id) onRecode(row.id, id).then(() => setErr(null), (x) => setErr(x instanceof Error ? x.message : "Could not recode.")); }}
        >
          <option value="">Recode to…</option>
          {real.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.description}</option>)}
        </select>
      ) : (
        <span className="text-muted">This job has no other codes. Add one on the Job screen.</span>
      )}
      {err ? <span className="w-full text-warn">{err}</span> : null}
    </li>
  );
}
