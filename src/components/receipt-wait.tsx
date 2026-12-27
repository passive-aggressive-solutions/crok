import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/money";
import {
  WAIT_STEPS,
  formatElapsed,
  queueLine,
  slowHint,
  statusLabel,
  stepStates,
  waitMessage,
  type WaitPhase,
} from "@/lib/receipt-wait";

function since(iso: string | number | undefined, now: number): number {
  if (iso === undefined) return 0;
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, now - t) : 0;
}

/** Document with a scan line (reading), shimmer (queued), lift (uploading), check (ready). CSS only. */
export function ReceiptScanArt({ phase, fresh = true }: { phase: WaitPhase; fresh?: boolean }) {
  const ready = phase === "ready";
  const failed = phase === "failed";
  return (
    <div className="rw-art" data-phase={phase} aria-hidden="true">
      <div className="rw-doc">
        <svg viewBox="0 0 40 50" className="rw-doc-svg">
          <path d="M3 2.5h24l10 10v35H3z" className="rw-paper" />
          <path d="M27 2.5v10h10" className="rw-fold" />
          <g className="rw-lines">
            <rect x="8" y="10" width="13" height="2.4" rx="1.2" />
            <rect x="8" y="17" width="24" height="2" rx="1" />
            <rect x="8" y="22" width="20" height="2" rx="1" />
            <rect x="8" y="27" width="22" height="2" rx="1" />
            <rect x="8" y="35" width="10" height="2" rx="1" />
            <rect x="23" y="34.5" width="9" height="3" rx="1.2" className="rw-total" />
          </g>
        </svg>
        {phase === "queued" || phase === "retrying" || phase === "uploading" ? (
          <span className="rw-shimmer" />
        ) : null}
        {phase === "reading" ? <span className="rw-scanline" /> : null}
      </div>
      {ready ? (
        <svg viewBox="0 0 24 24" className={cn("rw-badge rw-badge-ok", fresh && "rw-fresh")}>
          <circle cx="12" cy="12" r="10" />
          <path d="M7 12.5l3.2 3.2L17 9" />
        </svg>
      ) : null}
      {failed ? (
        <svg viewBox="0 0 24 24" className="rw-badge rw-badge-bad">
          <circle cx="12" cy="12" r="10" />
          <path d="M12 7v6.5M12 16.6v.4" />
        </svg>
      ) : null}
      {phase === "uploading" ? <span className="rw-up" /> : null}
    </div>
  );
}

