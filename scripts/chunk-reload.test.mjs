import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHUNK_RELOAD_KEY,
  CHUNK_STALE_MESSAGE,
  LAZY_LOAD_TIMEOUT_MS,
  clearChunkReload,
  handleChunkPreloadError,
  isChunkLoadError,
  loadWithTimeout,
  needsManualReload,
  readChunkReload,
  rememberChunkReload,
  resolveBuildId,
  shouldReloadForChunk,
} from "../src/lib/chunk-reload.ts";
import { OFFICE_API_TIMEOUT_MS, waitForOfficeApi } from "../src/lib/office.ts";

test("stale chunk reload only matches real module-load failures", () => {
  assert.equal(CHUNK_RELOAD_KEY, "crok-chunk-reload");
  assert.equal(isChunkLoadError(new Error("Failed to fetch dynamically imported module: http://crok/assets/x.js")), true);
  assert.equal(isChunkLoadError(new Error("error loading dynamically imported module")), true);
  assert.equal(isChunkLoadError(new Error("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new Error("Unable to preload CSS for /assets/app.css")), true);
  assert.equal(isChunkLoadError(new Error('Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".')), true);
  assert.equal(isChunkLoadError(Object.assign(new Error("Loading chunk 12 failed."), { name: "ChunkLoadError" })), true);
  assert.equal(isChunkLoadError(new Error("sign-in ticket unavailable")), false);
  assert.equal(isChunkLoadError(new Error("Office autosave is not configured.")), false);
  assert.equal(isChunkLoadError(new Error("column \"print_logo_id\" does not exist")), false);
  assert.equal(isChunkLoadError("sign-in ticket unavailable"), false);
  assert.equal(isChunkLoadError(null), false);
});

test("the router reloads once per build, and only for a chunk error", () => {
  const src = readFileSync(new URL("../src/router.tsx", import.meta.url), "utf8");
  assert.match(src, /handleChunkPreloadError/);
  assert.match(src, /currentBuildId/);
  assert.match(src, /sessionStorage/);
  assert.match(src, /location\.reload/);
  assert.match(src, /clearChunkReload/);
  assert.match(src, /onResolved/);
  const handler = src.slice(src.indexOf("vite:preloadError"), src.indexOf("export function getRouter"));
  const decideAt = handler.indexOf("handleChunkPreloadError");
  const preventAt = handler.indexOf("preventDefault");
  const reloadAt = handler.indexOf("location.reload");
  assert.ok(decideAt >= 0 && preventAt > decideAt && reloadAt > preventAt);
  assert.doesNotMatch(handler.slice(0, decideAt), /preventDefault/);
  const office = readFileSync(new URL("../src/lib/office-docs.ts", import.meta.url), "utf8");
  assert.match(office, /OfficeTicketError/);
  assert.doesNotMatch(office, /location\.reload/);
  const shell = readFileSync(new URL("../src/components/app-shell.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(shell, /location\.reload/);
  assert.match(shell, /loadWithTimeout/);
});

test("each build gets one reload, and a later build is not blocked by the old flag", () => {
  const shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const chunk = new Error("Failed to fetch dynamically imported module: /assets/apps.document-old.js");
  assert.equal(resolveBuildId({ sha: shaA, dev: false }), shaA);
  assert.equal(resolveBuildId({ sha: "ABCDE12345", dev: true }), "abcde12345");
  assert.equal(resolveBuildId({ sha: "", dev: true, moduleUrl: "http://localhost/src/router.tsx" }), "dev");
  assert.equal(resolveBuildId({ sha: "", dev: false, moduleUrl: "https://crok/assets/chunk-abc.js" }), "https://crok/assets/chunk-abc.js");
  assert.equal(shouldReloadForChunk(null, shaA), true);
  assert.equal(shouldReloadForChunk("1", shaA), true);
  assert.equal(shouldReloadForChunk(shaA, shaA), false);
  assert.equal(shouldReloadForChunk(shaA, shaB), true);

  const first = handleChunkPreloadError({ payload: chunk, stored: null, buildId: shaA });
  assert.deepEqual(first, { preventDefault: true, reload: true, remember: shaA });
  const again = handleChunkPreloadError({ payload: chunk, stored: shaA, buildId: shaA });
  assert.deepEqual(again, { preventDefault: false, reload: false, remember: null });
  const nextDeploy = handleChunkPreloadError({ payload: chunk, stored: "1", buildId: shaB });
  assert.equal(nextDeploy.reload, true);
  assert.equal(nextDeploy.preventDefault, true);
  const ticket = handleChunkPreloadError({
    payload: new Error("sign-in ticket unavailable"),
    stored: null,
    buildId: shaA,
  });
  assert.deepEqual(ticket, { preventDefault: false, reload: false, remember: null });
  const locked = handleChunkPreloadError({ payload: chunk, stored: null, buildId: shaA, storageFailed: true });
  assert.equal(locked.preventDefault, false);
  assert.equal(locked.reload, false);

  const storage = new Map();
  const bag = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  assert.equal(readChunkReload(bag), null);
  rememberChunkReload(bag, shaA);
  assert.equal(readChunkReload(bag), shaA);
  assert.equal(bag.getItem(CHUNK_RELOAD_KEY), shaA);
  clearChunkReload(bag);
  assert.equal(readChunkReload(bag), null);
});

test("a second failure for this build asks for a reload instead of hanging", () => {
  assert.match(CHUNK_STALE_MESSAGE, /Reload/);
  const errorUi = readFileSync(new URL("../src/lib/error-component.tsx", import.meta.url), "utf8");
  assert.match(errorUi, /CHUNK_STALE_MESSAGE/);
  assert.match(errorUi, /needsManualReload/);
  assert.match(errorUi, />\s*Reload\s*</);
  assert.match(errorUi, /location\.reload/);
  assert.equal(needsManualReload(new Error("Failed to fetch dynamically imported module: /assets/apps.document-x.js")), true);
  assert.equal(needsManualReload(new Error("Infrastructure diagnostics timed out")), true);
  assert.equal(needsManualReload(new Error("column missing")), false);
});

test("a hung import or office api.js rejects instead of waiting forever", async () => {
  assert.equal(LAZY_LOAD_TIMEOUT_MS >= 1000, true);
  assert.equal(OFFICE_API_TIMEOUT_MS >= 1000, true);
  await assert.rejects(loadWithTimeout(new Promise(() => {}), 20, "The meeting room"), /The meeting room timed out/);
  assert.equal(await loadWithTimeout(Promise.resolve("ok"), 50, "Excel export"), "ok");
  await assert.rejects(loadWithTimeout(Promise.reject(new Error("missing")), 50, "Excel export"), /missing/);

  const listeners = new Map();
  const script = {
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    removeEventListener(type, listener) {
      if (listeners.get(type) === listener) listeners.delete(type);
    },
  };
  let scheduled = null;
  const stalled = waitForOfficeApi({
    ready: () => false,
    script: () => script,
    timeoutMs: 20,
    schedule: (fn) => {
      scheduled = fn;
      return 1;
    },
    cancel: () => {
      scheduled = null;
    },
  });
  assert.equal(typeof scheduled, "function");
  scheduled();
  await assert.rejects(stalled, /api\.js timed out/);
  assert.equal(listeners.size, 0);

  const loading = new Map();
  const live = {
    addEventListener(type, listener) {
      loading.set(type, listener);
    },
    removeEventListener(type) {
      loading.delete(type);
    },
  };
  let cancelled = false;
  const opened = waitForOfficeApi({
    ready: () => false,
    script: () => live,
    timeoutMs: 20_000,
    schedule: () => 7,
    cancel: () => {
      cancelled = true;
    },
  });
  loading.get("load")();
  await opened;
  assert.equal(cancelled, true);

  await assert.rejects(
    waitForOfficeApi({
      ready: () => false,
      script: () => null,
      schedule: () => 1,
      cancel: () => {},
    }),
    /api\.js failed/,
  );

  const host = readFileSync(new URL("../src/components/office-host.tsx", import.meta.url), "utf8");
  assert.match(host, /waitForOfficeApi/);
  assert.match(host, /timed out/);
  assert.match(host, /Try again/);
  const call = readFileSync(new URL("../src/components/group-call.tsx", import.meta.url), "utf8");
  assert.match(call, /loadWithTimeout/);
  assert.match(call, /Could not open the meeting/);
  assert.match(call, />\s*Reload\s*</);
  const diagnostics = readFileSync(new URL("../src/routes/diagnostics.index.tsx", import.meta.url), "utf8");
  assert.match(diagnostics, /loadWithTimeout/);
  const reports = readFileSync(new URL("../src/routes/reports.tsx", import.meta.url), "utf8");
  assert.match(reports, /loadWithTimeout\(import\("xlsx"\)/);
  const photos = readFileSync(new URL("../src/lib/file-b64.ts", import.meta.url), "utf8");
  assert.match(photos, /loadWithTimeout\(import\("heic2any"\)/);
});

test("a fresh database has print_logo_id before createJob writes it", () => {
  const sql = readFileSync(new URL("../migrations/0087_print_logo_id.sql", import.meta.url), "utf8");
  assert.match(sql, /add column if not exists print_logo_id int/i);
  const jobs = readFileSync(new URL("../src/lib/jobs.ts", import.meta.url), "utf8");
  assert.doesNotMatch(jobs, /create\s+(?:unique\s+)?index/i);
  const logos = readFileSync(new URL("../migrations/0140_request_path_ddl.sql", import.meta.url), "utf8");
  assert.match(logos, /print_logos_user_idx/);
});
