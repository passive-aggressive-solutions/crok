/**
 * Navigation checks for the icon rail and the 9-dot grid.
 * Desktop and phone. Local server only — never a Vercel preview URL.
 *
 *   npm run e2e
 *
 * With DATABASE_URL set, the runner loads the sample company first (`crok seed-sample`).
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

export const PROJECTS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, mobile: false },
  { name: "mobile", viewport: { width: 360, height: 800 }, mobile: true },
];

const CHROME = process.env.CHROME_PATH || "/opt/google/chrome/chrome";

/** Refuse a hosted preview. E2E talks to the machine it is running on. */
export function assertLocalBase(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`E2E base URL is not a URL: ${raw}`);
  }
  const host = url.hostname.toLowerCase();
  if (host === "vercel.com" || host.endsWith(".vercel.app") || host.endsWith(".vercel.sh")) {
    throw new Error("E2E runs against a local server, not Vercel. Leave E2E_BASE_URL unset or point it at 127.0.0.1.");
  }
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`E2E base URL must be localhost. Got ${host}.`);
  }
  return url.origin;
}

export async function serverUp(base) {
  try {
    const res = await fetch(base, { signal: AbortSignal.timeout(1500) });
    return res.status < 500;
  } catch {
    return false;
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Start the dev server if nothing is listening. Auth stays off only when there is no database. */
export async function ensureServer(base) {
  if (await serverUp(base)) return { stop() {} };
  const env = { ...process.env };
  if (!env.DATABASE_URL?.trim() && env.VITE_AUTH_ENABLED == null) env.VITE_AUTH_ENABLED = "false";
  env.CROK_E2E = "1";
  const child = spawn("npm", ["run", "dev"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  child.stdout?.on("data", (b) => {
    log += b.toString();
  });
  child.stderr?.on("data", (b) => {
    log += b.toString();
  });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await serverUp(base)) {
      return {
        stop() {
          // npm does not forward the signal to Vite, so stop the whole group.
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
  throw new Error(`Dev server did not come up at ${base}.\n${log.slice(-2000)}`);
}

async function box(page, selector) {
  return page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      w: r.width,
      h: r.height,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  });
}

/**
 * The rail or the phone bar is up, the old text tabs are gone, and the grid
 * still reaches the pages those tabs used to open.
 */
export async function checkNav(page, project, base, shot) {
  const opener = project.mobile ? "[data-testid=app-grid-button-mobile]" : "[data-testid=app-grid-button]";
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.goto(base, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForSelector(opener, { timeout: 20_000, state: "visible" });
  // The shell is server-rendered. A click before hydration never reaches the grid handler.
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    return !!el && Object.keys(el).some((key) => key.startsWith("__react"));
  }, opener, { timeout: 20_000 });
  if (pageErrors.length) throw new Error(`${project.name}: page error before nav was ready: ${pageErrors[0]}`);
  const toolStrip = await page.locator("[data-testid=tool-strip]").count();
  if (toolStrip !== 0) throw new Error(`${project.name}: the old top tab bar is still on the page`);

  if (project.mobile) {
    const bar = await box(page, "[data-testid=mobile-nav]");
    if (bar.scrollWidth > bar.clientWidth + 1) {
      throw new Error(`${project.name}: phone bar overflows (${bar.scrollWidth} > ${bar.clientWidth})`);
    }
    const gridBtn = await box(page, "[data-testid=app-grid-button-mobile]");
    if (gridBtn.w < 44 || gridBtn.h < 44) {
      throw new Error(`${project.name}: grid button is ${gridBtn.w}x${gridBtn.h}, need 44px`);
    }
    const menu = await box(page, "[aria-label='Open menu']");
    if (menu.w < 44 || menu.h < 44) throw new Error(`${project.name}: menu button is ${menu.w}x${menu.h}`);
    const doc = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
    }));
    if (doc.sw > doc.cw + 1) throw new Error(`${project.name}: page overflows at 360px (${doc.sw} > ${doc.cw})`);
  } else {
    await page.locator("[data-testid=module-tabs]").waitFor();
    await page.locator("[data-testid=nav-mod-me]").waitFor();
  }

  if (shot) await page.screenshot({ path: shot("bar"), fullPage: false });
  await page.locator(opener).click();
  await page.locator("[data-testid=app-grid]").waitFor();
  const grid = page.locator("[data-testid=app-grid]");
  await grid.locator("[data-testid=grid-mod-me]").waitFor();
  await grid.locator("[data-testid=grid-mod-apps]").waitFor();
  await grid.locator("[data-testid=nav-page-me-files]").waitFor();
  await grid.locator("[data-testid=nav-page-apps-spreadsheet]").waitFor();
  const pageLink = await box(page, "[data-testid=app-grid] [data-testid=nav-page-me-files]");
  if (pageLink.h < 44) throw new Error(`${project.name}: a grid page link is ${pageLink.h}px tall, need 44`);
  const gridBox = await box(page, "[data-testid=app-grid]");
  if (gridBox.scrollWidth > gridBox.clientWidth + 1) {
    throw new Error(`${project.name}: grid overflows (${gridBox.scrollWidth} > ${gridBox.clientWidth})`);
  }
  if (shot) await page.screenshot({ path: shot("grid"), fullPage: false });

  if (project.mobile) {
    // On a phone the sheet covers the backdrop, so the close control inside the dialog is the one a thumb can hit.
    await page.locator("[data-testid=app-grid] [aria-label='Close']").click();
    await page.locator("[data-testid=app-grid]").waitFor({ state: "detached" });
    await page.locator("[aria-label='Open menu']").click();
    await page.locator("#nav-drawer").waitFor();
    const drawer = await box(page, "#nav-drawer");
    if (drawer.scrollWidth > drawer.clientWidth + 1) {
      throw new Error(`${project.name}: menu overflows (${drawer.scrollWidth} > ${drawer.clientWidth})`);
    }
  }
}

const PHONE_WIDTHS = [360, 390, 412];

/**
 * A fresh tab must not reload itself, and a new estimate on a fresh database
 * must number itself. The office-ticket failure used to wipe this field at ~4s.
 */
