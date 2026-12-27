import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { emptyMaterialDraft, materialAddPayload, reduceMaterialDraft, type CatalogPick } from "./material-draft.ts";
import { proposalColumns, type ProposalPrintView } from "./proposal-print-view.ts";
import { linePriceListText, partPriceSources, PART_PRICE_LIST, sourcesForPicker } from "./part-price-sources.ts";

const root = join(import.meta.dirname, "..", "..");

describe("part price sources", () => {
  it("lists each price separately and a single list returns only that price", () => {
    const sources = partPriceSources(
      { unitCost: 295.15, listPrice: 295.15, catalogs: ["GVOSS All Templates"] },
      [
        { catalog: "GVOSS All Templates", unitCost: 416.91, listPrice: 416.91 },
        { catalog: "PARTLIST", unitCost: 180, listPrice: 180 },
      ],
    );
    assert.deepEqual(
      sources.map((row) => [row.list, row.unitCost]),
      [
        [PART_PRICE_LIST, 295.15],
        ["GVOSS All Templates", 416.91],
        ["PARTLIST", 180],
      ],
    );
    assert.deepEqual(sourcesForPicker(sources, "PARTLIST"), [{ list: "PARTLIST", unitCost: 180, listPrice: 180 }]);
    assert.deepEqual(sourcesForPicker(sources, PART_PRICE_LIST).map((row) => row.unitCost), [295.15]);
    assert.equal(sourcesForPicker(sources, "").length, 3);
  });

  it("saves the chosen list price on the material line", () => {
    const item: CatalogPick = {
      id: 7,
      partNumber: "MMA_PRB Field",
      description: "Field kit",
      uom: "ea",
      unit: "ea",
      unitCost: 416.91,
      estimateCost: 416.91,
      isAssembly: true,
      priceList: "GVOSS All Templates",
    };
    const picked = reduceMaterialDraft(emptyMaterialDraft(), { type: "pick", item });
    const payload = materialAddPayload(picked);
    assert.equal(payload.unitCost, 416.91);
    assert.equal(payload.priceList, "GVOSS All Templates");
    const stored = materialAddPayload(
      reduceMaterialDraft(picked, {
        type: "pick",
        item: { ...item, unitCost: 295.15, estimateCost: 295.15, priceList: PART_PRICE_LIST },
      }),
    );
    assert.equal(stored.unitCost, 295.15);
    assert.equal(stored.priceList, PART_PRICE_LIST);
  });

  it("shows the list on a material line, a dash when none was recorded, and blank elsewhere", () => {
    assert.equal(linePriceListText("Material", "PARTLIST"), "PARTLIST");
    assert.equal(linePriceListText("Material", PART_PRICE_LIST), PART_PRICE_LIST);
    assert.equal(linePriceListText("Material", null), "—");
    assert.equal(linePriceListText("Material", ""), "—");
    assert.equal(linePriceListText("Labor", "PARTLIST"), "");
    assert.equal(linePriceListText("Equipment", null), "");
  });

  it("keeps the price list off the line row and off the proposal", () => {
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const proposal = readFileSync(join(root, "src/components/proposal-doc.tsx"), "utf8");
    const parts = readFileSync(join(root, "src/lib/parts.ts"), "utf8");
    const line = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    const table = detail.slice(detail.indexOf("function SectionTable"));
    assert.doesNotMatch(line, /line-price-list|linePriceListText|Price list/);
    assert.doesNotMatch(table, /Price list/);
    assert.doesNotMatch(proposal, /Price list/);
    assert.doesNotMatch(proposal, /priceList/);
    const view: ProposalPrintView = {
      hideAllCosts: false,
      showOverhead: true,
      showProfit: true,
      showTax: true,
    };
    assert.equal(proposalColumns(view, true).includes("priceList" as never), false);
    const list = parts.slice(parts.indexOf("export const listParts"), parts.indexOf("export const catalogStats"));
    assert.match(list, /catalog_prices cp/);
    assert.match(list, /splitPrices/);
  });
});