/** Six-step indicator. The three read steps light together: the reader does them in one pass. */
export function ReceiptSteps({ phase }: { phase: WaitPhase }) {
  const states = stepStates(phase);
  const current = WAIT_STEPS.filter((_, i) => states[i] === "active" || states[i] === "failed");
  return (
    <div className="mt-3">
      <ol className="grid grid-cols-6 gap-1" aria-label="Receipt progress">
        {WAIT_STEPS.map((label, i) => (
          <li
            key={label}
            className="rw-step"
            data-state={states[i]}
            aria-current={states[i] === "active" ? "step" : undefined}
            style={{ "--rw-delay": `${Math.max(0, i - 2) * 220}ms` } as CSSProperties}
          >
            <span className="rw-step-bar" />
            <span className="mt-1 hidden min-h-[2.5em] text-[10px] leading-tight sm:block">{label}</span>
            <span className="sr-only">
              {label}:{" "}
              {states[i] === "done"
                ? "done"
                : states[i] === "active"
                  ? "in progress"
                  : states[i] === "failed"
                    ? "stopped"
                    : "next"}
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-1 text-[11px] text-muted sm:hidden" aria-hidden="true">
        {current.length ? current.join(" · ") : phase === "ready" ? "Done" : ""}
      </p>
    </div>
  );
}

export type ReceiptWaitCardProps = {
  id: number;
  filename: string;
  jobLine?: string;
  phase: WaitPhase;
  /** When the clock starts (ISO from the server, or ms for a local upload). */
  startedAt?: string | number;
  now: number;
  queueAhead?: number | null;
  /** Failure detail shown under the headline. */
  error?: string;
  actions?: ReactNode;
};

/** A receipt that is uploading, in line, being read, or that failed before it was read. */
export function ReceiptWaitCard({
  id,
  filename,
  jobLine,
  phase,
  startedAt,
  now,
  queueAhead,
  error,
  actions,
}: ReceiptWaitCardProps) {
  const elapsed = since(startedAt, now);
  const failed = phase === "failed";
  const message = failed && error ? error : waitMessage(phase, now, id);
  const place = phase === "queued" || phase === "retrying" ? queueLine(queueAhead) : null;
  const hint = slowHint(phase, elapsed);
  return (
    <div className="rw-card flex min-w-0 max-w-full gap-3" data-phase={phase}>
      <ReceiptScanArt phase={phase} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-sm font-medium" title={filename}>
            {filename}
          </p>
          {!failed ? (
            <span
              className="shrink-0 font-mono text-xs text-muted tabular-nums"
              aria-label={`Waiting ${formatElapsed(elapsed)}`}
            >
              {formatElapsed(elapsed)}
            </span>
          ) : null}
        </div>
        {jobLine ? <p className="truncate text-xs text-muted">{jobLine}</p> : null}
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <p
            role="status"
            aria-live="polite"
            className={cn(
              "text-[11px] font-semibold uppercase tracking-wider",
              failed ? "text-danger" : "text-primary",
            )}
          >
            {statusLabel(phase)}
          </p>
          {place ? (
            <span className="rounded-full border border-border bg-raised px-2 py-px text-[11px] text-muted">
              {place}
            </span>
          ) : null}
        </div>
        <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-sm leading-5 text-fg/85">
          <span key={message} className="rw-message">
            {message}
          </span>
        </p>
        {hint && !failed ? <p className="text-xs text-muted">{hint}</p> : null}
        <ReceiptSteps phase={phase} />
        {actions ? <div className="mt-3 flex flex-wrap justify-end gap-1">{actions}</div> : null}
      </div>
    </div>
  );
}

/** Head of a read receipt: checkmark (animated when it finished while you watched) and the summary. */
export function ReceiptReadyBanner({
  vendor,
  total,
  readMs,
  fresh,
  failed,
  failedNote,
  note,
  suggested,
  hint,
  onRetry,
  retrying,
}: {
  vendor: string;
  total: number;
  readMs?: number;
  fresh: boolean;
  failed?: boolean;
  failedNote?: string;
  /** Conflicting figures when the total was left blank. */
  note?: string;
  /** The total was inferred. The person still checks it and accepts. */
  suggested?: boolean;
  /** Why the total, date, or vendor is a suggestion. */
  hint?: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const phase: WaitPhase = failed ? "failed" : "ready";
  return (
    <div
      className={cn("rw-ready mb-2 flex min-w-0 max-w-full items-center gap-3", fresh && "rw-ready-fresh")}
      data-phase={phase}
    >
      <ReceiptScanArt phase={phase} fresh={fresh} />
      <div className="min-w-0 flex-1">
        <p
          role="status"
          aria-live="polite"
          className={cn(
            "text-[11px] font-semibold uppercase tracking-wider",
            failed ? "text-danger" : "text-ok",
          )}
        >
          {failed ? "We couldn't read this one" : "Read and ready"}
          {!failed && readMs && readMs > 0 ? (
            <span className="ml-2 font-normal normal-case tracking-normal text-muted">
              {" "}
              in {formatElapsed(readMs)}
            </span>
          ) : null}
        </p>
        {failed ? (
          <p className="mt-0.5 text-sm text-fg/85">
            {failedNote || "Try again, or type the total from the photo below and accept."}
          </p>
        ) : (
          <p className="mt-0.5 break-words text-sm [overflow-wrap:anywhere]">
            <span className="font-medium">{vendor || "Vendor not found"}</span>
            <span className="text-muted"> · </span>
            <span className="font-mono tabular-nums">
              {total > 0 ? formatMoney(total) : note ? "Total needs a check" : "Total not found"}
              {total > 0 && suggested ? <span className="font-sans text-muted"> suggested</span> : null}
            </span>
            <span className="text-muted"> · check it and accept</span>
          </p>
        )}
        {!failed && hint ? (
          <p className="mt-0.5 break-words text-xs text-muted [overflow-wrap:anywhere]">{hint}</p>
        ) : null}
        {!failed && note ? <p className="mt-0.5 break-words text-xs text-warn [overflow-wrap:anywhere]">{note}</p> : null}
      </div>
      {failed && onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="h-8 shrink-0 rounded-sm border border-border bg-raised px-3 text-xs font-medium hover:border-border-strong disabled:opacity-40"
        >
          {retrying ? "Trying…" : "Try again"}
        </button>
      ) : null}
    </div>
  );
}