export async function checkNoReloadAndNewEstimate(page, base) {
  let loads = 0;
  const onLoad = () => {
    loads += 1;
  };
  page.on("load", onLoad);
  const noises = [];
  const onConsole = (msg) => {
    const text = msg.text();
    if (/sign-in ticket unavailable/i.test(text)) noises.push(text);
  };
  page.on("console", onConsole);
  try {
    await page.goto(`${base}/new`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForSelector("#name", { timeout: 20_000 });
    const baseline = loads;
    await page.evaluate(() => {
      document.documentElement.dataset.e2eStay = "1";
    });
    const typed = "E2E fresh estimate";
    await page.locator("#name").fill(typed);
    const historyBefore = await page.evaluate(() => history.length);
    const until = Date.now() + 10_000;
    let number = "";
    while (Date.now() < until && !number) {
      if (loads > baseline) throw new Error("the page reloaded within 10s of load");
      const stayed = await page.evaluate(() => document.documentElement.dataset.e2eStay === "1");
      if (!stayed) throw new Error("the page reloaded and cleared the document");
      const path = new URL(page.url()).pathname;
      const hit = path.match(/\/jobs\/([^/]+)/);
      if (hit) {
        number = decodeURIComponent(hit[1]);
        break;
      }
      const draft = await page.locator("#name").count();
      if (draft) {
        const value = await page.locator("#name").inputValue();
        if (value !== typed) throw new Error(`typed name was wiped (${JSON.stringify(value)})`);
      }
      const danger = (await page.locator("p.text-danger, [data-testid=estimate-save-error]").allTextContents()).join(" ").trim();
      if (danger) throw new Error(`new estimate failed: ${danger}`);
      if (/print_logo_id/i.test(danger)) throw new Error(`new estimate failed: ${danger}`);
      await wait(250);
    }
    if (!number) {
      const danger = (await page.locator("p.text-danger, [data-testid=estimate-save-status]").allTextContents()).join(" ").trim();
      throw new Error(danger ? `new estimate failed: ${danger}` : "new estimate was not numbered on a fresh database");
    }
    const historyAfter = await page.evaluate(() => history.length);
    if (historyAfter !== historyBefore) {
      throw new Error(`new estimate pushed history (${historyBefore} -> ${historyAfter}); Back would keep the draft`);
    }
    await page.getByTestId("estimate-saved").filter({ hasText: `Saved, estimate #${number}` }).waitFor({ state: "visible" });
    await page.getByTestId("estimate-header-toggle").waitFor({ state: "visible" });
    if (await page.getByTestId("estimate-print").count()) {
      throw new Error("estimate page header still has a Print button");
    }
    while (Date.now() < until) {
      if (loads > baseline) throw new Error("the page reloaded within 10s of load");
      await wait(250);
    }
    if (noises.length) throw new Error(`office ticket was requested while unconfigured: ${noises[0]}`);
  } finally {
    page.off("load", onLoad);
    page.off("console", onConsole);
  }
}

/** No horizontal overflow, and the phone CROK link and checkboxes are at least 24px. */
export async function checkNarrowLayout(page, base, width) {
  await page.setViewportSize({ width, height: 844 });
  for (const path of ["/expense", "/approvals", "/time", "/new"]) {
    await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForSelector("[data-testid=mobile-brand]", { timeout: 20_000, state: "visible" });
    await page.evaluate(() => {
      const long = "2026-000030-E2E-Band1-10190204-pixel9227-big-invoice-7mb.pdf";
      for (const el of document.querySelectorAll("select")) {
        const opt = document.createElement("option");
        opt.value = long;
        opt.textContent = long;
        el.append(opt);
        el.value = long;
      }
    });
    const fit = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const sw = document.documentElement.scrollWidth;
      let wide = null;
      for (const el of document.body.querySelectorAll("*")) {
        const s = getComputedStyle(el);
        if (s.position === "fixed" || s.position === "sticky") continue;
        const r = el.getBoundingClientRect();
        if (r.width > vw + 1 && r.right > vw + 1) {
          wide = {
            w: Math.round(r.width),
            right: Math.round(r.right),
            tag: el.tagName,
            id: el.getAttribute("data-testid") || "",
            cls: String(el.className || "").slice(0, 80),
          };
          break;
        }
      }
      const brand = document.querySelector("[data-testid=mobile-brand]");
      const br = brand ? brand.getBoundingClientRect() : null;
      const checks = [...document.querySelectorAll("input[type=checkbox]")].map((el) => {
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, on: r.width > 0 && r.height > 0 };
      });
      return { vw, sw, wide, brand: br ? { w: br.width, h: br.height } : null, checks };
    });
    if (fit.sw > fit.vw + 1) {
      throw new Error(`${width}px ${path}: page overflows (${fit.sw} > ${fit.vw})`);
    }
    if (fit.wide) {
      throw new Error(`${width}px ${path}: ${fit.wide.tag} ${fit.wide.id} ${fit.wide.cls} is ${fit.wide.w}px on a ${fit.vw}px screen`);
    }
    if (!fit.brand || fit.brand.h < 24) {
      throw new Error(`${width}px ${path}: CROK link is ${fit.brand ? Math.round(fit.brand.h) : 0}px tall, need 24`);
    }
    for (const box of fit.checks) {
      if (!box.on) continue;
      if (box.w < 24 || box.h < 24) {
        throw new Error(`${width}px ${path}: checkbox is ${Math.round(box.w)}x${Math.round(box.h)}, need 24`);
      }
    }
  }
}

/**
 * The kettle must not sit on the rail Me button (1280) or on Approve / the
 * Time day tabs (390). Targets are scrolled to the end of their scroller first,
 * which is where a fixed corner button used to cover them.
 */
