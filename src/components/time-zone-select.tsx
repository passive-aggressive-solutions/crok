import { useMemo, useState } from "react";
import { Input, Label } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { filterTimeZones, readSupportedTimeZones } from "@/lib/time-zones";

/**
 * Searchable IANA zone list. Common US zones come first.
 * Choosing a zone does not save by itself. The office form's save bar does.
 */
export function TimeZoneSelect({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  disabled?: boolean;
  onChange: (zone: string) => void;
}) {
  const zones = useMemo(() => readSupportedTimeZones(), []);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const matches = filterTimeZones(zones, query).slice(0, 40);
  const label = value.replace(/_/g, " ");

  function pick(zone: string) {
    onChange(zone);
    setQuery("");
    setOpen(false);
  }

  return (
    <div>
      <Label htmlFor={id} className="mb-0 text-xs">
        Time zone
      </Label>
      <Input
        id={id}
        className="mt-0.5 h-8 py-0 text-xs"
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        disabled={disabled}
        value={open ? query : label}
        placeholder="Search time zones"
        onFocus={() => {
          if (disabled) return;
          setOpen(true);
          setQuery("");
          setCursor(0);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setCursor(0);
        }}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setCursor((n) => Math.min(n + 1, Math.max(matches.length - 1, 0)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setCursor((n) => Math.max(n - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            const hit = matches[cursor];
            if (hit) pick(hit);
          } else if (e.key === "Escape") {
            setOpen(false);
            setQuery("");
          }
        }}
        onBlur={() => {
          window.setTimeout(() => setOpen(false), 120);
        }}
      />
      {open && !disabled ? (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Time zones"
          className="mt-1 max-h-56 overflow-y-auto rounded-sm border border-border bg-surface"
        >
          {matches.length === 0 ? (
            <li className="px-2 py-1.5 text-xs text-muted">No match.</li>
          ) : (
            matches.map((zone, index) => (
              <li key={zone} role="option" aria-selected={zone === value}>
                <button
                  type="button"
                  className={cn(
                    "flex w-full min-h-8 items-center px-2 py-1.5 text-left text-xs [@media(pointer:coarse)]:min-h-11",
                    zone === value ? "bg-raised text-fg" : "text-muted hover:text-fg",
                    index === cursor && "outline outline-1 outline-border-strong",
                  )}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(zone)}
                >
                  {zone.replace(/_/g, " ")}
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
      {!open && value ? <p className="mt-0.5 text-[11px] text-muted">{value}</p> : null}
    </div>
  );
}
