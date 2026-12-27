/**
 * Sheet picker filter and keyboard choice. Names and roles only.
 * The rendered control is bundled the same way the password field test is.
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SHEET_PICKER_CAP,
  closedSheetPicker,
  filterSheetOptions,
  reduceSheetPicker,
  selectedSheetLabel,
  sheetOptionLabel,
  sheetPickerFieldText,
  sheetPickerKey,
  sheetPickerQuery,
  sheetPickerRows,
  type SheetOption,
  type SheetPickerState,
} from "./estimating-sheet-picker.ts";

const root = join(import.meta.dirname, "..", "..");
const require = createRequire(import.meta.url);
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function workbook(count: number): SheetOption[] {
  const named: SheetOption[] = [
    { index: 0, name: "PARTSLIST", role: "summary" },
    { index: 12, name: "PARTLIST", role: "catalog" },
    { index: 40, name: "SpecialPricing", role: "ignored" },
    { index: 41, name: "GVOSS All Templates", role: "unrecognized" },
  ];
  const rows: SheetOption[] = [];
  for (let i = 0; i < count; i += 1) {
    const found = named.find((row) => row.index === i);
    rows.push(found ?? { index: i, name: `Sheet${i}`, role: "assembly" });
  }
  return rows;
}

describe("estimating sheet filter", () => {
  const book = workbook(459);

  it("matches a sheet name without the nearby misspelling", () => {
    assert.deepEqual(
      filterSheetOptions(book, "PARTLIST").map((row) => row.name),
      ["PARTLIST"],
    );
    assert.deepEqual(
      filterSheetOptions(book, "partlist").map((row) => row.name),
      ["PARTLIST"],
    );
    assert.deepEqual(
      filterSheetOptions(book, "  PARTLIST  ").map((row) => row.index),
      [12],
    );
    assert.equal(
      filterSheetOptions(book, "PARTLIST").some((row) => row.name === "PARTSLIST"),
      false,
    );
    assert.deepEqual(
      filterSheetOptions(book, "PARTL").map((row) => row.name),
      ["PARTLIST"],
    );
  });

  it("matches SpecialPricing, GVOSS, and a role label", () => {
    assert.deepEqual(
      filterSheetOptions(book, "SpecialPricing").map((row) => row.name),
      ["SpecialPricing"],
    );
    assert.deepEqual(
      filterSheetOptions(book, "specialpricing").map((row) => row.index),
      [40],
    );
    assert.deepEqual(
      filterSheetOptions(book, "gvoss").map((row) => row.name),
      ["GVOSS All Templates"],
    );
    assert.deepEqual(
      filterSheetOptions(book, "Unrecognized").map((row) => row.name),
      ["GVOSS All Templates"],
    );
    assert.deepEqual(
      filterSheetOptions(book, "catalog").map((row) => row.name),
      ["PARTLIST"],
    );
    assert.deepEqual(
      filterSheetOptions(book, "partlist (catalog)").map((row) => row.index),
      [12],
    );
    assert.equal(sheetOptionLabel({ name: "PARTLIST", role: "catalog" }), "PARTLIST (catalog)");
  });

  it("shows every sheet when the filter is empty and the book is small", () => {
    const list = sheetPickerRows(workbook(SHEET_PICKER_CAP), "", 12);
    assert.equal(list.hint, null);
    assert.equal(list.rows.length, SHEET_PICKER_CAP + 1);
    assert.equal(list.rows[0]?.label, "None");
    assert.equal(
      list.rows.some((row) => row.label === "PARTLIST (catalog)"),
      true,
    );
  });

  it("keeps the current sheet and asks for a filter when the book is large", () => {
    const list = sheetPickerRows(book, "", 12);
    assert.equal(list.hint, "459 sheets. Type to filter.");
    assert.deepEqual(
      list.rows.map((row) => row.label),
      ["None", "PARTLIST (catalog)"],
    );
    const boundary = sheetPickerRows(workbook(SHEET_PICKER_CAP + 1), "", 0, SHEET_PICKER_CAP);
    assert.equal(boundary.hint, `${SHEET_PICKER_CAP + 1} sheets. Type to filter.`);
    assert.deepEqual(
      boundary.rows.map((row) => row.index),
      [null, 0],
    );
  });

  it("caps a broad match and says to keep typing", () => {
    const matches = filterSheetOptions(workbook(30), "sheet");
    const list = sheetPickerRows(workbook(30), "sheet", null, 5);
    assert.ok(matches.length > 5);
    assert.equal(list.rows.length, 5);
    assert.equal(list.hint, `Showing 5 of ${matches.length}. Keep typing.`);
    assert.deepEqual(
      list.rows.map((row) => row.index),
      matches.slice(0, 5).map((row) => row.index),
    );
    assert.equal(sheetPickerRows(book, "no-such-sheet", null).hint, "No matching sheet.");
  });
});

describe("estimating sheet choice", () => {
  const book = workbook(459);
  const near: SheetOption[] = [
    { index: 1, name: "PARTSLIST", role: "summary" },
    { index: 2, name: "PARTLIST", role: "catalog" },
    { index: 3, name: "Cover", role: "ignored" },
  ];

  it("selects PARTLIST when that name is typed and Enter is pressed", () => {
    const typed = sheetPickerQuery(closedSheetPicker(), "PARTLIST", book, null);
    assert.equal(typed.state.open, true);
    assert.equal(typed.state.cursor, 0);
    assert.deepEqual(
      sheetPickerRows(book, "PARTLIST", null).rows.map((row) => row.index),
      [12],
    );
    const chosen = sheetPickerKey(typed.state, "Enter", book, null);
    assert.equal(chosen.chosen, 12);
    assert.equal(typeof chosen.chosen, "number");
    assert.deepEqual(chosen.state, closedSheetPicker());
  });

  it("moves the highlight with the arrow keys and selects that sheet", () => {
    let state = sheetPickerQuery(closedSheetPicker(), "PART", near, 2).state;
    assert.deepEqual(
      sheetPickerRows(near, "PART", 2).rows.map((row) => row.index),
      [1, 2],
    );
    state = sheetPickerKey(state, "ArrowDown", near, 2).state;
    assert.equal(state.cursor, 1);
    state = sheetPickerKey(state, "ArrowDown", near, 2).state;
    assert.equal(state.cursor, 1);
    state = sheetPickerKey(state, "ArrowUp", near, 2).state;
    assert.equal(state.cursor, 0);
    state = sheetPickerKey(state, "ArrowUp", near, 2).state;
    assert.equal(state.cursor, 0);
    state = sheetPickerKey(state, "ArrowDown", near, 2).state;
    const chosen = sheetPickerKey(state, "Enter", near, 2);
    assert.equal(chosen.chosen, 2);
  });

  it("keeps the current name while the filter is empty and clears on None", () => {
    const label = selectedSheetLabel(book, 12);
    assert.equal(label, "PARTLIST (catalog)");
    let state = closedSheetPicker();
    assert.equal(sheetPickerFieldText(state, label), "PARTLIST (catalog)");
    const opened = reduceSheetPicker(state, {
      type: "focus",
      selected: 12,
      rows: sheetPickerRows(book, "", 12).rows,
    });
    state = opened.state;
    assert.equal(sheetPickerFieldText(state, label), "PARTLIST (catalog)");
    assert.equal(sheetPickerRows(book, "", 12).rows[state.cursor]?.index, 12);
    state = sheetPickerQuery(state, "PART", book, 12).state;
    assert.equal(sheetPickerFieldText(state, label), "PART");
    state = sheetPickerQuery(state, "   ", book, 12).state;
    assert.equal(state.editing, false);
    assert.equal(sheetPickerFieldText(state, label), label);
    const escaped = sheetPickerKey(
      sheetPickerQuery(state, "gvoss", book, 12).state,
      "Escape",
      book,
      12,
    );
    assert.equal(escaped.chosen, undefined);
    assert.equal(escaped.state.open, false);
    assert.equal(sheetPickerFieldText(escaped.state, label), label);
    assert.equal(sheetPickerKey(escaped.state, "Enter", book, 12).chosen, undefined);
    const cleared = sheetPickerKey(
      sheetPickerQuery(closedSheetPicker(), "none", book, 12).state,
      "Enter",
      book,
      12,
    );
    assert.equal(cleared.chosen, null);
    const clicked = reduceSheetPicker(opened.state, { type: "pick", index: 40 });
    assert.equal(clicked.chosen, 40);
    assert.equal(clicked.state.open, false);
  });
});

describe("estimating sheet picker on the desk", () => {
  it("uses one picker for every sheet role and leaves the customer select", () => {
    const desk = read("src/components/estimating-workbook-desk.tsx");
    const picker = read("src/components/estimating-sheet-picker.tsx");
    const logic = read("src/lib/estimating-sheet-picker.ts");
    const start = desk.indexOf("function SheetsTab");
    const end = desk.indexOf("function AssemblyMiss");
    const sheets = desk.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(sheets, /NAMED_CATALOGS\.map/);
    assert.equal((sheets.match(/<SheetPicker/g) ?? []).length, 2);
    assert.match(sheets, /role\("preferredSheet", "Preferred parts"\)/);
    assert.match(sheets, /role\("fallbackSheet", "Fallback parts"\)/);
    assert.match(sheets, /role\("summarySheet", "Assembly index"\)/);
    assert.match(sheets, /role\("ratesSheet", "Rates"\)/);
    assert.match(sheets, /role\("customerSheet", "Customer prices"\)/);
    assert.equal((sheets.match(/<select/g) ?? []).length, 1);
    assert.match(sheets, />Customer/);
    assert.match(sheets, /onChange\(\{ \[key\]: sheet \}\)/);
    assert.match(picker, /sheetPickerKey/);
    assert.match(picker, /sheetPickerQuery/);
    assert.match(picker, /sheetPickerFieldText/);
    assert.match(picker, /type: "pick"/);
    assert.match(picker, /type: "focus"/);
    assert.match(picker, /addEventListener\("mousedown"/);
    assert.match(picker, /role="combobox"/);
    assert.match(picker, /role="listbox"/);
    assert.match(picker, /role="option"/);
    assert.doesNotMatch(picker, /<select/);
    assert.doesNotMatch(picker, /console\./);
    assert.doesNotMatch(logic, /console\./);
    assert.doesNotMatch(`${picker}\n${logic}`, /\.cell\(/);
  });
});

type PickerModule = {
  SheetPicker: (props: {
    label: string;
    options: readonly SheetOption[];
    value: number | null;
    onChange: (sheet: number | null) => void;
    initialState?: SheetPickerState;
  }) => ReactElement;
};

let pickerMod: PickerModule;
let bundleDir = "";

async function loadPicker() {
  const rolldownPath = require.resolve("rolldown");
  const rolldownMod = (await import(pathToFileURL(rolldownPath).href)) as {
    rolldown: (options: Record<string, unknown>) => Promise<{
      write: (options: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, "sheet-picker-"));
  const bundle = await rolldownMod.rolldown({
    cwd: root,
    input: join(root, "src/components/estimating-sheet-picker.tsx"),
    external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    resolve: { alias: { "@": join(root, "src") } },
  });
  try {
    await bundle.write({ dir: bundleDir, format: "esm", entryFileNames: "sheet-picker.mjs" });
  } finally {
    await bundle.close();
  }
  pickerMod = (await import(
    pathToFileURL(join(bundleDir, "sheet-picker.mjs")).href
  )) as PickerModule;
}

function html(node: ReactElement) {
  return renderToString(node);
}

describe("estimating sheet picker control", () => {
  before(async () => {
    await loadPicker();
  });
  after(() => {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  });

  it("shows the selected sheet name and role when the filter is empty", () => {
    const page = html(
      createElement(pickerMod.SheetPicker, {
        label: "PARTLIST",
        options: workbook(459),
        value: 12,
        onChange: () => undefined,
      }),
    );
    assert.match(page, /data-testid="sheet-picker-PARTLIST"/);
    assert.match(page, /role="combobox"/);
    assert.match(page, /aria-expanded="false"/);
    assert.match(page, /value="PARTLIST \(catalog\)"/);
    assert.match(page, /placeholder="Type to filter"/);
    assert.match(page, /h-9/);
    assert.match(page, /bg-bg/);
    assert.doesNotMatch(page, /role="listbox"/);
    assert.doesNotMatch(page, /PARTSLIST/);
  });

  it("renders the filtered option and not the nearby sheet", () => {
    const page = html(
      createElement(pickerMod.SheetPicker, {
        label: "PARTLIST",
        options: workbook(459),
        value: null,
        onChange: () => undefined,
        initialState: { open: true, editing: true, query: "PARTLIST", cursor: 0 },
      }),
    );
    assert.match(page, /role="listbox"/);
    assert.match(page, /role="option"/);
    assert.match(page, /aria-selected="false"/);
    assert.match(page, />PARTLIST \(catalog\)</);
    assert.doesNotMatch(page, /PARTSLIST/);
    assert.doesNotMatch(page, /SpecialPricing/);
    assert.doesNotMatch(page, /459 sheets/);
    assert.match(page, /value="PARTLIST"/);
  });

  it("renders the current sheet and the type-to-filter hint for a large book", () => {
    const page = html(
      createElement(pickerMod.SheetPicker, {
        label: "Preferred parts",
        options: workbook(459),
        value: 12,
        onChange: () => undefined,
        initialState: { open: true, editing: false, query: "", cursor: 1 },
      }),
    );
    assert.match(page, /459 sheets\. Type to filter\./);
    assert.match(page, /value="PARTLIST \(catalog\)"/);
    assert.match(page, />None</);
    assert.match(page, />PARTLIST \(catalog\)</);
    assert.match(page, /aria-selected="true"/);
    assert.doesNotMatch(page, /Sheet0/);
    assert.doesNotMatch(page, /PARTSLIST/);
  });
});