export async function checkKettleClear(page, base, width) {
  await page.setViewportSize({ width, height: 844 });
  const paths = width >= 768 ? ["/new", "/approvals"] : ["/approvals", "/time", "/print-options"];
  for (const path of paths) {
    await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForSelector("[data-testid=crok-kettle]", { timeout: 20_000, state: "visible" });
    const hit = await page.evaluate((printOptions) => {
      const kettle = document.querySelector("[data-testid=crok-kettle]");
      if (!kettle) return { missing: true, hits: [] };
      const overlaps = (el) => {
        const r = el.getBoundingClientRect();
        const k = kettle.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return false;
        const w = Math.min(k.right, r.right) - Math.max(k.left, r.left);
        const h = Math.min(k.bottom, r.bottom) - Math.max(k.top, r.top);
        return w > 1 && h > 1;
      };
      const label = (el) => (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
      const targets = [
        ...document.querySelectorAll("[data-testid=nav-mod-me]"),
        ...[...document.querySelectorAll("button")].filter((el) => /^approve\b/i.test(label(el))),
        ...document.querySelectorAll("[aria-label='Day'] [role=tab]"),
      ];
      if (printOptions) {
        targets.push(...[...document.querySelectorAll("button")].filter((el) => label(el) === "Demo"));
        const controls = [...document.querySelectorAll("main button, main a, main input, main select, main textarea")].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        });
        if (controls.length) targets.push(controls[controls.length - 1]);
      }
      for (const el of targets) el.scrollIntoView({ block: "end", inline: "nearest" });
      const hits = targets.filter(overlaps).map(label);
      const me = document.querySelector("[data-testid=nav-mod-me]");
      const meBox = me ? me.getBoundingClientRect() : null;
      return {
        missing: false,
        hits,
        meVisible: Boolean(meBox && meBox.width > 1 && meBox.height > 1),
      };
    }, path === "/print-options");
    if (hit.missing) throw new Error(`${width}px ${path}: kettle is missing`);
    if (hit.hits.length) throw new Error(`${width}px ${path}: kettle covers ${hit.hits.join(", ")}`);
    if (width >= 768 && !hit.meVisible) throw new Error(`${width}px ${path}: rail Me button is not visible`);
  }
}

/** Screen tag, settings links, print-options toggles, trade chips, and job links are at least 24px. */
export async function checkTapTargets(page, base, width) {
  await page.setViewportSize({ width, height: 844 });
  const pages = ["/me", "/approvals", "/me/settings", "/print-options", "/field/settings", "/field"];
  for (const path of pages) {
    await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForSelector("[data-testid=screen-tag]", { timeout: 20_000, state: "visible" });
    if (path === "/field/settings") {
      await page.waitForSelector("[data-testid=job-setup] button", { timeout: 20_000 });
    }
    if (path === "/print-options") {
      await page.getByRole("link", { name: "Edit T&C" }).waitFor({ timeout: 20_000 });
    }
    if (path === "/me/settings") {
      await page.getByRole("link", { name: "Open that page" }).waitFor({ timeout: 20_000 });
    }
    const found = await page.evaluate((which) => {
      const text = (el) => (el.textContent || "").replace(/\s+/g, " ").trim();
      const size = (el) => {
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, on: r.width > 0 && r.height > 0 };
      };
      const bad = [];
      const note = (el, name) => {
        const b = size(el);
        if (!b.on) return;
        if (b.w < 24 || b.h < 24) bad.push(`${name} ${Math.round(b.w)}x${Math.round(b.h)}`);
      };
      const tag = document.querySelector("[data-testid=screen-tag]");
      if (!tag) bad.push("screen-tag missing");
      else note(tag, "screen-tag");
      for (const el of document.querySelectorAll("a, button")) {
        const t = text(el);
        if (t === "Open that page" || t === "Edit T&C" || t.startsWith("Proposal ") || t.startsWith("Estimate ")) note(el, t.slice(0, 32));
      }
      for (const el of document.querySelectorAll("[data-testid=job-setup] button")) note(el, `trade ${text(el).slice(0, 24)}`);
      let checks = 0;
      if (which === "/print-options") {
        for (const el of document.querySelectorAll("input[type=checkbox]")) {
          const b = size(el);
          if (!b.on) continue;
          checks += 1;
          if (b.w < 24 || b.h < 24) bad.push(`checkbox ${Math.round(b.w)}x${Math.round(b.h)}`);
        }
      }
      return {
        bad,
        checks,
        open: [...document.querySelectorAll("a")].some((el) => text(el) === "Open that page"),
        terms: [...document.querySelectorAll("a")].some((el) => text(el) === "Edit T&C"),
        trades: document.querySelectorAll("[data-testid=job-setup] button").length,
      };
    }, path);
    if (path === "/me/settings" && !found.open) throw new Error(`${width}px ${path}: Open that page is missing`);
    if (path === "/print-options" && !found.terms) throw new Error(`${width}px ${path}: Edit T&C is missing`);
    if (path === "/print-options" && found.checks < 4) throw new Error(`${width}px ${path}: expected the print toggles, saw ${found.checks}`);
    if (path === "/field/settings" && found.trades < 1) throw new Error(`${width}px ${path}: trade buttons are missing`);
    if (found.bad.length) throw new Error(`${width}px ${path}: tap target under 24px (${found.bad.join(", ")})`);
  }
}

async function touchHit(page, width, name) {
  const button = page.getByRole("button", { name, exact: true });
  await button.waitFor({ state: "visible", timeout: 20_000 });
  if (await button.isDisabled()) throw new Error(`${width}px ${name} stayed disabled`);
  const point = await button.evaluate((el) => {
    el.scrollIntoView({ block: "end", inline: "nearest" });
    const corner = document.querySelector("[data-testid=crok-helper]");
    const r0 = el.getBoundingClientRect();
    if (corner) {
      const k = corner.getBoundingClientRect();
      const overlap = r0.bottom > k.top + 1 && r0.top < k.bottom - 1 && r0.right > k.left + 1 && r0.left < k.right - 1;
      if (overlap) window.scrollBy(0, Math.ceil(r0.bottom - k.top + 16));
    }
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(x, y);
    return {
      x,
      y,
      same: hit === el,
      tag: hit ? hit.tagName : "",
      text: ((hit && (hit.getAttribute("aria-label") || hit.textContent)) || "").replace(/\s+/g, " ").trim().slice(0, 40),
    };
  });
  if (!point.same) {
    throw new Error(`${width}px ${name}: elementFromPoint is ${point.tag} "${point.text}", not the button`);
  }
  await page.touchscreen.tap(point.x, point.y);
}

