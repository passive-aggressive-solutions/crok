import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { officeApiSrc } from "../office.ts";
import {
  OFFICE_CALLBACK_PATH,
  classifyApiScript,
  classifyCallback,
  classifyHealthcheck,
  classifySigner,
  officeCheckUrls,
  probeOfficeLines,
} from "./office.ts";

describe("ONLYOFFICE dependency lines", () => {
  it("uses the public api.js path and the callback the document server is given", () => {
    const urls = officeCheckUrls("https://office.example.test");
    assert.equal(urls.healthcheck, "https://office.example.test/healthcheck");
    assert.equal(urls.api, officeApiSrc("https://office.example.test"));
    assert.equal(urls.api, "https://office.example.test/web-apps/apps/api/documents/api.js");
    assert.equal(urls.callback, `https://office.example.test${OFFICE_CALLBACK_PATH}`);
    const signer = readFileSync(join(import.meta.dirname, "../../../scripts/office-session.js"), "utf8");
    assert.match(signer, /\/crok\/callback/);
  });

  it("splits healthcheck, api.js, and callback into their own results", () => {
    assert.equal(classifyHealthcheck(200, 40).state, "up");
    assert.match(classifyHealthcheck(200, 40).detail, /40 ms/);
    assert.equal(classifyHealthcheck(502, 10).state, "down");
    assert.equal(classifyHealthcheck(null, null).state, "down");
    assert.equal(classifyApiScript(200, 30, "application/javascript", "function(){}").state, "up");
    assert.equal(classifyApiScript(200, 30, "text/html", "<html>").state, "down");
    assert.equal(classifyApiScript(null, null, "", "").state, "down");
    assert.match(classifyApiScript(null, null, "", "").detail, /editor script/);
    assert.equal(classifyCallback(401, 15).state, "up");
    assert.match(classifyCallback(401, 15).detail, /answered 401/);
    assert.equal(classifyCallback(503, 15).state, "down");
    assert.equal(classifyCallback(null, null).state, "down");
    assert.equal(classifySigner(405, 8).state, "up");
    assert.equal(classifySigner(502, 8).state, "down");
    const slow = classifyApiScript(200, 2500, "application/javascript", "ok");
    assert.equal(slow.state, "degraded");
  });

  it("probes the four URLs and does not follow the callback redirect", async () => {
    const seen: { url: string; redirect?: RequestRedirect }[] = [];
    const lines = await probeOfficeLines({ VITE_ONLYOFFICE_URL: "https://office.example.test" }, async (url, init) => {
      seen.push({ url, redirect: init?.redirect });
      if (url.endsWith("/healthcheck")) return { status: 200, headers: { get: () => "" }, body: { cancel: async () => {} } };
      if (url.endsWith("/api.js")) {
        const bytes = new TextEncoder().encode("function DocsAPI(){}");
        return {
          status: 200,
          headers: { get: (name: string) => (name === "content-type" ? "application/javascript" : "") },
          body: {
            getReader: () => ({
              read: async () => ({ value: bytes }),
              cancel: async () => {},
            }),
          },
        };
      }
      if (url.endsWith("/crok/callback")) return { status: 401, headers: { get: () => "" }, body: { cancel: async () => {} } };
      return { status: 405, headers: { get: () => "" }, body: { cancel: async () => {} } };
    });
    assert.deepEqual(
      lines.map((line) => [line.id, line.state]),
      [
        ["office_healthcheck", "up"],
        ["office_api", "up"],
        ["office_callback", "up"],
        ["office_signer", "up"],
      ],
    );
    assert.ok(lines.every((line) => line.latencyMs != null));
    assert.equal(seen.find((call) => call.url.endsWith("/api.js"))?.redirect, "manual");
    assert.equal(classifyApiScript(302, 20, "", "").state, "degraded");
    assert.equal(seen.find((call) => call.url.endsWith("/crok/callback"))?.redirect, "manual");
    assert.equal(seen.find((call) => call.url.endsWith("/healthcheck"))?.redirect, "manual");
    for (const line of lines) assert.doesNotMatch(line.detail, /example\.test/);
  });
});
