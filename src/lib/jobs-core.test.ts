import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMailJob, parseOllamaJob, shopQueue } from "./jobs-core.ts";

describe("job payloads", () => {
  it("names a per-shop queue and keeps install mail on one queue", () => {
    assert.equal(shopQueue("shop-a"), "shop:shop-a");
    assert.equal(shopQueue("  "), "shop:install");
  });
  it("accepts a mail job and refuses a secret field", () => {
    const job = parseMailJob({ shopId: "s1", channel: "system", to: "a@b.co", subject: "Hi", text: "Body" });
    assert.equal(job.shopId, "s1");
    assert.throws(() => parseMailJob({ shopId: "s1", channel: "system", to: "a@b.co", subject: "Hi", text: "Body", password: "x" }), /secret/);
    assert.throws(() => parseMailJob({ shopId: "s1", channel: "system", to: "not-an-email", subject: "Hi", text: "Body" }), /email/);
  });
  it("requires a shop and a user on a deferred AI job", () => {
    const job = parseOllamaJob({ shopId: "s1", userId: "u1", path: "/api/chat", body: { model: "m" } });
    assert.equal(job.path, "/api/chat");
    assert.throws(() => parseOllamaJob({ shopId: "", userId: "u1", path: "/api/chat", body: {} }), /shop/);
    assert.throws(() => parseOllamaJob({ shopId: "s1", userId: "", path: "/api/chat", body: {} }), /user/);
    assert.throws(() => parseOllamaJob({ shopId: "s1", userId: "u1", path: "/api/pull", body: {} }), /path/);
  });
});