/** Focusing a field hides the kettle visually. Blur must not change page height or scroll. */
async function assertKettleStaysPut(page, width, label) {
  const shift = await page.evaluate(() => {
    const helper = document.querySelector("[data-testid=crok-helper]");
    if (!helper) return { missing: true };
    const style = getComputedStyle(helper);
    const beforeH = document.documentElement.scrollHeight;
    const beforeY = window.scrollY;
    const box = helper.getBoundingClientRect();
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    return {
      missing: false,
      visibility: style.visibility,
      boxH: box.height,
      dH: document.documentElement.scrollHeight - beforeH,
      dY: window.scrollY - beforeY,
    };
  });
  if (shift.missing) throw new Error(`${width}px ${label}: kettle is missing while a field is focused`);
  if (shift.visibility !== "hidden") throw new Error(`${width}px ${label}: kettle visibility is ${shift.visibility} while typing`);
  if (shift.boxH < 24) throw new Error(`${width}px ${label}: kettle box collapsed to ${shift.boxH}px`);
  if (shift.dH !== 0 || shift.dY !== 0) {
    throw new Error(`${width}px ${label}: blur moved the page (scrollHeight ${shift.dH}px, scrollY ${shift.dY}px)`);
  }
}

/** Real touch taps at 390 and 412. The element under the finger is the button, and the handler runs. */
export async function checkPhoneTaps(browser, base) {
  for (const width of [390, 412]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const posts = [];
    page.on("request", (req) => {
      if (req.method() !== "POST") return;
      const body = req.postData() || "";
      if (body.includes("Needs a real punch")) posts.push(req.url());
    });
    try {
      await page.goto(`${base}/time`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForSelector("[data-testid=time-mobile]", { timeout: 20_000 });
      await page.waitForSelector("[data-testid=crok-kettle]", { timeout: 20_000 });
      await page.waitForFunction(() => {
        const sel = document.querySelector("#tm-job");
        return Boolean(sel && [...sel.options].some((o) => String(o.value).startsWith("task:")));
      }, null, { timeout: 20_000 });
      const task = await page.locator("#tm-job").evaluate((sel) => {
        const opt = [...sel.options].find((o) => String(o.value).startsWith("task:"));
        return opt ? opt.value : "";
      });
      if (!task) throw new Error(`${width}px time form has no task`);
      await page.locator("#tm-job").selectOption(task);
      await page.getByRole("radio", { name: "Hours" }).click();
      await page.locator("#tm-hours").fill("1");
      await page.locator("#tm-note").click();
      await page.keyboard.type("E2E phone note");
      await assertKettleStaysPut(page, width, "time note");
      await page.locator("#tm-note").click();
      await touchHit(page, width, "Save time");
      const status = page.locator("[data-testid=time-mobile] [role=status], [data-testid=time-mobile] [role=alert]");
      await status.first().waitFor({ timeout: 15_000 });
      const saved = (await status.first().innerText()).replace(/\s+/g, " ").trim();
      if (saved !== "Time saved.") throw new Error(`${width}px Save time tap: ${saved || "no result"}`);

      await page.goto(`${base}/expense`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForSelector("#exp-job", { timeout: 20_000 });
      await page.waitForSelector("[data-testid=crok-kettle]", { timeout: 20_000 });
      await page.locator("#exp-job").focus();
      await assertKettleStaysPut(page, width, "expense job");

      const fixture = await page.request.post(`${base}/api/e2e-touch`);
      if (!fixture.ok()) throw new Error(`${width}px touch fixture returned ${fixture.status()}`);
      await page.goto(`${base}/approvals`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.getByRole("button", { name: "Reject", exact: true }).first().click();
      const reason = page.getByLabel("Reason for rejecting");
      await reason.click();
      await page.keyboard.type("Needs a real punch");
      await assertKettleStaysPut(page, width, "reject reason");
      await reason.click();
      await touchHit(page, width, "Reject and send back");
      await page.getByText("Rejected and sent back.").waitFor({ timeout: 15_000 });
      if (!posts.length) throw new Error(`${width}px Reject and send back: the request did not go out while the reason field was focused`);
    } finally {
      await context.close();
    }
  }
}

const RAIL_PIN_KEY = "crok.nav-menu-pin.v1";

function assertNarrower(next, old, what) {
  const cut = 1 - next / old;
  if (cut < 0.15 || cut > 0.2) {
    throw new Error(`${what} is ${next}px, ${(cut * 100).toFixed(1)}% under ${old}px, want 15-20%`);
  }
}

async function railMetrics(page) {
  return page.evaluate(() => {
    const rail = document.querySelector("[data-testid=nav-rail]");
    const panel = document.querySelector("[data-testid=nav-rail-panel]");
    const col = document.querySelector(".crok-column");
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, left: r.left, right: r.right };
    };
    const labels = [...document.querySelectorAll("[data-nav-label]")].map((el) => {
      const style = getComputedStyle(el);
      return {
        text: (el.textContent || "").replace(/\s+/g, " ").trim(),
        sw: el.scrollWidth,
        cw: el.clientWidth,
        visible: style.display !== "none" && style.visibility !== "hidden" && el.getBoundingClientRect().width > 1,
      };
    });
    return {
      rail: box(rail),
      panel: box(panel),
      col: box(col),
      collapsed: Number(rail.getAttribute("data-rail-collapsed")),
      expanded: Number(rail.getAttribute("data-rail-expanded")),
      pinned: rail.getAttribute("data-pinned"),
      labels,
    };
  });
}

async function waitRail(page, pinned) {
  const wantPin = pinned ? "true" : "false";
  const widthAttr = pinned ? "data-rail-expanded" : "data-rail-collapsed";
  await page.waitForFunction(
    ({ wantPin, widthAttr }) => {
      const rail = document.querySelector("[data-testid=nav-rail]");
      if (!rail || rail.getAttribute("data-ready") !== "true" || rail.getAttribute("data-pinned") !== wantPin) return false;
      const want = Number(rail.getAttribute(widthAttr));
      return Math.abs(rail.getBoundingClientRect().width - want) < 1.5;
    },
    { wantPin, widthAttr },
    { timeout: 20_000 },
  );
}

/**
 * Desktop: the rail is narrower, the pin keeps labels open and shifts the page,
 * and the choice survives a reload. Hover while unpinned does not move the page.
 */
export async function checkRailPin(page, base, width) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(base, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.evaluate((key) => localStorage.removeItem(key), RAIL_PIN_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-testid=nav-menu-pin]", { timeout: 20_000 });
  await page.waitForFunction(() => {
    const el = document.querySelector("[data-testid=nav-menu-pin]");
    return !!el && Object.keys(el).some((key) => key.startsWith("__react"));
  }, null, { timeout: 20_000 });
  await waitRail(page, false);

  const pin = page.locator("[data-testid=nav-menu-pin]");
  const pinBox = await pin.boundingBox();
  if (!pinBox || pinBox.width < 24 || pinBox.height < 24) {
    throw new Error(`${width}px: pin control is ${pinBox ? `${pinBox.width}x${pinBox.height}` : "missing"}, need 24px`);
  }
  const label = await pin.getAttribute("aria-label");
  if (label !== "Pin menu open") throw new Error(`${width}px: pin label is "${label}"`);
  const tip = await pin.getAttribute("title");
  if (tip !== "Pin menu open") throw new Error(`${width}px: pin tooltip is "${tip}"`);

  const closed = await railMetrics(page);
  assertNarrower(closed.collapsed, 64, `${width}px collapsed rail`);
  assertNarrower(closed.expanded, 220, `${width}px expanded rail`);
  if (Math.abs(closed.rail.w - closed.collapsed) > 1.5) {
    throw new Error(`${width}px: unpinned rail is ${closed.rail.w}px, want ${closed.collapsed}`);
  }
  if (Math.abs(closed.panel.w - closed.collapsed) > 1.5) {
    throw new Error(`${width}px: unpinned panel is ${closed.panel.w}px, want ${closed.collapsed}`);
  }
  if (closed.col.left + 1.5 < closed.rail.right) {
    throw new Error(`${width}px: content starts under the collapsed rail`);
  }

  await page.locator("[data-testid=nav-rail]").hover();
  await page.waitForFunction((expanded) => {
    const panel = document.querySelector("[data-testid=nav-rail-panel]");
    return panel && Math.abs(panel.getBoundingClientRect().width - expanded) < 1.5;
  }, closed.expanded, { timeout: 5_000 });
  const hovered = await railMetrics(page);
  if (Math.abs(hovered.rail.w - closed.collapsed) > 1.5) {
    throw new Error(`${width}px: hover changed the reserved rail from ${closed.collapsed} to ${hovered.rail.w}`);
  }
  if (Math.abs(hovered.col.left - closed.col.left) > 1.5) {
    throw new Error(`${width}px: hover moved the page (${closed.col.left} -> ${hovered.col.left})`);
  }
  if (Math.abs(hovered.panel.w - closed.expanded) > 1.5) {
    throw new Error(`${width}px: hover panel is ${hovered.panel.w}px, want ${closed.expanded}`);
  }
  const hoveredNames = hovered.labels.filter((l) => l.visible);
  if (!hoveredNames.length) throw new Error(`${width}px: hover did not show module names`);
  for (const item of hoveredNames) {
    if (item.sw > item.cw + 1) throw new Error(`${width}px: "${item.text}" is cut off (${item.sw} > ${item.cw})`);
  }

  await page.mouse.move(Math.min(width - 20, 640), 200);
  await page.waitForFunction((collapsed) => {
    const panel = document.querySelector("[data-testid=nav-rail-panel]");
    return panel && Math.abs(panel.getBoundingClientRect().width - collapsed) < 1.5;
  }, closed.collapsed, { timeout: 5_000 });

  await pin.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction((key) => localStorage.getItem(key) === "1", RAIL_PIN_KEY, { timeout: 5_000 });
  await waitRail(page, true);
  const opened = await railMetrics(page);
  if (Math.abs(opened.rail.w - opened.expanded) > 1.5) {
    throw new Error(`${width}px: pinned rail is ${opened.rail.w}px, want ${opened.expanded}`);
  }
  if (Math.abs(opened.panel.w - opened.expanded) > 1.5) {
    throw new Error(`${width}px: pinned panel is ${opened.panel.w}px, want ${opened.expanded}`);
  }
  if (opened.panel.right > opened.col.left + 1.5) {
    throw new Error(`${width}px: pinned menu overlaps the page (${opened.panel.right} > ${opened.col.left})`);
  }
  if (opened.col.left < opened.expanded - 1.5) {
    throw new Error(`${width}px: page did not shift for the pinned menu (${opened.col.left} < ${opened.expanded})`);
  }
  const openLabel = await pin.getAttribute("aria-label");
  if (openLabel !== "Unpin menu") throw new Error(`${width}px: pinned label is "${openLabel}"`);
  const names = opened.labels.filter((l) => l.visible);
  if (!names.some((l) => l.text === "Me")) throw new Error(`${width}px: pinned menu is missing Me`);
  for (const item of names) {
    if (item.sw > item.cw + 1) throw new Error(`${width}px: pinned "${item.text}" is cut off (${item.sw} > ${item.cw})`);
  }
  const betaWide = await page.evaluate(() => {
    const rail = document.querySelector("[data-testid=nav-rail]");
    const badge = document.querySelector("[data-testid^=nav-beta-]");
    if (!badge || getComputedStyle(badge).display === "none") return false;
    return rail.getBoundingClientRect().width > Number(rail.getAttribute("data-rail-expanded")) + 1.5;
  });
  if (betaWide) throw new Error(`${width}px: a Beta mark widened the menu`);

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitRail(page, true);
  const kept = await railMetrics(page);
  if (kept.pinned !== "true" || Math.abs(kept.rail.w - kept.expanded) > 1.5) {
    throw new Error(`${width}px: pin did not survive reload (pinned=${kept.pinned}, width=${kept.rail.w})`);
  }
  if (kept.panel.right > kept.col.left + 1.5) {
    throw new Error(`${width}px: reloaded pin overlaps the page`);
  }

  await page.locator("[data-testid=nav-menu-pin]").click();
  await page.waitForFunction((key) => localStorage.getItem(key) === "0", RAIL_PIN_KEY, { timeout: 5_000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitRail(page, false);
  const back = await railMetrics(page);
  if (Math.abs(back.rail.w - back.collapsed) > 1.5) {
    throw new Error(`${width}px: unpin did not survive reload (width=${back.rail.w})`);
  }
}

/** Phones keep the compact bar: no pin control and no sideways overflow. */
export async function checkMenuPinOnPhone(page, base) {
  for (const width of [360, 390, 412]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(base, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForSelector("[data-testid=mobile-nav]", { timeout: 20_000 });
    if (await page.locator("[data-testid=nav-menu-pin]").isVisible()) {
      throw new Error(`${width}px: pin control is visible`);
    }
    const doc = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
    }));
    if (doc.sw > doc.cw + 1) throw new Error(`${width}px: page overflows (${doc.sw} > ${doc.cw})`);
  }
}

/**
 * Sub-pages fly out beside the module. Hover waits, a click on the label
 * navigates, the chevron is the touch and keyboard path, and the active
 * module stays highlighted on a sub-page.
 */
export async function checkFlyout(page, base) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${base}/estimates`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.evaluate(() => localStorage.setItem("crok.nav-menu-pin.v1", "1"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("[data-testid=nav-mod-estimate]").waitFor({ timeout: 20_000 });
  const inline = await page.locator("[data-testid=module-tabs] [data-testid=nav-pages]").count();
  if (inline !== 0) throw new Error("estimate pages are still expanded in the menu");
  for (const heading of ["Work", "Money", "Talk", "Tools"]) {
    const found = await page.locator("[data-testid=module-tabs]").getByText(heading, { exact: true }).count();
    if (found !== 0) throw new Error(`${heading} is still a visible heading`);
  }
  const dividers = await page.locator("[data-testid=module-tabs] [data-testid=nav-divider]").count();
  if (dividers < 1) throw new Error("section dividers are missing");
  const fit = await page.evaluate(() => {
    const nav = document.querySelector("[data-testid=module-tabs]");
    return {
      scroll: nav.scrollHeight - nav.clientHeight,
      manufacture: Boolean(document.querySelector("[data-testid=nav-mod-manufacture]")),
      diag: Boolean(document.querySelector("[data-testid=module-tabs] [data-testid=nav-page-diagnostics], [data-testid=deploys-link]")),
    };
  });
  if (fit.diag) throw new Error("Diagnostics is still a sidebar row");
  if (!fit.manufacture && fit.scroll > 1) throw new Error(`owner menu scrolls by ${fit.scroll}px`);

  const row = page.locator("[data-testid=nav-row-estimate]");
  await row.hover();
  await page.waitForTimeout(80);
  if (await page.locator("[data-testid=nav-flyout-estimate]").count()) {
    throw new Error("flyout opened before the hover delay");
  }
  await page.mouse.move(8, 8);
  await page.waitForTimeout(200);
  if (await page.locator("[data-testid=nav-flyout-estimate]").count()) {
    throw new Error("flyout opened after the pointer left early");
  }

  await row.hover();
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ timeout: 2_000 });
  const title = await page.locator("[data-testid=nav-flyout-estimate] [data-testid=nav-flyout-title]").innerText();
  if (!/estimate/i.test(title)) throw new Error(`flyout title was ${title}`);
  const role = await page.locator("[data-testid=nav-flyout-estimate]").getAttribute("role");
  if (role !== "menu") throw new Error(`flyout role was ${role}`);

  const rowBox = await row.boundingBox();
  const panelBox = await page.locator("[data-testid=nav-flyout-estimate]").boundingBox();
  if (!rowBox || !panelBox) throw new Error("flyout has no box");
  const origin = { x: rowBox.x + rowBox.width - 4, y: rowBox.y + rowBox.height / 2 };
  const dest = { x: panelBox.x + 4, y: panelBox.y + panelBox.height - 12 };
  for (let step = 1; step <= 6; step += 1) {
    const x = origin.x + ((dest.x - origin.x) * step) / 6;
    const y = origin.y + ((dest.y - origin.y) * step) / 6;
    await page.mouse.move(x, y);
  }
  if ((await page.locator("[data-testid=nav-flyout-estimate]").count()) !== 1) {
    throw new Error("diagonal move into the flyout closed it");
  }

  await page.mouse.move(8, 8);
  await page.waitForTimeout(120);
  if ((await page.locator("[data-testid=nav-flyout-estimate]").count()) !== 1) {
    throw new Error("flyout closed before the grace period");
  }
  await page.waitForTimeout(400);
  if (await page.locator("[data-testid=nav-flyout-estimate]").count()) {
    throw new Error("flyout stayed open after the pointer left");
  }

  await page.locator("[data-testid=nav-mod-job]").click();
  await page.waitForURL(/\/field/, { timeout: 15_000 });
  await page.goto(`${base}/new`, { waitUntil: "domcontentloaded" });
  await page.locator("[data-testid=nav-mod-estimate]").waitFor();
  const active = await page.locator("[data-testid=nav-mod-estimate]").getAttribute("data-active");
  if (active !== "true") throw new Error("Estimate is not highlighted on a sub-page");
  const current = await page.locator("[data-testid=nav-mod-estimate]").getAttribute("aria-current");
  if (current === "page") throw new Error("the module link is marked current on a sub-page");
  await page.locator("[data-testid=nav-row-estimate]").hover();
  await page.locator("[data-testid=nav-flyout-estimate] [data-testid=nav-page-new]").waitFor();
  const itemCurrent = await page.locator("[data-testid=nav-flyout-estimate] [data-testid=nav-page-new]").getAttribute("aria-current");
  if (itemCurrent !== "page") throw new Error("the open sub-page is not marked in the flyout");
  if (await page.locator("[data-testid=nav-chevron-material]").count()) {
    throw new Error("Purchasing has a flyout with no sub-pages");
  }

  await page.locator("[data-testid=nav-chevron-estimate]").focus();
  await page.keyboard.press("ArrowRight");
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (focused !== "nav-page-new") throw new Error(`ArrowRight focused ${focused}`);
  await page.keyboard.press("ArrowDown");
  const moved = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (moved === "nav-page-new") throw new Error("ArrowDown did not move inside the menu");
  await page.keyboard.press("Escape");
  const back = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (back !== "nav-chevron-estimate") throw new Error(`Escape returned focus to ${back}`);
  await page.keyboard.press("Enter");
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor();
  await page.keyboard.press("Escape");

  await page.evaluate(() => localStorage.setItem("crok.nav-menu-pin.v1", "0"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("[data-testid=nav-row-estimate]").hover();
  await page.locator("[data-testid=nav-flyout-estimate] [data-testid=nav-flyout-title]").waitFor({ timeout: 2_000 });
  const collapsed = await page.locator("[data-testid=nav-flyout-title]").innerText();
  if (!/estimate/i.test(collapsed)) throw new Error(`collapsed flyout title was ${collapsed}`);
  await checkUnpinnedFlyoutShift(page, base);
}

async function listedModules(page, root) {
  return page.locator(root).evaluate((el) =>
    [...el.querySelectorAll("[data-testid^=nav-mod-]")].map((node) => node.getAttribute("data-testid")),
  );
}

/** A coarse pointer uses the chevron. Hover does not open the panel. */
export async function checkFlyoutTouch(page, base) {
  const browser = page.context().browser();
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const desk = await desktop.newPage();
  let rail = [];
  let railDividers = 0;
  try {
    await desk.goto(`${base}/estimates`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await desk.locator("[data-testid=nav-rail][data-nav-ready=true] [data-testid=nav-mod-estimate]").waitFor({ timeout: 20_000 });
    rail = await listedModules(desk, "[data-testid=nav-rail]");
    railDividers = await desk.locator("[data-testid=nav-rail] [data-testid=nav-divider]").count();
  } finally {
    await desktop.close();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/estimates`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  const opener = "[aria-label='Open menu']";
  await page.locator(opener).waitFor({ timeout: 20_000, state: "visible" });
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    return !!el && Object.keys(el).some((key) => key.startsWith("__react"));
  }, opener, { timeout: 20_000 });
  await page.locator(opener).click();
  await page.locator("#nav-drawer[data-nav-ready=true] [data-testid=nav-mod-estimate]").waitFor({ timeout: 20_000 });
  const drawer = await listedModules(page, "#nav-drawer");
  if (drawer.join("|") !== rail.join("|")) {
    throw new Error(
      `phone drawer is missing modules the desktop sidebar shows\ndesktop: ${rail.join(", ")}\nphone: ${drawer.join(", ")}`,
    );
  }
  const drawerDividers = await page.locator("#nav-drawer [data-testid=nav-divider]").count();
  if (drawerDividers !== railDividers) {
    throw new Error(`phone drawer has ${drawerDividers} section dividers, desktop has ${railDividers}`);
  }
  if (await page.locator("#nav-drawer [data-testid=nav-pages]").count()) {
    throw new Error("phone menu still expands pages inline");
  }
  const row = page.locator("#nav-drawer [data-testid=nav-row-estimate]");
  await row.hover();
  await page.waitForTimeout(400);
  if (await page.locator("[data-testid=nav-flyout-estimate]").count()) {
    throw new Error("hover opened the flyout on a touch screen");
  }
  const historyBefore = await page.evaluate(() => history.length);
  await page.locator("#nav-drawer [data-testid=nav-chevron-estimate]").tap();
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ timeout: 2_000 });
  const historyOpen = await page.evaluate(() => history.length);
  if (historyOpen !== historyBefore + 1) {
    throw new Error(`Back was not armed (${historyBefore} -> ${historyOpen})`);
  }
  const covered = await page.evaluate(() => {
    const button = document.querySelector("#nav-drawer [data-testid=nav-chevron-estimate]");
    const panel = document.querySelector("[data-testid=nav-flyout-estimate]");
    if (!(button instanceof HTMLElement) || !(panel instanceof HTMLElement)) return "missing";
    const b = button.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    const overlaps = b.left < p.right && b.right > p.left && b.top < p.bottom && b.bottom > p.top;
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    const onButton = hit === button || button.contains(hit);
    return overlaps || !onButton ? `covered:${hit instanceof Element ? hit.getAttribute("data-testid") || hit.tagName : "none"}` : "clear";
  });
  if (covered !== "clear") throw new Error(`phone flyout covers the arrow (${covered})`);
  await page.locator("#nav-drawer [data-testid=nav-chevron-estimate]").tap();
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ state: "detached", timeout: 2_000 });
  await page.waitForFunction(() => !history.state?.navFlyout);
  await page.locator("#nav-drawer [data-testid=nav-chevron-estimate]").tap();
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ timeout: 2_000 });
  await page.locator("#nav-drawer p").first().tap();
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ state: "detached", timeout: 2_000 });
  await page.waitForFunction(() => !history.state?.navFlyout);
  await page.locator("#nav-drawer [data-testid=nav-chevron-estimate]").tap();
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ timeout: 2_000 });
  await page.evaluate(() => history.back());
  await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ state: "detached", timeout: 2_000 });
  if (!page.url().includes("/estimates")) throw new Error(`Back left the estimates page (${page.url()})`);
  if (!(await page.locator("#nav-drawer").isVisible())) throw new Error("Back closed the phone drawer");
  const fit = await page.evaluate(() => {
    const nav = document.querySelector("#nav-drawer nav");
    return nav ? nav.scrollHeight - nav.clientHeight : 999;
  });
  await page.locator("#nav-drawer [data-testid=nav-mod-job]").tap();
  await page.waitForURL(/\/field/, { timeout: 15_000 });
  if (fit > 80) throw new Error(`phone menu scrolls by ${fit}px`);
}

