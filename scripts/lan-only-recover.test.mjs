import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lanOnlyRecover } from "./lan-only-recover.mjs";

function fakeDb(enabled) {
  const state = { enabled, writes: 0 };
  /** @type {(text: string) => Promise<Record<string, unknown>[]>} */
  const q = async (text) => {
    if (/^select set_config/.test(text)) return [];
    if (/^select enabled/.test(text)) return state.enabled === null ? [] : [{ enabled: state.enabled, cidrs: ["10.0.0.0/8"] }];
    if (/^update crok_lan_only/.test(text)) {
      state.writes += 1;
      state.enabled = false;
      return [];
    }
    throw new Error("unexpected " + text);
  };
  return { q, state };
}

describe("lan-only console recovery", () => {
  it("is a dry run by default", async () => {
    const { q, state } = fakeDb(true);
    const out = await lanOnlyRecover(q);
    assert.deepEqual(out, { applied: false, enabledBefore: true, enabledAfter: true });
    assert.equal(state.writes, 0);
  });
  it("turns the switch off with apply", async () => {
    const { q, state } = fakeDb(true);
    const out = await lanOnlyRecover(q, { apply: true });
    assert.equal(out.applied, true);
    assert.equal(state.enabled, false);
    assert.equal(state.writes, 1);
  });
  it("does nothing when it is already off or never saved", async () => {
    for (const start of [false, null]) {
      const { q, state } = fakeDb(start);
      const out = await lanOnlyRecover(q, { apply: true });
      assert.equal(out.applied, false);
      assert.equal(state.writes, 0);
    }
  });
});
