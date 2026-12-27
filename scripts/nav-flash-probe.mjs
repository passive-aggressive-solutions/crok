/**
 * Real-browser check that a left-nav click never flashes.
 *
 *   npm run build   (or run the dev server), start the server, then:
 *   E2E_BASE_URL=http://127.0.0.1:8080 node scripts/nav-flash-probe.mjs [outDir]
 *
 * It clicks Estimate -> CROKPIT -> Labor -> Account -> Estimate in headless
 * Chrome, logs what the app shell and main area show on every animation frame
 * (the page's own requestAnimationFrame, so nothing is missed), and judges each
 * click with analyzeFrames. Exit code 1 if any click flashed. The frame log goes
 * to outDir/nav-frames.json when an outDir is given.
 *
 * Local servers only (assertLocalBase). Needs Playwright and a Chrome at
 * CHROME_PATH (default /opt/google/chrome/chrome).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { assertLocalBase } from "./e2e-nav.mjs";
import { analyzeFrames } from "./nav-flash-frames.mjs";

/** [module id in the rail, address, start of its text in main] */
const STOPS = [
  ["estimate", "/estimates", "Date, newest"],
  ["crok", "/desk", "Org chart"],
  ["labor", "/labor", "Labor & Resources"],
  ["account", "/account", "Overview"],
  ["estimate", "/estimates", "Date, newest"],
];

const base = assertLocalBase(process.env.E2E_BASE_URL || "http://127.0.0.1:8080");
const outDir = process.argv[2];
const chrome = process.env.CHROME_PATH || "/opt/google/chrome/chrome";

const browser = await chromium.launch({
  executablePath: chrome,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => {
    window.__frames = [];
    const ids = new WeakMap();
    let n = 0;
    const sample = () => {
      const shell = document.querySelector(".crok-shell");
      const main = shell?.querySelector("main") ?? null;
      const text = main ? (main.innerText || "").replace(/\s+/g, " ").trim() : "";
      if (shell && !ids.has(shell)) ids.set(shell, "s" + ++n);
      window.__frames.push({
        t: Math.round(performance.now()),
        path: location.pathname,
        shell: !!shell,
        rail: !!shell?.querySelector("[data-testid=nav-rail]"),
        main: !!main,
        chars: text.length,
        head: text.slice(0, 40),
        shellId: shell ? ids.get(shell) : null,
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.goto(base + STOPS[0][1], { waitUntil: "load", timeout: 120000 });
  await page.waitForSelector(".crok-shell main", { timeout: 120000 });
  await page.waitForTimeout(2000);

  const log = [];
  for (let i = 1; i < STOPS.length; i++) {
    const [id, to, text] = STOPS[i];
    const from = STOPS[i - 1][2];
    const start = await page.evaluate(() => window.__frames.length);
    await page
      .locator('[data-testid="nav-mod-' + id + '"]')
      .first()
      .click();
    await page.waitForURL("**" + to + "*", { timeout: 60000 });
    await page.waitForTimeout(1500);
    const frames = (await page.evaluate(() => window.__frames)).slice(start);
    const verdict = analyzeFrames(frames, { from, to: text });
    log.push({ to, frames, verdict });
    console.log(
      (verdict.ok ? "ok   " : "FLASH") +
        "  " +
        from +
        " -> " +
        to +
        "  (" +
        frames.length +
        " frames)",
    );
    for (const p of verdict.problems) console.log("        " + p);
    if (!verdict.ok) failed = true;
  }
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(outDir + "/nav-frames.json", JSON.stringify(log));
  }
} finally {
  await browser.close();
}
if (failed) process.exit(1);
console.log("no flash on any click");