async function rowBoxes(page) {
  return page.locator("[data-testid=nav-rail]").evaluate((rail) => {
    const out = {};
    for (const el of rail.querySelectorAll("[data-testid^=nav-row-], [data-testid^=nav-mod-]")) {
      const id = el.getAttribute("data-testid");
      const r = el.getBoundingClientRect();
      out[id] = { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, h: Math.round(r.height * 10) / 10 };
    }
    return out;
  });
}

/**
 * Unpinned desktop: hovering a module opens that module's flyout.
 * The header stays a column, so row boxes do not move (zero layout shift).
 */
export async function checkUnpinnedFlyoutShift(page, base) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${base}/estimates`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.evaluate(() => localStorage.setItem("crok.nav-menu-pin.v1", "0"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("[data-testid=nav-rail][data-pinned=false][data-nav-ready=true] [data-testid=nav-mod-estimate]").waitFor({ timeout: 20_000 });
  await page.mouse.move(600, 400);
  const ids = await page.locator("[data-testid=nav-rail] [data-testid^=nav-chevron-]").evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-testid").replace("nav-chevron-", "")),
  );
  for (const need of ["estimate", "job", "account"]) {
    if (!ids.includes(need)) throw new Error(`unpinned rail is missing the ${need} arrow`);
  }
  for (const id of ids) {
    const row = page.locator(`[data-testid=nav-rail] [data-testid=nav-row-${id}]`);
    await row.scrollIntoViewIfNeeded();
    const before = await rowBoxes(page);
    await row.hover({ position: { x: 20, y: 20 } });
    const fly = page.locator(`[data-testid=nav-flyout-${id}]`);
    await fly.waitFor({ timeout: 2_000 });
    const title = (await fly.locator("[data-testid=nav-flyout-title]").innerText()).trim().toLowerCase();
    const name = (
      await page.locator(`[data-testid=nav-rail] [data-testid=nav-row-${id}] [data-nav-label]`).evaluate((el) => el.textContent || "")
    )
      .trim()
      .toLowerCase();
    if (name !== title) throw new Error(`hover on ${id} opened "${title}" for "${name}"`);
    const panels = await page.locator("[role=menu][data-testid^=nav-flyout-]").count();
    if (panels !== 1) throw new Error(`${panels} flyouts open while hovering ${id}`);
    const after = await rowBoxes(page);
    for (const key of Object.keys(before)) {
      const a = before[key];
      const b = after[key];
      if (!b) throw new Error(`${key} disappeared while hovering ${id}`);
      if (Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5 || Math.abs(a.h - b.h) > 0.5) {
        throw new Error(`zero layout shift failed for ${key} while hovering ${id}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
      }
    }
  }
}

