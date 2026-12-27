/**
 * The office layer lines up with the reserved rail, and ordinary screens are
 * not covered while the menu is resting. Hover widens the panel only.
 *
 * Needs a local Chrome. Run this file by itself. Inside `npm test` the rest of
 * the suite keeps Vite from serving the client bundle, so the check skips there.
 * The source contract lives in nav-rail.test.ts.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

const CHROME = process.env.CHROME_PATH || "/opt/google/chrome/chrome";
const PORT = 8097;
// npm test runs this file beside the rest of the suite. Vite then fails to
// serve the client bundle, so the office layer never hydrates. Run the file
// on its own to measure the real layout.
const IN_NPM_SUITE = process.env.npm_lifecycle_event === "test" || process.env.npm_lifecycle_event === "test:app";
const BASE = `http://127.0.0.1:${PORT}`;
const WIDTHS = [1920, 1440, 1280];

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function serverUp() {
  try {
    const res = await fetch(BASE, { signal: AbortSignal.timeout(1500) });
    return res.status < 500;
  } catch {
    return false;
  }
}

async function startServer() {
  const env = { ...process.env, VITE_AUTH_ENABLED: "false", CROK_E2E: "1" };
  delete env.DATABASE_URL;
  const child = spawn("npm", ["run", "dev", "--", "--port", String(PORT), "--strictPort"], {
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

async function goto(page, url) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      return;
    } catch (err) {
      last = err;
      if (!String(err).includes("ERR_ABORTED") || attempt === 2) throw err;
      await wait(400);
    }
  }
  throw last;
}

async function showOffice(page) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (attempt === 0) await goto(page, `${BASE}/apps/document`);
      else await page.reload({ waitUntil: "domcontentloaded" });
      await waitVisible(page, "[data-testid=office-keep]");
      return;
    } catch (err) {
      last = err;
      await wait(500);
    }
  }
  throw last;
}

async function waitVisible(page, selector, notes) {
  try {
    await page.waitForSelector(selector, { state: "visible", timeout: 20_000 });
  } catch (err) {
    const info = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const box = el?.getBoundingClientRect();
      return {
        url: location.href,
        text: (document.body?.innerText || "").slice(0, 500),
        present: Boolean(el),
        className: el?.className ?? "",
        box: box ? { w: box.width, h: box.height, t: box.top } : null,
        header: getComputedStyle(document.documentElement).getPropertyValue("--app-header").trim(),
      };
    }, selector).catch(() => ({ url: page.url(), text: "" }));
    throw new Error(`${selector} not visible at ${info.url}\n${JSON.stringify(info)}\n${(notes || []).join("\n")}\n${err}`);
  }
}

async function readLayout(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width, top: r.top, bottom: r.bottom };
    };
    const rail = document.querySelector("[data-testid=nav-rail]");
    const panel = document.querySelector("[data-testid=nav-rail-panel]");
    const column = document.querySelector(".crok-column");
    const office = document.querySelector("[data-testid=office-keep]");
    const header = document.querySelector(".crok-shell header");
    return {
      offset: getComputedStyle(document.documentElement).getPropertyValue("--nav-rail-offset").trim(),
      rail: box(rail),
      panel: box(panel),
      column: box(column),
      office: box(office),
      header: box(header),
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
}

function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual} vs ${expected}`);
}

test(
  "office and ordinary screens follow the reserved rail at 1920, 1440 and 1280",
  {
    timeout: 240_000,
    skip: IN_NPM_SUITE
      ? "run scripts/rail-offset-layout.test.mjs on its own"
      : existsSync(CHROME)
        ? false
        : "Chrome is not installed",
  },
  async () => {
    const server = await startServer();
    const browser = await chromium.launch({ executablePath: CHROME, headless: true });
    try {
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (err) => errors.push(String(err)));
        page.on("requestfailed", (req) => errors.push(`failed ${req.url()} ${req.failure()?.errorText || ""}`));

        await goto(page, `${BASE}/`);
        await page.evaluate(() => localStorage.setItem("crok.nav-menu-pin.v1", "0"));
        await page.reload({ waitUntil: "domcontentloaded" }).catch(async (err) => {
          if (!String(err).includes("ERR_ABORTED")) throw err;
          await goto(page, `${BASE}/`);
        });
        await waitVisible(page, "[data-testid=nav-rail]", errors);
        await page.waitForFunction(
          () => getComputedStyle(document.documentElement).getPropertyValue("--nav-rail-offset").trim() === "52px",
        );

        const rest = await readLayout(page);
        near(rest.rail.width, 52, `${width} minimized rail`);
        near(rest.panel.width, 52, `${width} minimized panel`);
        near(rest.column.left, rest.rail.right, `${width} column starts at the rail`);
        assert.equal(rest.offset, "52px");
        const clear = await page.evaluate(() => {
          const rail = document.querySelector("[data-testid=nav-rail]");
          const x = rail.getBoundingClientRect().right + 8;
          const hit = document.elementFromPoint(x, 240);
          return rail.contains(hit);
        });
        assert.equal(clear, false, `${width} ordinary screen is under the resting rail`);

        await page.hover("[data-testid=nav-rail]");
        await page.waitForFunction(() => {
          const panel = document.querySelector("[data-testid=nav-rail-panel]");
          return panel && panel.getBoundingClientRect().width >= 183;
        });
        const hovered = await readLayout(page);
        near(hovered.panel.width, 184, `${width} hover panel`);
        near(hovered.rail.width, 52, `${width} hover does not widen the column`);
        near(hovered.column.left, 52, `${width} content stays put on hover`);
        assert.equal(hovered.offset, "52px");

        await page.mouse.move(width - 40, 40);
        await page.waitForFunction(() => {
          const panel = document.querySelector("[data-testid=nav-rail-panel]");
          return panel && panel.getBoundingClientRect().width <= 53;
        });

        await showOffice(page);
        await page.waitForFunction(
          () => getComputedStyle(document.documentElement).getPropertyValue("--nav-rail-offset").trim() === "52px",
        );
        const office = await readLayout(page);
        near(office.office.left, 52, `${width} office left minimized`);
        near(office.rail.width, 52, `${width} office rail minimized`);
        near(office.column.left, office.rail.right, `${width} office column`);
        assert.equal(office.offset, "52px");
        near(office.office.right, office.column.right, `${width} office fills the column`);
        const officeClear = await page.evaluate(() => {
          const rail = document.querySelector("[data-testid=nav-rail]");
          const keep = document.querySelector("[data-testid=office-keep]");
          const y = keep.getBoundingClientRect().top + 24;
          const x = rail.getBoundingClientRect().right + 8;
          const hit = document.elementFromPoint(x, y);
          return { covered: rail.contains(hit), inOffice: keep.contains(hit) };
        });
        assert.equal(officeClear.covered, false, `${width} resting rail covers the office`);
        assert.equal(officeClear.inOffice, true, `${width} office receives the point beside the rail`);
        const fit = await page.evaluate(() => ({
          scroll: document.documentElement.scrollHeight,
          client: document.documentElement.clientHeight,
        }));
        assert.ok(fit.scroll <= fit.client + 1, `${width} office page grows a scrollbar`);

        await page.click("[data-testid=nav-menu-pin]");
        await page.waitForFunction(
          () => getComputedStyle(document.documentElement).getPropertyValue("--nav-rail-offset").trim() === "184px",
        );
        const pinned = await readLayout(page);
        near(pinned.office.left, 184, `${width} office left pinned`);
        near(pinned.rail.width, 184, `${width} pinned rail`);
        near(pinned.panel.width, 184, `${width} pinned panel fills the column`);
        near(pinned.column.left, pinned.rail.right, `${width} pinned column`);
        assert.equal(pinned.offset, "184px");
        const pinnedClear = await page.evaluate(() => {
          const rail = document.querySelector("[data-testid=nav-rail]");
          const keep = document.querySelector("[data-testid=office-keep]");
          const y = keep.getBoundingClientRect().top + 24;
          const x = rail.getBoundingClientRect().right + 8;
          const hit = document.elementFromPoint(x, y);
          return { covered: rail.contains(hit), inOffice: keep.contains(hit) };
        });
        assert.equal(pinnedClear.covered, false, `${width} pinned rail covers the office`);
        assert.equal(pinnedClear.inOffice, true, `${width} pinned office receives the point beside the rail`);

        await goto(page, `${BASE}/`);
        await page.waitForSelector("[data-testid=nav-rail]", { state: "visible" });
        await page.waitForFunction(
          () => getComputedStyle(document.documentElement).getPropertyValue("--nav-rail-offset").trim() === "184px",
        );
        const pinnedHome = await readLayout(page);
        near(pinnedHome.rail.width, 184, `${width} pinned ordinary rail`);
        near(pinnedHome.column.left, pinnedHome.rail.right, `${width} pinned ordinary column`);
        const pinnedHomeClear = await page.evaluate(() => {
          const rail = document.querySelector("[data-testid=nav-rail]");
          const hit = document.elementFromPoint(rail.getBoundingClientRect().right + 8, 240);
          return rail.contains(hit);
        });
        assert.equal(pinnedHomeClear, false, `${width} pinned rail covers an ordinary screen`);

        await context.close();
      }

      const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await phone.newPage();
      await showOffice(page);
      await page.waitForFunction(
        () => getComputedStyle(document.documentElement).getPropertyValue("--nav-rail-offset").trim() === "0px",
      );
      const narrow = await readLayout(page);
      assert.equal(narrow.offset, "0px");
      near(narrow.office.left, 0, "phone office left");
      near(narrow.column.left, 0, "phone column");
      const railHidden = await page.locator("[data-testid=nav-rail]").isHidden();
      assert.equal(railHidden, true);
      await page.locator("[data-testid=mobile-nav]").waitFor({ state: "visible" });
      await phone.close();
    } finally {
      await browser.close();
      server.stop();
    }
  },
);
