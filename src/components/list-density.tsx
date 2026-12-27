import { Rows2, Rows4 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { readStored } from "@/lib/legacy-keys";

export type ListDensity = "full" | "condensed";

export function useListDensity(storageKey: string, fallback: ListDensity = "full") {
  const [density, setDensity] = useState<ListDensity>(fallback);
  useEffect(() => {
    try {
      const v = readStored(localStorage, storageKey);
      if (v === "condensed" || v === "full") setDensity(v);
    } catch {
      /* ignore */
    }
  }, [storageKey]);

  function set(next: ListDensity) {
    setDensity(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      /* ignore */
    }
  }

  return [density, set] as const;
}

export function DensityToggle({
  value,
  onChange,
}: {
  value: ListDensity;
  onChange: (v: ListDensity) => void;
}) {
  return (
    <div
      className="inline-flex items-center rounded-sm border border-border bg-bg p-0.5"
      role="radiogroup"
      aria-label="List density"
    >
      <ModeBtn active={value === "full"} label="Full detail" onClick={() => onChange("full")}>
        <Rows2 className="size-3.5" aria-hidden />
      </ModeBtn>
      <ModeBtn active={value === "condensed"} label="Condensed" onClick={() => onChange("condensed")}>
        <Rows4 className="size-3.5" aria-hidden />
      </ModeBtn>
    </div>
  );
}

function ModeBtn({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "flex size-6 items-center justify-center rounded-[3px] text-muted max-sm:size-10",
        active && "bg-raised text-fg",
      )}
    >
      {children}
    </button>
  );
}
