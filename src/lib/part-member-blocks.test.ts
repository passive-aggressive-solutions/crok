import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { priceAssemblyBlocks } from "./assembly-block-core.ts";
import {
  defaultMemberBlockId,
  lockedBlockTouched,
  orderMemberBlocks,
  planMemberWrites,
  type MemberBlockChoice,
} from "./part-member-blocks.ts";

const blocks: MemberBlockChoice[] = [
  { id: 2, name: "Field Material", mode: "zero" },
  { id: 1, name: "Control Panel", mode: "shop" },
];

describe("block membership for a new sub-part", () => {
  it("defaults a new sub-part to the first shop block and marks it manual", () => {
    assert.equal(defaultMemberBlockId(blocks), 1);
    assert.deepEqual(orderMemberBlocks(blocks).map((block) => block.name), ["Control Panel", "Field Material"]);
    const added = planMemberWrites({
      blocks,
      prior: [],
      editor: true,
      rows: [{ componentId: 9, qty: 2 }],
    });
    assert.equal(added[0]?.blockId, 1);
    assert.equal(added[0]?.manual, true);
    assert.equal(added[0]?.qty, 2);
    const chosen = planMemberWrites({
      blocks,
      prior: [],
      editor: true,
      rows: [{ componentId: 9, qty: 1, blockId: 2 }],
    });
    assert.equal(chosen[0]?.blockId, 2);
    assert.equal(chosen[0]?.manual, true);
  });

  it("keeps a locked block's members and will not move a row onto it", () => {
    const prior = [
      { componentId: 4, blockId: 1, qty: 1, supplied: false, manual: false, sortOrder: 0, locked: true },
      { componentId: 5, blockId: 2, qty: 3, supplied: false, manual: true, sortOrder: 1, locked: false },
    ];
    const same = planMemberWrites({
      blocks: blocks.map((block) => ({ ...block, locked: block.id === 1 })),
      prior,
      editor: true,
      rows: [
        { componentId: 4, qty: 1, blockId: 1, sortOrder: 0 },
        { componentId: 5, qty: 4, blockId: 2, sortOrder: 1 },
      ],
    });
    assert.equal(lockedBlockTouched(prior, same, [1]), false);
    const removed = same.filter((row) => row.componentId !== 4);
    assert.equal(lockedBlockTouched(prior, removed, [1]), true);
    const moved = same.map((row) => (row.componentId === 5 ? { ...row, blockId: 1 } : row));
    assert.equal(lockedBlockTouched(prior, moved, [1]), true);
  });

  it("counts a shop block in the MISC base and leaves a zero block out", () => {
    const priced = priceAssemblyBlocks({
      unitCost: 1000,
      qty: 1,
      shopPct: 0.045,
      blocks: [
        { key: "panel", mode: "shop", pct: null },
        { key: "field", mode: "zero", pct: null },
      ],
      children: [
        { qty: 1, unitCost: 200, miscApplies: true, blockKey: "panel" },
        { qty: 1, unitCost: 70, miscApplies: true, blockKey: "field" },
        { qty: 1, unitCost: 80, miscApplies: true, supplied: true, blockKey: "panel" },
      ],
    });
    assert.equal(priced.resolved, true);
    assert.equal(priced.perUnit, 200);
    assert.equal(priced.misc, 200 * 0.045);
    const zeroOnly = priceAssemblyBlocks({
      unitCost: 1000,
      qty: 1,
      shopPct: 0.045,
      blocks: [{ key: "field", mode: "zero", pct: null }],
      children: [{ qty: 2, unitCost: 70, miscApplies: true, blockKey: "field" }],
    });
    assert.equal(zeroOnly.perUnit, 0);
    assert.equal(zeroOnly.misc, 0);
  });
});
