/**
 * Popups opened in a split pane stay inside that pane.
 * Needs a local Chrome. Inside `npm test` the rest of the suite keeps Vite from
 * serving the client bundle, so the check skips there. Run this file on its own.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

const CHROME = process.env.CHROME_PATH || "/opt/google/chrome/chrome";
const PORT = 8098;
const IN_NPM_SUITE = process.env.npm_lifecycle_event === "test" || process.env.npm_lifecycle_event === "test:app";
const BASE = `http://127.0.0.1:${PORT}`; // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- loopback-only test server

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function serverUp() {
  try {
    const res = await fetch(BASE, { signal: AbortSignal.timeout(1500) }); // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- loopback-only test server
    return res.status < 500;
  } catch {
    return false;
  }
}

async function startServer() {
  const env = { ...process.env, VITE_AUTH_ENABLED: "false", CROK_E2E: "1", CROK_OWNER_EMAILS: "dev@example.com" };
  delete env.DATABASE_URL;
  const child = spawn("npm", ["run", "dev", "--", "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  child.stdout?.on("data", (buf) => {
    log += buf.toString();
  });
  child.stderr?.on("data", (buf) => {
    log += buf.toString();
  });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await serverUp()) {
      return {
        stop() {
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill("SIGTERM");
          }
        },
      };
    }
    if (child.exitCode != null) break;
    await wait(400);
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  throw new Error(`Dev server did not come up at ${BASE}.\n${log.slice(-2000)}`);
}

function inside(box, frame, slack = 2) {
  assert.ok(box, "missing box");
  assert.ok(frame, "missing frame");
  assert.ok(box.x >= frame.x - slack, `left ${box.x} < ${frame.x}`);
  assert.ok(box.y >= frame.y - slack, `top ${box.y} < ${frame.y}`);
  assert.ok(box.x + box.width <= frame.x + frame.width + slack, `right ${box.x + box.width} > ${frame.x + frame.width}`);
  assert.ok(box.y + box.height <= frame.y + frame.height + slack, `bottom ${box.y + box.height} > ${frame.y + frame.height}`);
}

test("trash, a dialog, and a menu stay inside the right split pane", async (t) => {
  if (IN_NPM_SUITE || !existsSync(CHROME)) {
    t.skip("run this file on its own with Chrome");
    return;
  }
  const server = await startServer();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 900 } });
    await page.goto(`${BASE}/me?split=${encodeURIComponent("/me/files")}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const frameEl = page.locator('iframe[data-page-split="1"]');
    await frameEl.waitFor({ timeout: 20_000 });
    const pane = page.locator('[data-pane-frame="0"]');
    await pane.waitFor({ timeout: 10_000 });
    const files = page.frameLocator('iframe[data-page-split="1"]');
    const trash = files.getByTestId("tb-trash");
    await trash.waitFor({ timeout: 20_000 });
    await trash.click();
    const dialog = files.getByTestId("cubby-trash");
    await dialog.waitFor({ timeout: 10_000 });
    const paneBox = await pane.boundingBox();
    inside(await dialog.boundingBox(), paneBox);
    const frameBox = await frameEl.boundingBox();
    inside(await dialog.boundingBox(), frameBox);
    await dialog.getByRole("button", { name: "Close" }).click({ trial: true });
    await page.screenshot({ path: "/opt/cursor/artifacts/trash-popup-after.png" });
    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "hidden", timeout: 5_000 });

    const header = page.locator('[data-testid="page-split-pane-header"][data-pane="0"]');
    await header.click({ button: "right" });
    const menu = page.getByTestId("page-split-menu");
    await menu.waitFor({ timeout: 5_000 });
    inside(await menu.boundingBox(), paneBox);
    await menu.getByRole("menuitem", { name: "Close this page" }).click({ trial: true });
    await page.keyboard.press("Escape");

    await page.locator('[data-testid="page-split-pane-toggle"][data-pane="1"]').click();
    const picker = page.getByTestId("page-split-picker");
    await picker.waitFor({ timeout: 5_000 });
    inside(await picker.boundingBox(), paneBox);
    await picker.getByRole("combobox", { name: "Filter modules" }).click({ trial: true });
    await page.screenshot({ path: "/opt/cursor/artifacts/split-menu-after.png" });
    await page.keyboard.press("Escape");

    await page.goto(`${BASE}/me/files?split=${encodeURIComponent("/me")}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const main = page.locator('[data-pane-frame="main"]');
    await main.waitFor({ timeout: 15_000 });
    await page.getByTestId("tb-trash").click();
    const mainTrash = page.getByTestId("cubby-trash");
    await mainTrash.waitFor({ timeout: 10_000 });
    inside(await mainTrash.boundingBox(), await main.boundingBox());
    const neighbor = await page.locator('iframe[data-page-split="1"]').boundingBox();
    const trashBox = await mainTrash.boundingBox();
    assert.ok(trashBox && neighbor);
    assert.ok(trashBox.x + trashBox.width <= neighbor.x + 2, "trash overlaps the neighboring pane");
    await mainTrash.getByRole("button", { name: "Close" }).click({ trial: true });
  } finally {
    await browser.close();
    server.stop();
  }
});
