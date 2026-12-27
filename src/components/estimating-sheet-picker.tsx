import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/cn";
import { input } from "@/lib/account-ui";
import {
  closedSheetPicker,
  reduceSheetPicker,
  selectedSheetLabel,
  sheetPickerFieldText,
  sheetPickerKey,
  sheetPickerQuery,
  sheetPickerRows,
  type SheetOption,
  type SheetPickerKey,
  type SheetPickerState,
} from "@/lib/estimating-sheet-picker";

/**
 * Type-to-filter sheet list for the estimating workbook.
 * Choosing a sheet does not save by itself. The desk save bar does.
 * An empty filter keeps the current sheet name and role in the field.
 * Sheet names and roles only — cell values are not passed in.
 */
export function SheetPicker({
  label,
  options,
  value,
  onChange,
  initialState,
}: {
  label: string;
  options: readonly SheetOption[];
  value: number | null;
  onChange: (sheet: number | null) => void;
  initialState?: SheetPickerState;
}) {
  const listId = useId();
  const inputId = useId();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState<SheetPickerState>(initialState ?? closedSheetPicker());
  const selectedLabel = selectedSheetLabel(options, value);
  const list = sheetPickerRows(options, state.editing ? state.query : "", value);
  const cursor = list.rows.length === 0 ? 0 : Math.min(state.cursor, list.rows.length - 1);
  const shown = sheetPickerFieldText(state, selectedLabel);

  useEffect(() => {
    return () => {
      if (blurTimer.current != null) clearTimeout(blurTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!state.open) return;
    function onDoc(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) {
        setState((cur) => (cur.open ? closedSheetPicker() : cur));
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [state.open]);

  useEffect(() => {
    if (!state.open || state.editing) return;
    field.current?.select();
  }, [state.open, state.editing]);

  useEffect(() => {
    if (!state.open) return;
    document.getElementById(`${listId}-opt-${cursor}`)?.scrollIntoView({ block: "nearest" });
  }, [state.open, state.query, cursor, listId]);

  function commit(result: { state: SheetPickerState; chosen?: number | null }) {
    setState(result.state);
    if (result.chosen !== undefined) onChange(result.chosen);
  }

  function blurSoon() {
    if (blurTimer.current != null) clearTimeout(blurTimer.current);
    blurTimer.current = setTimeout(() => {
      blurTimer.current = null;
      const active = document.activeElement;
      if (active && box.current?.contains(active)) return;
      setState((cur) => (cur.open ? closedSheetPicker() : cur));
    }, 120);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const key = event.key;
    if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Enter" && key !== "Escape") return;
    if (key === "Enter" && !state.open) return;
    event.preventDefault();
    const result = sheetPickerKey(state, key as SheetPickerKey, options, value);
    commit(result);
    if (key === "Escape" || result.chosen !== undefined) event.currentTarget.blur();
  }

  return (
    <div ref={box} className="min-w-0" data-testid={`sheet-picker-${label}`}>
      <label htmlFor={inputId} className="block text-sm text-fg">
        {label}
      </label>
      <input
        ref={field}
        id={inputId}
        className={cn(input, "mt-1 block w-full")}
        role="combobox"
        aria-expanded={state.open}
        aria-controls={state.open ? listId : undefined}
        aria-activedescendant={
          state.open && list.rows.length > 0 ? `${listId}-opt-${cursor}` : undefined
        }
        aria-autocomplete="list"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        value={shown}
        placeholder="Type to filter"
        onFocus={() => {
          const rows = sheetPickerRows(options, "", value).rows;
          commit(reduceSheetPicker(state, { type: "focus", selected: value, rows }));
        }}
        onChange={(event) => commit(sheetPickerQuery(state, event.target.value, options, value))}
        onKeyDown={onKeyDown}
        onBlur={blurSoon}
        onMouseUp={() => {
          if (!state.editing) field.current?.select();
        }}
      />
      {state.open ? (
        <div
          className="mt-1 max-h-56 overflow-y-auto rounded-md border border-border bg-surface"
          onMouseDown={(event) => event.preventDefault()}
        >
          {list.hint ? (
            <p className="border-b border-border px-2 py-1.5 text-xs text-muted">{list.hint}</p>
          ) : null}
          {list.rows.length ? (
            <ul id={listId} role="listbox" aria-label={label} className="py-1">
              {list.rows.map((row, index) => (
                <li
                  key={row.index == null ? "none" : row.index}
                  id={`${listId}-opt-${index}`}
                  role="option"
                  aria-selected={row.index === value}
                  className={cn(
                    "flex min-h-9 cursor-pointer items-center px-2 text-left text-sm",
                    row.index === value
                      ? "bg-raised font-medium text-fg"
                      : "text-fg hover:bg-raised",
                    index === cursor && "outline outline-1 outline-border-strong",
                  )}
                  onMouseEnter={() =>
                    setState(
                      (cur) => reduceSheetPicker(cur, { type: "highlight", cursor: index }).state,
                    )
                  }
                  onClick={() => {
                    commit(reduceSheetPicker(state, { type: "pick", index: row.index }));
                    field.current?.blur();
                  }}
                >
                  {row.label}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
