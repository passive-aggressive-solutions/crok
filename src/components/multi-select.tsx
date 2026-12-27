import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

export function MultiSelect({
  label,
  options,
  value,
  onChange,
  placeholder = "Select…",
  disabled = false,
  compact = false,
}: {
  label?: string;
  options: string[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  function toggle(name: string) {
    if (value.includes(name)) onChange(value.filter((v) => v !== name));
    else onChange([...value, name]);
  }

  const summary =
    value.length === 0
      ? placeholder
      : value.length <= 2
        ? value.join(", ")
        : `${value.slice(0, 2).join(", ")} +${value.length - 2}`;

  return (
    <div ref={box} className="relative min-w-0">
      {label ? (
        <p className={cn("font-medium uppercase tracking-wide text-muted", compact ? "mb-0.5 text-[10px]" : "mb-1.5 text-xs")}>{label}</p>
      ) : null}
      <button
        type="button"
        className={cn(
          "flex w-full min-w-0 items-center justify-between gap-2 rounded-sm border border-border bg-bg text-left",
          compact ? "h-7 px-2.5 text-xs" : "h-11 px-3 text-sm",
          disabled && "cursor-not-allowed opacity-50",
        )}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className={cn("min-w-0 truncate", value.length ? "text-fg" : "text-subtle")}>
          {summary}
        </span>
        {compact ? null : <span className="text-xs text-muted">{value.length || ""}</span>}
      </button>
      {open ? (
        <ul
          className="absolute z-40 mt-1 max-h-64 w-full overflow-auto rounded-sm border border-border bg-surface shadow-lg"
          role="listbox"
          aria-multiselectable="true"
        >
          {options.map((name) => {
            const on = value.includes(name);
            return (
              <li key={name}>
                <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-raised">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={on}
                    onChange={() => toggle(name)}
                  />
                  <span className="min-w-0 truncate">{name}</span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
