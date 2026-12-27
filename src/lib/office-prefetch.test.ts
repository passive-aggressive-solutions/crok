import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OFFICE_BUNDLE_WARM_KEY,
  OFFICE_TICKET_LEAD_SEC,
  OFFICE_TICKET_TTL_SEC,
  OFFICE_WARM_KINDS,
  bundleWarmAllowed,
  createSessionPrefetch,
  officeEditorIndexUrl,
  officeWarmFrame,
  sessionPrefetchTarget,
  ticketWarmPlan,
} from "./office-prefetch.ts";
import {
  clearOfficeOpens,
  markOfficeOpenClick,
  officeOpenEvent,
  officeOpenMarks,
  officeOpenTiming,
  officeOpensForSeat,
  recentOfficeOpens,
  rememberOfficeOpen,
  takeOfficeOpenClick,
} from "./office-open-timing.ts";

const src = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8");

describe("office session prefetch guards", () => {
  it("refuses a new document, a slot, and any id that is not a saved file", () => {
    assert.equal(sessionPrefetchTarget("new"), null);
    assert.equal(sessionPrefetchTarget("slot"), null);
    assert.equal(sessionPrefetchTarget(""), null);
    assert.equal(sessionPrefetchTarget("NEW"), null);
    assert.equal(sessionPrefetchTarget("abcd"), null);
    assert.equal(sessionPrefetchTarget("../etc"), null);
    assert.equal(sessionPrefetchTarget("g".repeat(16)), null);
    assert.equal(sessionPrefetchTarget("ab".repeat(8)), "ab".repeat(8));
  });

  it("debounces and keeps a single request in flight", async () => {
    const calls: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const timers: { fn: () => void; ms: number }[] = [];
    const prefetch = createSessionPrefetch({
      debounceMs: 200,
      schedule: (fn, ms) => {
        const id = timers.length;
        timers.push({ fn, ms });
        return id;
      },
      cancel: (id) => {
        delete timers[id as number];
      },
      open: (kind, docId) => {
        calls.push(`${kind}:${docId}`);
        return gate;
      },
    });
    const first = "ab".repeat(8);
    const second = "cd".repeat(8);
    prefetch.intent("cell", "new");
    prefetch.intent("word", "slot");
    prefetch.intent("cell", first);
    prefetch.intent("word", second);
    assert.equal(calls.length, 0);
    assert.equal(timers.filter(Boolean).length, 1);
    timers.filter(Boolean).at(-1)?.fn();
    await Promise.resolve();
    assert.deepEqual(calls, [`word:${second}`]);
    assert.equal(prefetch.inflight(), 1);
    prefetch.intent("cell", first);
    timers.filter(Boolean).at(-1)?.fn();
    await Promise.resolve();
    assert.deepEqual(calls, [`word:${second}`]);
    assert.equal(prefetch.inflight(), 1);
    release();
    await gate;
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.deepEqual(calls, [`word:${second}`, `cell:${first}`]);
    assert.equal(prefetch.inflight(), 0);
  });

  it("does not refresh a ticket that still has more than a minute, and never while hidden", () => {
    assert.equal(OFFICE_TICKET_TTL_SEC, 300);
    assert.equal(OFFICE_TICKET_LEAD_SEC, 60);
    const now = 1_000_000;
    const fresh = ticketWarmPlan({ visible: true, exp: now + OFFICE_TICKET_TTL_SEC, nowSec: now });
    assert.equal(fresh.action, "wait");
    assert.equal(fresh.waitMs, (OFFICE_TICKET_TTL_SEC - OFFICE_TICKET_LEAD_SEC) * 1000);
    const due = ticketWarmPlan({ visible: true, exp: now + 30, nowSec: now });
    assert.equal(due.action, "fetch");
    const cold = ticketWarmPlan({ visible: true, exp: null, nowSec: now });
    assert.equal(cold.action, "fetch");
    const hidden = ticketWarmPlan({ visible: false, exp: now + 10, nowSec: now });
    assert.equal(hidden.action, "hold");
  });

  it("skips the editor bundle when Save-Data or a slow connection is reported", () => {
    assert.equal(bundleWarmAllowed(null), true);
    assert.equal(bundleWarmAllowed(undefined), true);
    assert.equal(bundleWarmAllowed({}), true);
    assert.equal(bundleWarmAllowed({ effectiveType: "4g" }), true);
    assert.equal(bundleWarmAllowed({ effectiveType: "3g" }), true);
    assert.equal(bundleWarmAllowed({ saveData: false, effectiveType: "4g" }), true);
    assert.equal(bundleWarmAllowed({ saveData: true, effectiveType: "4g" }), false);
    assert.equal(bundleWarmAllowed({ effectiveType: "2g" }), false);
    assert.equal(bundleWarmAllowed({ effectiveType: "slow-2g" }), false);
  });

  it("the warm frame is the bare editor index, inert, and without autoplay or a document socket", () => {
    assert.deepEqual([...OFFICE_WARM_KINDS], ["cell", "word"]);
    const cell = officeEditorIndexUrl("https://office.crok.us.com", "cell");
    const word = officeEditorIndexUrl("https://office.crok.us.com/", "word");
    assert.equal(cell, "https://office.crok.us.com/web-apps/apps/spreadsheeteditor/main/index.html");
    assert.equal(word, "https://office.crok.us.com/web-apps/apps/documenteditor/main/index.html");
    assert.equal(
      officeEditorIndexUrl("https://office.crok.us.com", "slide"),
      "https://office.crok.us.com/web-apps/apps/presentationeditor/main/index.html",
    );
    for (const url of [cell, word]) {
      assert.doesNotMatch(url, /\/crok\/session|\/doc\/|api\.js/);
      const frame = officeWarmFrame(url);
      assert.equal(frame.inert, true);
      assert.equal(frame.tabIndex, -1);
      assert.equal(frame.referrerPolicy, "no-referrer");
      assert.equal(frame.allow, "cross-origin-isolated");
      assert.doesNotMatch(frame.allow, /autoplay|camera|microphone|display-capture/);
      assert.equal("sandbox" in frame, false);
    }
    assert.equal(OFFICE_BUNDLE_WARM_KEY, "crok-office-bundle-warm");
  });
});

