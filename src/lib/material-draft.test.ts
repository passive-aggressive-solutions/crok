import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { join } from "node:path";
import { emptyLineHours } from "./catalog-line-hours.ts";
import {
  catalogSearchQueryKey,
  emptyMaterialDraft,
  isCatalogSearchForList,
  addLineData,
  materialAddPayload,
  reduceMaterialDraft,
  rowEditFromLine,
  rowEditPayload,
  pickerEventOutside,
  switchCatalogList,
  type CatalogPick,
  type MaterialDraft,
} from "./material-draft.ts";

const zeroHours = { ...emptyLineHours(), editedHours: [] as string[] };

const partA: CatalogPick = {
  id: 11,
  partNumber: "P-100",
  description: "Copper pipe",
  uom: "lf",
  unit: "ea",
  unitCost: 12.5,
  isAssembly: false,
};

const assemblyB: CatalogPick = {
  id: 42,
  partNumber: "ASM-2",
  description: "Main panel",
  uom: "ea",
  unit: "box",
  unitCost: 400,
  isAssembly: true,
};

function pick(item: CatalogPick) {
  return reduceMaterialDraft(emptyMaterialDraft(), { type: "pick", item });
}

function assertBlank(draft: MaterialDraft, part = "") {
  assert.deepEqual(draft, { ...emptyMaterialDraft(), part });
}

