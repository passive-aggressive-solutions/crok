import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { estimateListPrice, estimateUnitCost, priceFlag, quoteForEstimate, quoteKit, type KitEdge } from "./kit-price.ts";

function edge(
  assemblyId: number,
  componentId: number,
  qty: number,
  partNumber: string,
  unitCost: number | null,
  listPrice: number | null = unitCost,
  supplied = false,
): KitEdge {
  return { assemblyId, componentId, qty, partNumber, unitCost, listPrice, supplied };
}

describe("kit price for a new estimate line", () => {
  it("uses qty times sub-part cost and list, and leaves a plain item on its own price", () => {
    const edges = [edge(1, 2, 1, "BOX", 450.91, 500)];
    const quote = quoteKit(1, edges);
    assert.equal(quote.hasMembers, true);
    assert.equal(quote.cost, 450.91);
    assert.equal(quote.list, 500);
    assert.deepEqual(quote.unpriced, []);
    assert.equal(estimateUnitCost(133.24, quote), 133.24);
    assert.equal(estimateListPrice(133.24, quote), 133.24);
    assert.equal(estimateUnitCost(12, quoteKit(9, edges)), 12);
  });

  it("rolls nested sub-parts and stops a loop without using the stored parent price", () => {
    const nested = [
      edge(1, 2, 2, "KIT", 999, 999),
      edge(2, 3, 3, "LEAF", 4, 5),
    ];
    const deep = quoteKit(1, nested);
    assert.equal(deep.cost, 24);
    assert.equal(deep.list, 30);
    assert.equal(deep.cycles.length, 0);

    const loop = [
      edge(1, 2, 1, "B", 10, 10),
      edge(2, 1, 1, "A", 80, 80),
      edge(2, 3, 1, "LEAF", 7, 9),
    ];
    const cycled = quoteKit(1, loop);
    assert.equal(cycled.cost, 7);
    assert.equal(cycled.list, 9);
    assert.ok(cycled.cycles.includes("A"));
    assert.match(priceFlag(cycled), /Loop: A/);
  });

  it("names an unpriced sub-part and does not treat it as a priced zero", () => {
    const edges = [edge(1, 2, 1, "PRICED", 10, 12), edge(1, 3, 4, "BARE", 0, 0)];
    const quote = quoteKit(1, edges);
    assert.equal(quote.cost, 10);
    assert.equal(quote.list, 12);
    assert.deepEqual(quote.unpriced, ["BARE"]);
    assert.equal(priceFlag(quote), "Unpriced: BARE");
    const fallback = quoteForEstimate(50, 50, quote);
    assert.equal(fallback.cost, 50);
    assert.equal(fallback.flag, "Using stored price, 1 sub-parts unpriced");
    const bare = quoteForEstimate(0, 0, quote);
    assert.equal(bare.cost, 10);
    assert.equal(bare.flag, "Unpriced: BARE");
  });

  it("leaves a customer-supplied drive out of the price and flags a stored gap", () => {
    const edges = [
      edge(1, 2, 1, "RSM", 36.32, 36.32, false),
      edge(1, 3, 1, "PF755TS", 10723.47, 10723.47, true),
    ];
    const quote = quoteKit(1, edges);
    assert.equal(quote.cost, 36.32);
    assert.deepEqual(quote.unpriced, []);
    const priced = quoteForEstimate(2162.3175, 2162.3175, quote);
    assert.equal(priced.cost, 2162.3175);
    assert.equal(priced.flag, "");
  });

  it("uses the stored price when every member is unpriced", () => {
    const quote = quoteKit(1, [edge(1, 2, 1, "1756-EN2T", 0, 0)]);
    const priced = quoteForEstimate(3631.41, 3631.41, quote);
    assert.equal(priced.cost, 3631.41);
    assert.equal(priced.flag, "Using stored price, 1 sub-parts unpriced");
    assert.equal(quoteForEstimate(0, 0, quote).cost, 0);
    assert.equal(quoteForEstimate(0, 0, quote).flag, "Unpriced: 1756-EN2T");
  });

  it("rolls two levels as qty times the child qty and matches an import material sum", () => {
    const edges = [
      edge(1, 2, 2, "SUB", 999, 999),
      edge(2, 3, 3, "LEAF", 4, 4),
      edge(2, 4, 1, "WIRE", 1.5, 1.5),
    ];
    const quote = quoteKit(1, edges);
    const importMaterial = 2 * (3 * 4 + 1.5);
    assert.equal(quote.cost, importMaterial);
    assert.equal(estimateUnitCost(importMaterial, quote), importMaterial);
    assert.equal(quoteForEstimate(importMaterial, importMaterial, quote).flag, "");
    assert.equal(quoteForEstimate(0, 0, quote).flag, "");
  });
});