describe("office open timing", () => {
  it("records click through document ready and drops anything that is not a mark", () => {
    clearOfficeOpens();
    const marks = officeOpenMarks({
      clickAt: 1_000,
      ticketAt: 1_120,
      sessionAt: 1_400,
      editorAt: 1_450,
      appReadyAt: 2_600,
      documentReadyAt: 3_200,
    });
    assert.deepEqual(marks, { click: 0, ticket: 120, session: 400, editor: 450, appReady: 1600, documentReady: 2200 });
    const timing = officeOpenTiming({
      kind: "cell",
      clickAt: 1_000,
      ticketAt: 1_120,
      sessionAt: 1_400,
      editorAt: 1_450,
      appReadyAt: 2_600,
      documentReadyAt: 3_200,
      at: "2026-12-09T18:00:00.000Z",
    });
    assert.equal(timing.waitedMs, 2200);
    const event = officeOpenEvent(timing);
    assert.equal(event.event, "open");
    assert.equal("name" in event, false);
    assert.equal("url" in event, false);
    assert.equal("key" in event, false);
    const stored = rememberOfficeOpen({
      at: timing.at,
      kind: "cell",
      marks: timing.marks,
    });
    assert.deepEqual(Object.keys(stored).sort(), ["at", "kind", "marks", "waitedMs"]);
    assert.deepEqual(Object.keys(stored.marks).sort(), ["appReady", "click", "documentReady", "editor", "session", "ticket"]);
    assert.equal(recentOfficeOpens()[0]?.kind, "cell");
    assert.equal(officeOpensForSeat(false, recentOfficeOpens()), undefined);
    assert.equal(officeOpensForSeat(true, recentOfficeOpens())?.[0]?.waitedMs, 2200);
    clearOfficeOpens();
  });

  it("uses the click for that document and ignores a new-document stamp on a saved file", () => {
    markOfficeOpenClick("new", 5_000);
    assert.equal(takeOfficeOpenClick("ab".repeat(8), 5_100), 5_100);
    markOfficeOpenClick("ab".repeat(8), 8_000);
    assert.equal(takeOfficeOpenClick("ab".repeat(8), 8_040), 8_000);
    assert.equal(takeOfficeOpenClick("ab".repeat(8), 8_050), 8_050);
  });

  it("the host, the warm hook, and Diagnostics send timing without a file name", () => {
    const host = src("../components/office-host.tsx");
    const stall = src("office-stall.ts");
    const warm = src("../components/office-warm.tsx");
    const apps = src("../routes/apps.tsx");
    const files = src("../components/my-files.tsx");
    const picker = src("../components/crok-file-picker.tsx");
    const desk = src("../components/office-desk.tsx");
    const diag = src("diagnostics.ts");
    const view = src("../components/diagnostics-core.tsx");
    assert.match(host, /officeOpenEvent/);
    assert.match(host, /takeOfficeOpenClick/);
    assert.match(host, /onTicket/);
    assert.match(host, /onSession/);
    assert.match(stall, /event: z\.literal\("open"\)/);
    assert.match(stall, /\[office\] open timing/);
    assert.doesNotMatch(stall, /filename|docName|title/);
    assert.match(warm, /bundleWarmAllowed/);
    assert.match(warm, /ticketWarmPlan/);
    assert.match(warm, /pagehide/);
    assert.match(warm, /visibilityState/);
    assert.match(warm, /requestIdleCallback/);
    assert.match(warm, /OFFICE_BUNDLE_WARM_KEY/);
    assert.match(warm, /officeWarmFrame/);
    assert.doesNotMatch(warm, /sandbox=/);
    assert.doesNotMatch(warm, /autoplay/);
    assert.match(apps, /useOfficeWarm/);
    assert.match(files, /useOfficeWarm/);
    assert.match(files, /prefetchOfficeSession/);
    assert.match(picker, /prefetchOfficeSession/);
    assert.match(desk, /markOfficeOpenClick/);
    const openBlank = desk.slice(desk.indexOf("function openBlank"), desk.indexOf("function openBlank") + 900);
    assert.match(openBlank, /markOfficeOpenClick\("new"\)/);
    assert.doesNotMatch(openBlank, /prefetchOfficeSession/);
    assert.match(diag, /officeOpensForSeat/);
    assert.match(diag, /softwareOwner/);
    assert.match(view, /office-open-timings/);
  });
});