/** A wide touch screen still gets the tap arrow. Width is not the signal. */
export async function checkFlyoutTablet(browser, base) {
  const context = await browser.newContext({
    viewport: { width: 1180, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  try {
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "hover", value: "none" },
        { name: "pointer", value: "coarse" },
      ],
    });
    await page.goto(`${base}/estimates`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.evaluate(() => localStorage.setItem("crok.nav-menu-pin.v1", "0"));
    await page.reload({ waitUntil: "domcontentloaded" });
    const media = await page.evaluate(() => ({
      hoverNone: window.matchMedia("(hover: none)").matches,
      coarse: window.matchMedia("(pointer: coarse)").matches,
      width: window.innerWidth,
    }));
    if (media.width !== 1180) throw new Error(`tablet viewport is ${media.width}px`);
    if (!media.hoverNone || !media.coarse) throw new Error(`tablet pointer was not coarse (${JSON.stringify(media)})`);
    await page.locator("[data-testid=nav-rail][data-pinned=false][data-nav-ready=true] [data-testid=nav-chevron-estimate]").waitFor({ timeout: 20_000 });
    const chevron = page.locator("[data-testid=nav-rail] [data-testid=nav-chevron-estimate]");
    if (!(await chevron.isVisible())) throw new Error("1180px touch tablet hides the sub-page arrow");
    const hit = await page.evaluate(() => {
      const button = document.querySelector("[data-testid=nav-rail] [data-testid=nav-chevron-estimate]");
      if (!(button instanceof HTMLElement)) return "missing";
      const b = button.getBoundingClientRect();
      const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      const onButton = el === button || button.contains(el);
      return onButton ? "clear" : `covered:${el instanceof Element ? el.getAttribute("data-testid") || el.className : "none"}`;
    });
    if (hit !== "clear") throw new Error(`1180px touch arrow is not tappable (${hit})`);
    await chevron.tap();
    await page.locator("[data-testid=nav-flyout-estimate]").waitFor({ timeout: 2_000 });
    const title = await page.locator("[data-testid=nav-flyout-estimate] [data-testid=nav-flyout-title]").innerText();
    if (!/estimate/i.test(title)) throw new Error(`tablet arrow opened ${title}`);
    await page.locator("[data-testid=nav-flyout-estimate] [data-testid=nav-page-new]").tap();
    await page.waitForURL(/\/new/, { timeout: 15_000 });
  } finally {
    await context.close();
  }
}

