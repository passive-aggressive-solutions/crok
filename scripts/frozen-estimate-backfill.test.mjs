import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertAcceptedEstimateBackfill } from "./frozen-estimate-backfill.mjs";

describe("0265 frozen backfill", () => {
  it("fills shop_id on an accepted estimate and still refuses every other change", async () => {
    await assertAcceptedEstimateBackfill(assert);
  });
});
