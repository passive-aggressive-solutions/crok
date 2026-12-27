import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientLinkOffer, sameShopClient, shownClientName } from "./estimate-client-core.ts";

const acme = { id: "a", name: "Acme Electric" };
const pine = { id: "b", name: "Pine Hall" };

describe("estimate client link offer", () => {
  it("offers one exact CRM name and does not guess", () => {
    assert.deepEqual(clientLinkOffer("  acme   electric ", [acme, pine]), { kind: "one", account: acme });
    assert.deepEqual(clientLinkOffer("Acme", [acme]), { kind: "none" });
    assert.equal(clientLinkOffer("", [acme]).kind, "none");
    assert.equal(clientLinkOffer("Pine Hall", [acme, pine, { id: "c", name: "Pine Hall" }]).kind, "many");
  });

  it("keeps the stored name when nothing is linked", () => {
    assert.equal(shownClientName("Acme (typed)", null), "Acme (typed)");
    assert.equal(shownClientName("Acme (typed)", "Acme Electric"), "Acme Electric");
    assert.equal(shownClientName("Acme (typed)", "  "), "Acme (typed)");
  });

  it("refuses a client from another shop", () => {
    assert.equal(sameShopClient("shop-a", "shop-a"), true);
    assert.equal(sameShopClient("shop-b", "shop-a"), false);
    assert.equal(sameShopClient("shop-a", " "), false);
  });
});