export async function runProjects(base, { screenshotDir } = {}) {
  if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const failures = [];
  try {
    for (const project of PROJECTS) {
      const context = await browser.newContext({ viewport: project.viewport });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (err) => errors.push(String(err)));
      try {
        await checkNav(page, project, base, screenshotDir
          ? (kind) => `${screenshotDir}/nav-${project.name}-${kind}.png`
          : undefined);
        if (errors.length) failures.push(`${project.name}: ${errors.join(" | ")}`);
      } catch (err) {
        if (screenshotDir) {
          await page.screenshot({ path: `${screenshotDir}/nav-${project.name}-failed.png`, fullPage: true }).catch(() => {});
        }
        failures.push(`${project.name}: ${err instanceof Error ? err.message : err}`);
      }
      await context.close();
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 844 } });
    const page = await context.newPage();
    try {
      await checkFlyout(page, base);
      await checkNoReloadAndNewEstimate(page, base);
      await checkKettleClear(page, base, 1280);
      for (const width of [1280, 1400]) await checkRailPin(page, base, width);
      await checkMenuPinOnPhone(page, base);
      for (const width of PHONE_WIDTHS) {
        await checkNarrowLayout(page, base, width);
        await checkTapTargets(page, base, width);
      }
      await checkKettleClear(page, base, 390);
      await checkPhoneTaps(browser, base);
      const touch = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      const touchPage = await touch.newPage();
      try {
        await checkFlyoutTouch(touchPage, base);
        await checkFlyoutTablet(browser, base);
      } finally {
        await touch.close();
      }
    } catch (err) {
      if (screenshotDir) {
        await page.screenshot({ path: `${screenshotDir}/selfhost-failed.png`, fullPage: true }).catch(() => {});
      }
      failures.push(`selfhost: ${err instanceof Error ? err.message : err}`);
    }
    await context.close();
  } finally {
    await browser.close();
  }
  if (failures.length) throw new Error(failures.join("\n"));
}
