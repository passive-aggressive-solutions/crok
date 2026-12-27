import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claimBidSql, claimReceiptSql } from "./document-shop.ts";

const root = join(import.meta.dirname, "..", "..");

function source(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

describe("receipt and bid workers can reach a second desk", () => {
  it("does not pin the systemd unit to the production desk", () => {
    for (const file of ["scripts/crok-gpu-receipt.service", "scripts/crok-gpu-bid.service", "scripts/crok-gpu.service"]) {
      const text = source(file);
      assert.match(text, /EnvironmentFile=-\/etc\/crok-ingest.env/);
      assert.equal(text.includes("Environment=CROK_DESK_URL="), false, file);
    }
  });

  it("keeps the production default and polls an optional second desk", () => {
    for (const file of ["scripts/crok-gpu-receipt.py", "scripts/crok-gpu-bid.py"]) {
      const text = source(file);
      assert.match(text, /CROK_DESK_URL"\) or "https:\/\/crok\.us\.com"/);
      assert.match(text, /CROK_EXTRA_DESK_URL/);
      assert.match(text, /CROK_EXTRA_INGEST_TOKEN/);
      assert.match(text, /\/run\/lock\/crok-gpu\.lock/);
    }
    const push = source("scripts/crok-gpu-push.sh");
    assert.match(push, /CROK_DESK_URL:-https:\/\/crok\.us\.com/);
    for (const file of ["scripts/crok-gpu-receipt.service", "scripts/crok-gpu-bid.service", "scripts/crok_http.py"]) {
      const text = source(file);
      assert.match(text, /CF_ACCESS_CLIENT_ID/);
      assert.match(text, /CF_ACCESS_CLIENT_SECRET/);
    }
  });

  it("claims the oldest queued row in that database, not one hardcoded shop", () => {
    const bid = claimBidSql();
    const receipt = claimReceiptSql(false);
    assert.match(bid, /kind = 'bid'/);
    assert.match(bid, /status = 'queued'/);
    assert.match(receipt, /status = 'queued'/);
    assert.match(bid, /demo_company/);
    assert.match(receipt, /demo_company/);
    assert.equal(bid.includes("crok.us.com"), false);
    assert.equal(receipt.includes("crok.us.com"), false);
    assert.equal(/shop_id = '/.test(bid), false);
    assert.equal(/shop_id = '/.test(receipt), false);
  });
});