describe("material line pick", () => {
  it("Pick part A, switch to Assemblies, pick assembly B: the payload is all B", () => {
    let draft = pick(partA);
    draft = reduceMaterialDraft(draft, { type: "editQty", qty: "9" });
    draft = reduceMaterialDraft(draft, { type: "editDesc", desc: "leftover from A" });
    draft = reduceMaterialDraft(draft, { type: "editCost", cost: "1" });
    draft = reduceMaterialDraft(draft, { type: "editUnit", unit: "lf" });
    draft = reduceMaterialDraft(draft, { type: "listChange" });
    assertBlank(draft);
    draft = reduceMaterialDraft(draft, { type: "pick", item: assemblyB });
    assert.deepEqual(draft.picked, {
      id: assemblyB.id,
      isAssembly: true,
      partNumber: assemblyB.partNumber,
    });
    assert.equal(draft.descTouched, false);
    assert.equal(draft.costTouched, false);
    assert.deepEqual(materialAddPayload(draft, "Section header"), {
      partNumber: "ASM-2",
      description: "Main panel",
      qty: 1,
      unit: "ea",
      unitCost: 400,
      tabItemId: null,
      ...zeroHours,
      priceList: "Part price",
    });
    const shadow = materialAddPayload(emptyMaterialDraft(), "LED high-bay fixture");
    assert.equal(shadow.description, "");
    assert.equal(shadow.partNumber, "");
    assert.equal(shadow.qty, 1);
    assert.equal(shadow.unit, "ea");
    assert.equal(shadow.unitCost, 0);

    const merged = reduceMaterialDraft(pick(partA), { type: "pick", item: assemblyB });
    assert.equal(merged.qty, "1");
    const kit = reduceMaterialDraft(emptyMaterialDraft(), {
      type: "pick",
      item: { ...assemblyB, unitCost: 133.24, estimateCost: 450.91, priceFlag: "Unpriced: BARE" },
    });
    assert.equal(kit.cost, "450.91");
    assert.match(kit.desc, /Unpriced: BARE/);
    assert.equal(materialAddPayload(kit).unitCost, 450.91);
    assert.equal(merged.desc, "Main panel");
    assert.equal(merged.unit, "ea");
    assert.equal(merged.cost, "400.00");
    assert.equal(merged.picked?.id, assemblyB.id);
    assert.notEqual(merged.desc, partA.description);
    assert.notEqual(merged.cost, String(partA.unitCost));
  });

  it("a shell add sends the same line as the estimate editor, into the shell section", () => {
    const draft = reduceMaterialDraft(pick(assemblyB), { type: "editQty", qty: "2" });
    const payload = materialAddPayload(draft);
    const editor = addLineData({ ref: "draft", section: "Material", estimateSectionId: 7, payload });
    const shell = addLineData({ ref: "draft", section: "Material", estimateSectionId: 42, payload });
    const { estimateSectionId: editorSection, ...editorRest } = editor;
    const { estimateSectionId: shellSection, ...shellRest } = shell;
    assert.deepEqual(shellRest, editorRest);
    assert.equal(editorSection, 7);
    assert.equal(shellSection, 42);
    assert.equal(shell.section, "Material");
    assert.equal(shell.qty, 2);
    assert.equal(shell.partNumber, "ASM-2");
    assert.equal(shell.unitCost, 400);
    assert.equal(shell.priceList, "Part price");
    assert.equal(shell.shopHours, payload.shopHours);
    assert.deepEqual(shell.editedHours, payload.editedHours);
  });

  it("Pick A, switch tabs without picking: the fields are empty", () => {
    const dirty = reduceMaterialDraft(pick(partA), { type: "editQty", qty: "4" });
    assertBlank(reduceMaterialDraft(dirty, { type: "listChange" }));
    assertBlank(reduceMaterialDraft(dirty, { type: "sectionChange" }));
    const back = reduceMaterialDraft(
      reduceMaterialDraft(dirty, { type: "sectionChange", tabItem: null }),
      { type: "sectionChange" },
    );
    assertBlank(back);
  });

  it("Pick A, then type a different part number: the description, unit and cost are cleared", () => {
    const draft = reduceMaterialDraft(pick(partA), { type: "typePart", partNumber: "P-999" });
    assert.equal(draft.part, "P-999");
    assert.equal(draft.desc, "");
    assert.equal(draft.unit, "ea");
    assert.equal(draft.cost, "");
    assert.equal(draft.qty, "1");
    assert.equal(draft.picked, null);
    assert.equal(draft.descTouched, false);
    assert.equal(draft.costTouched, false);
    assert.deepEqual(materialAddPayload(draft), {
      partNumber: "P-999",
      description: "",
      qty: 1,
      unit: "ea",
      unitCost: 0,
      tabItemId: null,
      priceList: null,
      ...zeroHours,
    });

    const same = reduceMaterialDraft(pick(partA), {
      type: "typePart",
      partNumber: partA.partNumber,
    });
    assert.equal(same.desc, partA.description);
    assert.equal(same.unit, "lf");
    assert.equal(same.cost, "12.50");
    assert.equal(same.picked?.id, partA.id);

    const diverged = { ...pick(partA), part: "OTHER" };
    assert.deepEqual(materialAddPayload(diverged), {
      partNumber: "OTHER",
      description: "",
      qty: 1,
      unit: "ea",
      unitCost: 0,
      tabItemId: null,
      priceList: null,
      ...zeroHours,
    });
  });

  it("a corrected description stays when that list row is applied again and hours change", () => {
    const item = {
      id: 7,
      code: "CAD-1",
      name: "CAD Design Service",
      description: "CAD Sesign Service",
      uom: "ea",
      unitCost: 120,
    };
    let draft = reduceMaterialDraft(emptyMaterialDraft(), { type: "applyTabItem", item, force: true });
    assert.equal(draft.desc, "CAD Sesign Service");
    draft = reduceMaterialDraft(draft, { type: "editDesc", desc: "CAD Design Service" });
    draft = reduceMaterialDraft(draft, { type: "editEng", eng: "" });
    draft = reduceMaterialDraft(draft, { type: "editEng", eng: "3" });
    draft = reduceMaterialDraft(draft, { type: "applyTabItem", item, force: true });
    assert.equal(draft.desc, "CAD Design Service");
    assert.equal(draft.descTouched, true);
    assert.equal(draft.eng, "3");
    draft = reduceMaterialDraft(draft, { type: "holdSavedDescription", desc: "CAD Design Service" });
    draft = reduceMaterialDraft(draft, { type: "applyTabItem", item, force: true });
    assert.equal(draft.desc, "CAD Design Service");
    const other = { ...item, id: 8, name: "Shop labor", description: "Shop labor", code: "SH-1" };
    draft = reduceMaterialDraft(draft, { type: "applyTabItem", item: other, force: true });
    assert.equal(draft.desc, "Shop labor");
    assert.equal(draft.descTouched, false);
  });

  it("a catalog pick keeps every hour bucket at four decimals until that bucket is edited", () => {
    const picked = reduceMaterialDraft(emptyMaterialDraft(), {
      type: "pick",
      item: {
        ...assemblyB,
        engHours: 1.355,
        engOtHours: 0.125,
        shopHours: 0.7,
        suDbHours: 1.71,
        suDbOtHours: 0.3333,
        sbHours: 2,
        sbOtHours: 0.5,
        shopWireHours: 0.25,
        priceList: "PARTLIST",
      },
    });
    assert.equal(picked.eng, "1.36");
    assert.equal(picked.shop, "0.70");
    assert.equal(picked.hours.engHours, 1.355);
    assert.equal(picked.hours.suDbHours, 1.71);
    const sent = materialAddPayload(picked);
    assert.equal(sent.engHours, 1.355);
    assert.equal(sent.engOtHours, 0.125);
    assert.equal(sent.shopHours, 0.7);
    assert.equal(sent.suDbHours, 1.71);
    assert.equal(sent.suDbOtHours, 0.3333);
    assert.equal(sent.sbHours, 2);
    assert.equal(sent.sbOtHours, 0.5);
    assert.equal(sent.shopWireHours, 0.25);
    assert.deepEqual(sent.editedHours, []);
    const edited = reduceMaterialDraft(picked, { type: "editEng", eng: "2" });
    const next = materialAddPayload(edited);
    assert.equal(next.engHours, 2);
    assert.equal(next.suDbHours, 1.71);
    assert.equal(next.shopHours, 0.7);
    assert.deepEqual(next.editedHours, ["engHours"]);
  });

  it("adding or cancelling a line clears the picked item and the derived fields", () => {
    const dirty = reduceMaterialDraft(pick(partA), { type: "editQty", qty: "6" });
    assertBlank(reduceMaterialDraft(dirty, { type: "added" }));
    assertBlank(reduceMaterialDraft(dirty, { type: "cancelled" }));
  });

  it("editing an existing row cannot take the picker's part, description, or cost", () => {
    const picked = reduceMaterialDraft(pick(partA), { type: "editCost", cost: "99" });
    const row = { description: "Existing feeder", qty: 4, unitCost: 22 };
    const edit = rowEditFromLine(row);
    assert.deepEqual(rowEditPayload(edit), {
      description: "Existing feeder",
      qty: 4,
      unitCost: 22,
    });
    assert.notEqual(edit.description, picked.desc);
    assert.notEqual(edit.unitCost, picked.cost);
    const cancelled = reduceMaterialDraft(picked, { type: "cancelled" });
    assertBlank(cancelled);
    assert.deepEqual(rowEditPayload(edit), {
      description: "Existing feeder",
      qty: 4,
      unitCost: 22,
    });

    const ui = readFileSync(join(import.meta.dirname, "../components/line-items.tsx"), "utf8");
    const editor = ui.slice(ui.indexOf("function LineRow"));
    assert.match(editor, /rowEditFromLine\(row\)/);
    assert.match(editor, /rowEditPayload\(current\)/);
    assert.doesNotMatch(editor, /partNumber:/);
    assert.doesNotMatch(editor, /picked/);
    assert.doesNotMatch(editor, /draft/);
  });

  it("switching catalog lists resets the search needle and drops the other list's cache", () => {
    const searching = { list: "parts" as const, needle: "cop", open: true };
    const toAssemblies = switchCatalogList(searching, "assemblies");
    assert.deepEqual(toAssemblies.state, { list: "assemblies", needle: "", open: true });
    assert.equal(toAssemblies.dropList, "parts");
    assert.equal(isCatalogSearchForList(catalogSearchQueryKey("cop", "parts"), "parts"), true);
    assert.equal(isCatalogSearchForList(catalogSearchQueryKey("", "assemblies"), "parts"), false);
    assert.equal(isCatalogSearchForList(["other", "", "parts"], "parts"), false);

    const same = switchCatalogList(searching, "parts");
    assert.equal(same.dropList, null);
    assert.equal(same.state.needle, "cop");
    assert.equal(same.state.open, false, "the open chip closes the results and leaves the needle");
    const reopen = switchCatalogList(same.state, "parts");
    assert.equal(reopen.dropList, null);
    assert.equal(reopen.state.open, true);
    assert.equal(reopen.state.needle, "cop");
    const inside = {} as Node;
    const outside = {} as Node;
    const root = { contains: (node: Node | null) => node === inside };
    assert.equal(pickerEventOutside(root, inside), false);
    assert.equal(pickerEventOutside(root, outside), true);
    assert.equal(pickerEventOutside(null, inside), true);
    assert.equal(pickerEventOutside(root, null), true);

    const back = switchCatalogList(toAssemblies.state, "parts");
    assert.equal(back.state.needle, "");
    assert.equal(back.dropList, "assemblies");
  });

  it("the material line form clears on chip, typing, section, add, and cancel", () => {
    const ui = readFileSync(join(import.meta.dirname, "../components/line-items.tsx"), "utf8");
    const picker = readFileSync(join(import.meta.dirname, "../components/part-picker.tsx"), "utf8");
    assert.match(ui, /type: "listChange"/);
    assert.match(ui, /type: "typePart"/);
    assert.match(ui, /type: "sectionChange"/);
    assert.match(ui, /type: "added"/);
    assert.match(ui, /type: "cancelled"/);
    assert.match(ui, /type: "pick"/);
    assert.match(ui, /materialAddPayload\(draft\)/);
    assert.match(ui, /addLineData\(/);
    assert.match(ui, /lineHoursFromPick/);
    const draft = readFileSync(join(import.meta.dirname, "material-draft.ts"), "utf8");
    assert.match(draft, /editedHours: payload.editedHours/);
    assert.match(draft, /suDbHours: payload.suDbHours/);
    assert.match(readFileSync(join(import.meta.dirname, "../components/part-picker.tsx"), "utf8"), /pickerHourText/);
    assert.doesNotMatch(readFileSync(join(import.meta.dirname, "material-draft.ts"), "utf8"), /desc\.trim\(\) \|\| header/);
    const partField = picker.slice(picker.indexOf("onKeyDown"));
    assert.match(partField, /event\.key === "Enter"/);
    assert.match(partField, /preventDefault\(\)/);
    assert.match(ui, /rowEditPayload/);
    assert.doesNotMatch(picker, />Assemblies</);
    assert.match(picker, /dismissResults/);
    assert.match(picker, /pointerdown/);
    assert.match(picker, /Escape/);
    assert.match(picker, /pickerEventOutside/);
    const dismiss = picker.slice(picker.indexOf("function dismissResults"), picker.indexOf("function dismissResults") + 120);
    assert.match(dismiss, /setOpen\(false\)/);
    assert.doesNotMatch(dismiss, /onPick|onPartNumber|onListChange/);
    assert.match(picker, /onListChange\("parts"\)/);
    assert.match(picker, /onListChange/);
    assert.match(picker, /catalogSearchQueryKey/);
    assert.doesNotMatch(picker, /text-\[10px\]/);
    const job = readFileSync(join(import.meta.dirname, "../components/job-materials.tsx"), "utf8");
    assert.match(job, /from "@\/components\/part-picker"/);
    assert.match(ui, /from "@\/components\/part-picker"/);
  });

  it("the add-line row hides eng and shop inputs and keeps catalog hours", () => {
    const ui = readFileSync(join(import.meta.dirname, "../components/line-items.tsx"), "utf8");
    const form = ui.slice(ui.indexOf('data-help="est-add-line"'), ui.indexOf("function LineRow"));
    assert.doesNotMatch(form, /aria-label="Eng hours"/);
    assert.doesNotMatch(form, /aria-label="Shop hours"/);
    assert.doesNotMatch(form, /placeholder="EN"/);
    assert.doesNotMatch(form, /placeholder="SH"/);
    assert.doesNotMatch(form, /type: "editEng"/);
    assert.doesNotMatch(form, /type: "editShop"/);
    assert.match(form, /lineHoursFromPick\(item\)/);
    assert.match(form, /fieldFloor=\{44\}/);
    assert.match(form, /inputClassName="h-11 min-h-11 py-\[11px\]"/);
    const picker = readFileSync(join(import.meta.dirname, "../components/part-picker.tsx"), "utf8");
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    assert.match(picker, /estimate-catalog-slot/);
    assert.match(detail, /id="estimate-catalog-slot"/);
    assert.ok(detail.indexOf("CopySectionFromProposal") < detail.indexOf('id="estimate-catalog-slot"'), "Catalog sits after Copy section");
    assert.ok(picker.indexOf("{fields}") < picker.indexOf("{aside}"), "Add sits after Price on the add-line row");
    assert.match(picker, /catalogSelectWidth\(catalog \|\| "All"\)/);
    assert.match(picker, /max-w-\[20rem\]/);
    assert.match(picker, /floorPx=\{fieldFloor\}/);
    assert.match(picker, /lockHeight=\{lockHeight\}/);
    assert.match(picker, /items-center/);
    assert.match(picker, /items-start/);
    const fit = readFileSync(join(import.meta.dirname, "../components/fit-field.tsx"), "utf8");
    assert.match(fit, /Math\.max\(needed, floorPx\)/);
    const job = readFileSync(join(import.meta.dirname, "../components/job-materials.tsx"), "utf8");
    assert.match(job, /inputClassName="h-9"/);
    assert.doesNotMatch(job, /fieldFloor/);
    const hours = readFileSync(join(import.meta.dirname, "material-draft.ts"), "utf8");
    assert.match(hours, /hours: lineHoursFromPick\(event\.item\)/);
  });
});
