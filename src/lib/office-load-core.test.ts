import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OFFICE_APP_READY_MS,
  OFFICE_DOCUMENT_READY_MS,
  officeEmbedFindings,
  officeFrameAllow,
  officeFrameDropsSandbox,
  officeBrowserIsFirefox,
  officeStallCopy,
  officeStallView,
  officeStallReport,
  officeWaitExpired,
  officeWaitLimit,
} from "./office-load-core.ts";

const src = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8");

describe("office editor load", () => {
  it("waits 25s for the editor and 60s for the file", () => {
    assert.equal(OFFICE_APP_READY_MS, 25_000);
    assert.equal(OFFICE_DOCUMENT_READY_MS, 60_000);
    assert.equal(officeWaitLimit("editor"), 25_000);
    assert.equal(officeWaitLimit("app-ready"), 60_000);
    assert.equal(officeWaitExpired("editor", 24_999), false);
    assert.equal(officeWaitExpired("editor", 25_000), true);
    assert.equal(officeWaitExpired("app-ready", 59_999), false);
    assert.equal(officeWaitExpired("app-ready", 60_000), true);
  });

  it("the stall copy names Reload and another browser, and says which stage stopped", () => {
    const early = officeStallCopy("editor", "Spreadsheet");
    const late = officeStallCopy("app-ready", "Document");
    assert.match(early.title, /Spreadsheet/);
    assert.match(early.detail, /before the editor was ready/);
    assert.equal(early.reload, "Reload");
    assert.equal(early.otherBrowser, "Open in another browser");
    assert.match(late.detail, /before the file was ready/);
    assert.doesNotMatch(early.detail, /sdk-all|wasm|cookie/i);
  });

  it("a Firefox-based browser that never reaches onAppReady gets the privacy note", () => {
    const firefox = "Mozilla/5.0 (X11; Linux x86_64; rv:158.0) Gecko/20100101 Firefox/158.0";
    const librewolf = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:158.0) Gecko/20100101 Firefox/158.0 LibreWolf/158.0";
    const chrome =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36";
    assert.equal(officeBrowserIsFirefox(firefox), true);
    assert.equal(officeBrowserIsFirefox(librewolf), true);
    assert.equal(officeBrowserIsFirefox(chrome), false);
    assert.equal(officeBrowserIsFirefox(""), false);
    const blocked = officeStallView("editor", "Spreadsheet", librewolf);
    assert.equal(blocked.title, "Spreadsheet did not open.");
    assert.equal(blocked.detail, "This browser's privacy settings may be blocking the editor.");
    assert.equal(blocked.reload, "Reload");
    assert.deepEqual(blocked.hints, [
      "Open in Chrome or Edge.",
      "Or add office.crok.us.com and crok.us.com to privacy.resistFingerprinting.exemptedDomains in about:config.",
    ]);
    const chromeStall = officeStallView("editor", "Spreadsheet", chrome);
    assert.match(chromeStall.detail, /before the editor was ready/);
    assert.equal(chromeStall.hints.some((hint) => hint.includes("exemptedDomains")), false);
    const late = officeStallView("app-ready", "Document", firefox);
    assert.match(late.detail, /before the file was ready/);
    assert.equal(late.reload, "Reload");
    assert.equal(late.hints.some((hint) => hint.includes("exemptedDomains")), false);
  });

  it("the server report is stage, kind, wait, and an optional code", () => {
    assert.deepEqual(officeStallReport({ stage: "editor", kind: "cell", waitedMs: 25000.4 }), {
      stage: "editor",
      kind: "cell",
      waitedMs: 25000,
    });
    assert.deepEqual(
      officeStallReport({ stage: "error", kind: "word", waitedMs: -5, errorCode: 6 }),
      { stage: "error", kind: "word", waitedMs: 0, errorCode: 6 },
    );
    const report = officeStallReport({ stage: "app-ready", kind: "slide", waitedMs: 9_999_999, errorCode: 1.5 });
    assert.equal(report.waitedMs, 600_000);
    assert.equal(report.errorCode, undefined);
    assert.equal(Object.keys(report).join(","), "stage,kind,waitedMs");
  });

  it("the iframe allow list adds Firefox tokens and does not sandbox", () => {
    const allow = officeFrameAllow("autoplay; clipboard-write");
    for (const token of ["autoplay", "clipboard-write", "clipboard-read", "storage-access", "cross-origin-isolated"]) {
      assert.match(allow, new RegExp(`(?:^|; )${token}(?:;|$)`));
    }
    assert.doesNotMatch(allow, /sandbox/);
    assert.equal(officeFrameDropsSandbox(null), false);
    assert.equal(officeFrameDropsSandbox(""), false);
    assert.equal(officeFrameDropsSandbox("allow-scripts"), true);
    const findings = officeEmbedFindings();
    assert.equal(findings.parentCoop, "omit");
    assert.equal(findings.parentCoep, "omit");
    assert.equal(findings.iframeSandbox, "omit");
    assert.equal(findings.wasmMime, "application/wasm");
    assert.ok(findings.iframeAllow.includes("cross-origin-isolated"));
    assert.ok(findings.iframeAllow.includes("storage-access"));
  });

  it("the host wires the three Docs events, the two deadlines, and a content-free log", () => {
    const host = src("../components/office-host.tsx");
    assert.match(host, /onAppReady/);
    assert.match(host, /onDocumentReady/);
    assert.match(host, /onError/);
    assert.match(host, /officeFrameAllow/);
    assert.match(host, /installOfficeFrameGuard/);
    assert.match(host, /removeAttribute\("sandbox"\)/);
    assert.doesNotMatch(host, /instanceof HTMLIFrameElement/);
    assert.match(host, /reportOfficeStall/);
    assert.match(host, /officeStallView\(stage, label,/);
    assert.doesNotMatch(
      host.slice(host.indexOf("reportOfficeStall"), host.lastIndexOf("reportOfficeStall") + 80),
      /userAgent|exemptedDomains/,
    );
    const log = src("office-stall.ts");
    const schema = log.slice(log.indexOf("z.object({"), log.indexOf("});") + 3);
    assert.match(schema, /stage: z\.enum\(\["editor", "app-ready", "error"\]\)/);
    assert.match(schema, /kind: z\.enum\(\["cell", "word", "slide", "pdf"\]\)/);
    assert.match(schema, /waitedMs: z\.number\(\)/);
    assert.match(schema, /errorCode: z\.number\(\)/);
    assert.doesNotMatch(schema, /url|filename|base64|key:/);
    const headers = readFileSync(join(import.meta.dirname, "../../server/middleware/crok-security-headers.ts"), "utf8");
    assert.doesNotMatch(headers, /cross-origin-opener-policy/i);
    assert.doesNotMatch(headers, /cross-origin-embedder-policy/i);
  });
});
