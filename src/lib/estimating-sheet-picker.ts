/**
 * Filter and keyboard state for the estimating sheet picker.
 * Matches sheet names and roles only. Cell values are never read here.
 */

export type SheetOption = {
  index: number;
  name: string;
  role: string;
};

export type SheetPickRow = {
  index: number | null;
  label: string;
};

/** Empty filters longer than this ask for a typed name instead of listing every sheet. */
export const SHEET_PICKER_CAP = 80;

export type SheetPickerState = {
  open: boolean;
  editing: boolean;
  query: string;
  cursor: number;
};

export type SheetPickerResult = {
  state: SheetPickerState;
  /** Set when a row is chosen. Null clears the sheet. */
  chosen?: number | null;
};

export function sheetOptionLabel(option: { name: string; role: string }): string {
  return `${option.name} (${option.role})`;
}

export function selectedSheetLabel(options: readonly SheetOption[], value: number | null): string {
  if (value == null) return "None";
  const found = options.find((option) => option.index === value);
  return found ? sheetOptionLabel(found) : `Sheet ${value}`;
}

/** An empty filter keeps the chosen sheet in the field. Typing replaces it. */
export function sheetPickerFieldText(state: SheetPickerState, selectedLabel: string): string {
  return state.editing ? state.query : selectedLabel;
}

export function closedSheetPicker(): SheetPickerState {
  return { open: false, editing: false, query: "", cursor: 0 };
}

/** Case-insensitive substring on the sheet name, the role, or `Name (role)`. */
export function filterSheetOptions<T extends { name: string; role: string }>(
  options: readonly T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...options];
  return options.filter((option) => {
    const name = option.name.toLowerCase();
    const role = option.role.toLowerCase();
    return name.includes(q) || role.includes(q) || `${name} (${role})`.includes(q);
  });
}

function noneMatches(query: string): boolean {
  const q = query.trim().toLowerCase();
  return q.length === 0 || "none".includes(q);
}

export function sheetPickerRows(
  options: readonly SheetOption[],
  query: string,
  selected: number | null,
  cap = SHEET_PICKER_CAP,
): { rows: SheetPickRow[]; hint: string | null } {
  const q = query.trim();
  const none: SheetPickRow = { index: null, label: "None" };
  const toRow = (option: SheetOption): SheetPickRow => ({
    index: option.index,
    label: sheetOptionLabel(option),
  });
  if (!q) {
    if (options.length <= cap) return { rows: [none, ...options.map(toRow)], hint: null };
    const current =
      selected == null ? [] : options.filter((option) => option.index === selected).map(toRow);
    return {
      rows: [none, ...current],
      hint: `${options.length} sheets. Type to filter.`,
    };
  }
  const matches = filterSheetOptions(options, q);
  const head = noneMatches(q) ? [none] : [];
  if (matches.length === 0 && head.length === 0) return { rows: [], hint: "No matching sheet." };
  if (matches.length <= cap) return { rows: [...head, ...matches.map(toRow)], hint: null };
  return {
    rows: [...head, ...matches.slice(0, cap).map(toRow)],
    hint: `Showing ${cap} of ${matches.length}. Keep typing.`,
  };
}

function cursorFor(rows: readonly SheetPickRow[], selected: number | null): number {
  const at = rows.findIndex((row) => row.index === selected);
  return at < 0 ? 0 : at;
}

export function reduceSheetPicker(
  state: SheetPickerState,
  event:
    | { type: "focus"; selected: number | null; rows: readonly SheetPickRow[] }
    | { type: "query"; query: string }
    | { type: "arrow"; key: "ArrowDown" | "ArrowUp"; length: number }
    | { type: "enter"; rows: readonly SheetPickRow[] }
    | { type: "escape" }
    | { type: "close" }
    | { type: "highlight"; cursor: number }
    | { type: "pick"; index: number | null },
): SheetPickerResult {
  switch (event.type) {
    case "focus":
      return {
        state: {
          open: true,
          editing: false,
          query: "",
          cursor: cursorFor(event.rows, event.selected),
        },
      };
    case "query":
      return { state: { open: true, editing: true, query: event.query, cursor: 0 } };
    case "arrow": {
      if (event.length <= 0) return { state: { ...state, open: true, cursor: 0 } };
      const cursor =
        event.key === "ArrowDown"
          ? Math.min(state.cursor + 1, event.length - 1)
          : Math.max(state.cursor - 1, 0);
      return { state: { ...state, open: true, cursor } };
    }
    case "highlight":
      return { state: { ...state, cursor: event.cursor } };
    case "enter": {
      if (!state.open || event.rows.length === 0) return { state };
      const cursor = Math.min(Math.max(state.cursor, 0), event.rows.length - 1);
      const row = event.rows[cursor];
      if (!row) return { state };
      return { state: closedSheetPicker(), chosen: row.index };
    }
    case "pick":
      return { state: closedSheetPicker(), chosen: event.index };
    case "escape":
    case "close":
      return { state: closedSheetPicker() };
    default:
      return { state };
  }
}

/** Typing. A blank query drops back to the current sheet and the full (or capped) list. */
export function sheetPickerQuery(
  state: SheetPickerState,
  query: string,
  options: readonly SheetOption[],
  selected: number | null,
): SheetPickerResult {
  if (!query.trim()) {
    return reduceSheetPicker(state, {
      type: "focus",
      selected,
      rows: sheetPickerRows(options, "", selected).rows,
    });
  }
  return reduceSheetPicker(state, { type: "query", query });
}

export type SheetPickerKey = "ArrowDown" | "ArrowUp" | "Enter" | "Escape";

/** Arrow keys, Enter, and Escape. Enter chooses the highlighted row. */
export function sheetPickerKey(
  state: SheetPickerState,
  key: SheetPickerKey,
  options: readonly SheetOption[],
  selected: number | null,
): SheetPickerResult {
  if (key === "Escape") return reduceSheetPicker(state, { type: "escape" });
  if (key === "Enter") {
    if (!state.open) return { state };
    const rows = sheetPickerRows(options, state.editing ? state.query : "", selected).rows;
    return reduceSheetPicker(state, { type: "enter", rows });
  }
  const base = state.open
    ? state
    : reduceSheetPicker(state, {
        type: "focus",
        selected,
        rows: sheetPickerRows(options, "", selected).rows,
      }).state;
  const rows = sheetPickerRows(options, base.editing ? base.query : "", selected).rows;
  return reduceSheetPicker(base, { type: "arrow", key, length: rows.length });
}
