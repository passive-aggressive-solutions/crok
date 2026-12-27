/** Shared Diagnostics UI pieces (core). No add-on imports. */
import { useState } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";

export type DiagTone = "ok" | "warn" | "fault";

export function pingText(ms: number | null | undefined, ok: boolean | undefined, seen = true): string {
  if (!seen) return "no sweep";
  if (!ok || ms == null || !Number.isFinite(ms)) return "no reply";
  return ms < 1 ? `${ms.toFixed(2)} ms` : `${ms.toFixed(1)} ms`;
}

export function healthOf(ping: number, ok: boolean): "ok" | "warn" | "fault" {
  if (!ok) return "fault";
  if (ping > 180) return "warn";
  return "ok";
}

export function tbLabel(tb: number) {
  if (!Number.isFinite(tb) || tb <= 0) return "0 KB";
  const bytes = tb * 1024 ** 4;
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (tb < 1) return `${(tb * 1024).toFixed(2)} GB`;
  const rounded = Math.round(tb * 100) / 100;
  return `${rounded} TB`;
}

export function Meter({ pct }: { pct: number }) {
  return (
    <span className="mt-2 block h-2 overflow-hidden rounded-sm bg-raised">
      <span className="block h-full bg-primary/80" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </span>
  );
}

export function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted">{k}</dt>
      <dd className="mt-0.5 text-sm">{v}</dd>
    </div>
  );
}

export function toneClass(tone?: "ok" | "warn" | "fault") {
  if (tone === "ok") return "text-ok";
  if (tone === "warn") return "text-warn";
  if (tone === "fault") return "text-danger";
  return "text-muted";
}

export function Tile({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  hint: string;
  tone?: "ok" | "warn" | "fault";
}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface p-3">
      <div className="flex items-center gap-2 text-muted">
        <span className="flex size-8 items-center justify-center rounded-sm bg-raised">
          <Icon className="size-4" />
        </span>
        <span className="text-[10px] font-medium uppercase tracking-[0.16em]">{label}</span>
      </div>
      <p
        className={cn(
          "mt-2 break-words font-display text-2xl font-semibold tabular-nums tracking-tight [overflow-wrap:anywhere]",
          tone === "ok" && "text-ok",
          tone === "warn" && "text-warn",
          tone === "fault" && "text-danger",
        )}
      >
        {value}
      </p>
      <p className="mt-0.5 break-words text-xs text-muted [overflow-wrap:anywhere]">{hint}</p>
    </div>
  );
}

export function FaultBoard({
  faults,
  onOpen,
}: {
  faults: { id: string; n: number; label: string; where: string; detail: string; ok: boolean; tab: string }[];
  onOpen: (tab: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const bad = faults.filter((f) => !f.ok);
  if (!bad.length) return null;
  const summary = `${faults.length - bad.length}/${faults.length} · ${bad
    .slice(0, 2)
    .map((f) => f.label)
    .join(", ")}`;

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 rounded-sm border border-danger bg-danger/20 px-2.5 py-1.5 text-left"
        aria-expanded={open}
      >
        <span className="flex size-5 shrink-0 items-center justify-center font-mono text-sm leading-none text-fg">
          {open ? "−" : "+"}
        </span>
        <span className="text-xs font-semibold text-danger">{open ? "Sources" : summary}</span>
        {!open && bad[0] ? (
          <span className="ml-auto truncate text-[11px] font-medium text-danger">{bad[0].detail}</span>
        ) : null}
      </button>
      {open ? (
        <div className="mt-1.5 flex flex-col gap-1.5">
          {faults.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => onOpen(f.tab)}
              className={cn(
                "flex w-full items-baseline gap-2 rounded-sm border px-2.5 py-1.5 text-left",
                f.ok ? "border-ok/30 bg-ok/10" : "border-danger bg-danger/20",
              )}
            >
              <span className="w-5 shrink-0 font-mono text-[10px] text-muted">{String(f.n).padStart(2, "0")}</span>
              <span className={cn("w-28 shrink-0 text-xs font-semibold", f.ok ? "text-ok" : "text-danger")}>{f.label}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted">{f.where}</span>
              <span className={cn("shrink-0 text-[11px] font-medium", f.ok ? "text-fg" : "text-danger")}>
                {f.ok ? f.detail : `fault · ${f.detail}`}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
