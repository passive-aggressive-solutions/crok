import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { saveStatusText } from "./save-standard.ts";
import {
  draftReady,
  estimateDetailTarget,
  estimatePrintTarget,
  estimateSaveStatusText,
  openNewEstimate,
  rememberSavedEstimate,
  settleFailedEstimate,
  takeSavedEstimateNotice,
  type NoticeStore,
} from "./new-estimate-flow.ts";

function memoryStore(): NoticeStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("new estimate save", () => {
  it("creates an estimate, keeps the number, and replaces onto its page with print", async () => {
    let calls = 0;
    const settled = await openNewEstimate(
      { name: "  Main St panel ", client: "Acme", description: "", bidDue: "2026-12-01" },
      async (draft) => {
        calls += 1;
        assert.equal(draft.name, "Main St panel");
        assert.equal(draft.client, "Acme");
        assert.equal(draft.bidDue, "2026-12-01");
        return { number: "000042-2026" };
      },
    );
    assert.equal(calls, 1);
    assert.equal(settled.ok, true);
    if (!settled.ok) return;
    assert.equal(settled.number, "000042-2026");
    assert.equal(settled.confirmation, "Saved, estimate #000042-2026");
    assert.equal(settled.statusText, "Saved");
    assert.equal(settled.showPrint, true);
    assert.deepEqual(settled.redirect, {
      to: "/jobs/$ref",
      params: { ref: "000042-2026" },
      replace: true,
    });
    assert.equal(settled.redirect.replace, true);
    assert.deepEqual(settled.print, estimatePrintTarget("000042-2026"));
    assert.deepEqual(estimateDetailTarget("000042-2026").to, "/jobs/$ref");
  });

  it("stays on the draft and shows an error when the save fails", async () => {
    const settled = await openNewEstimate(
      { name: "Main St panel", client: "Acme", description: "", bidDue: "2026-12-01" },
      async () => {
        throw new Error("database unavailable");
      },
    );
    assert.equal(settled.ok, false);
    if (settled.ok) return;
    assert.equal(settled.number, null);
    assert.equal(settled.confirmation, null);
    assert.equal(settled.redirect, null);
    assert.equal(settled.showPrint, false);
    assert.equal(settled.phase, "error");
    assert.equal(settled.statusText, "Save failed — retry");
    assert.equal(settled.error, "database unavailable");
  });

  it("uses a visible retry line when the failure has no message", () => {
    const settled = settleFailedEstimate("nope");
    assert.equal(settled.statusText, "Save failed — retry");
    assert.equal(settled.error, "Save failed — retry");
    assert.equal(settled.redirect, null);
    assert.equal(settled.showPrint, false);
  });

  it("does not create an estimate from an empty draft", async () => {
    let calls = 0;
    assert.equal(draftReady({ name: " ", client: "", description: "\n", bidDue: "" }), false);
    assert.equal(draftReady({ name: "Panel", client: "Acme", description: "", bidDue: "" }), false);
    assert.equal(draftReady({ name: "Panel", client: "", description: "Scope", bidDue: "2026-12-01" }), false);
    assert.equal(draftReady({ name: "Panel", client: "Acme", description: "", bidDue: "2026-12-01" }), true);
    await assert.rejects(
      () =>
        openNewEstimate({ name: " ", client: "Acme", description: "", bidDue: "2026-12-01" }, async () => {
          calls += 1;
          return { number: "000001-2026" };
        }),
      /name, a customer, and this estimate due date/,
    );
    assert.equal(calls, 0);
  });

  it("shows Saving… and Saved from the save standard, and names a failure", () => {
    assert.equal(estimateSaveStatusText("saving"), "Saving…");
    assert.equal(estimateSaveStatusText("saving"), saveStatusText("saving"));
    assert.equal(estimateSaveStatusText("saved"), "Saved");
    assert.equal(estimateSaveStatusText("saved"), saveStatusText("saved"));
    assert.equal(estimateSaveStatusText("error"), "Save failed — retry");
    assert.equal(estimateSaveStatusText("idle"), null);
  });

  it("hands Saved, estimate #N to that estimate once", () => {
    const store = memoryStore();
    rememberSavedEstimate("000042-2026", store);
    assert.equal(takeSavedEstimateNotice("000099-2026", store), null);
    assert.equal(store.map.size, 1);
    assert.equal(takeSavedEstimateNotice("000042-2026", store), "Saved, estimate #000042-2026");
    assert.equal(takeSavedEstimateNotice("000042-2026", store), null);
  });

  it("still confirms when the browser refuses to store the notice", () => {
    const store: NoticeStore = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("denied");
      },
      removeItem() {
        throw new Error("denied");
      },
    };
    rememberSavedEstimate("000007-2026", store);
    assert.equal(takeSavedEstimateNotice("000007-2026", store), "Saved, estimate #000007-2026");
    assert.equal(takeSavedEstimateNotice("000007-2026", store), null);
  });

  it("the draft shows print, and the estimate page shows the confirmation without a header Print button", () => {
    const screen = readFileSync(new URL("../components/new-estimate.tsx", import.meta.url), "utf8");
    const page = readFileSync(new URL("../routes/jobs.$ref.tsx", import.meta.url), "utf8");
    assert.match(screen, /openNewEstimate|settleCreatedEstimate/);
    assert.match(screen, /replace:\s*true/);
    assert.match(screen, /PrintButton/);
    assert.match(screen, /estimate-print/);
    assert.match(screen, /estimate-save-status/);
    assert.match(screen, /estimateSaveStatusText/);
    assert.match(screen, /estimate-saved/);
    const flow = readFileSync(new URL("./new-estimate-flow.ts", import.meta.url), "utf8");
    assert.match(flow, /Save failed — retry/);
    assert.doesNotMatch(page, /PrintButton/);
    assert.doesNotMatch(page, /estimate-print/);
    assert.doesNotMatch(page, /estimatePrintTarget/);
    assert.match(page, /takeSavedEstimateNotice/);
    assert.match(page, /estimate-saved/);
    assert.match(page, /data-help="est-line-tabs"|LineItems/);
  });
});
