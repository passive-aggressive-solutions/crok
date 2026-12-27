/**
 * The local AI transcript follows a reply, and stays put when the reader
 * has scrolled up. Playwright drives the same controller the chat mounts.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { followBehavior, isNearBottom } from "../src/lib/ai-chat-scroll.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function shotDir(name, artifacts = "/opt/cursor/artifacts") {
  return join(existsSync(artifacts) ? artifacts : tmpdir(), name);
}

const shots = shotDir("ai-chat-scroll");
const phoneShots = shotDir("ai-chat-phone-height");

test("screenshots fall back to a temp dir when the artifacts folder is missing", () => {
  const absent = join(tmpdir(), `crok-absent-artifacts-${process.pid}`);
  assert.equal(existsSync(absent), false);
  assert.equal(shotDir("ai-chat-scroll", absent), join(tmpdir(), "ai-chat-scroll"));
  assert.equal(shotDir("ai-chat-phone-height", absent), join(tmpdir(), "ai-chat-phone-height"));
  if (existsSync("/opt/cursor/artifacts")) {
    assert.equal(shots, "/opt/cursor/artifacts/ai-chat-scroll");
    assert.equal(phoneShots, "/opt/cursor/artifacts/ai-chat-phone-height");
  } else {
    assert.equal(shots, join(tmpdir(), "ai-chat-scroll"));
    assert.equal(phoneShots, join(tmpdir(), "ai-chat-phone-height"));
  }
});

test("stream growth scrolls instantly, and a send eases unless motion is reduced", () => {
  assert.equal(followBehavior(false, "open"), "auto");
  assert.equal(followBehavior(false, "stream"), "auto");
  assert.equal(followBehavior(false, "media"), "auto");
  assert.equal(followBehavior(false, "send"), "smooth");
  assert.equal(followBehavior(true, "send"), "auto");
  assert.equal(isNearBottom({ scrollHeight: 400, scrollTop: 260, clientHeight: 120 }), true);
  assert.equal(isNearBottom({ scrollHeight: 800, scrollTop: 0, clientHeight: 200 }), false);
});

test("the chat mounts the follow controller and names the jump button", () => {
  const ui = readFileSync(join(root, "src/components/local-ai-desk.tsx"), "utf8");
  assert.match(ui, /attachChatFollow/);
  assert.match(ui, /data-testid="ai-log"/);
  assert.match(ui, /data-testid="ai-jump"/);
  assert.match(ui, /Jump to latest/);
  assert.match(ui, /data-chat-follow-content/);
  assert.match(ui, /followRef\.current\?\.pin\("send"\)/);
  assert.match(ui, /nudge\("media"\)/);
  assert.match(ui, /safe-area-inset-bottom/);
  assert.match(ui, /ai-log-frame/);
  assert.match(ui, /sizePhoneLog/);
  assert.match(ui, /frameRef/);
  const scroll = readFileSync(join(root, "src/lib/ai-chat-scroll.js"), "utf8");
  assert.match(scroll, /prefers-reduced-motion/);
  assert.match(scroll, /visualViewport/);
  assert.match(scroll, /export function sizePhoneLog/);
  const css = readFileSync(join(root, "src/styles.css"), "utf8");
  assert.match(css, /html\[data-crok-helper\] \.crok-shell[\s\S]*?height:\s*auto/);
  assert.match(css, /\.ai-log-frame\s*\{[^}]*flex:\s*none/);
  assert.match(css, /\.ai-log-frame\s*\{[^}]*100dvh/);
});

function chromePath() {
  const candidates = [process.env.CHROME_PATH, "/opt/google/chrome/chrome", "/usr/bin/google-chrome"].filter(Boolean);
  return candidates.find((path) => existsSync(path)) ?? "";
}

function pageHtml() {
  const lines = Array.from({ length: 24 }, (_, i) => `<p>Earlier note ${i + 1}. The yard gate hinge is torqued and logged.</p>`).join("");
  return `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html, body { margin: 0; height: 100%; }
  body { font: 15px/1.4 sans-serif; }
  [data-shell] { height: 100dvh; display: flex; flex-direction: column; }
  [data-frame] { position: relative; flex: 1; min-height: 0; }
  [data-testid="ai-log"] { position: absolute; inset: 0; overflow: auto; }
  [data-chat-follow-content] p { margin: 0 0 12px; }
  [data-testid="ai-jump"] {
    position: absolute; bottom: 8px; left: 50%; transform: translateX(-50%);
    height: 44px; padding: 0 12px; border-radius: 999px;
  }
  form { flex: none; padding: 8px; padding-bottom: max(8px, env(safe-area-inset-bottom)); }
</style>
<div data-shell>
  <div data-frame>
    <div data-testid="ai-log">
      <div data-chat-follow-content>
        ${lines}
        <p data-testid="ai-speed">42.0 tok/s · 12 tokens · 0.3 s</p>
        <p data-testid="ai-gpu-wait">GPU busy making an image, about 17 s</p>
        <div data-testid="ai-log-end"></div>
      </div>
    </div>
    <button type="button" data-testid="ai-jump">Jump to latest</button>
  </div>
  <form><button type="button">Send</button></form>
</div>`;
}

/**
 * @param {import("playwright").Page} page
 */
async function settle(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
      }),
  );
}

async function waitAtEnd(page) {
  await page.waitForFunction(() => {
    const scroller = document.querySelector("[data-testid=ai-log]");
    const end = document.querySelector("[data-testid=ai-log-end]");
    if (!(scroller instanceof HTMLElement) || !(end instanceof HTMLElement)) return false;
    const box = scroller.getBoundingClientRect();
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 48;
  });
}

async function hold(page) {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
}

/**
 * @param {import("playwright").Page} page
 */
async function view(page) {
  return page.evaluate(() => {
    const scroller = document.querySelector("[data-testid=ai-log]");
    const end = document.querySelector("[data-testid=ai-log-end]");
    const speed = document.querySelector("[data-testid=ai-speed]");
    const wait = document.querySelector("[data-testid=ai-gpu-wait]");
    const jump = document.querySelector("[data-testid=ai-jump]");
    if (!(scroller instanceof HTMLElement) || !(end instanceof HTMLElement) || !(jump instanceof HTMLButtonElement)) {
      throw new Error("missing chat log");
    }
    const box = scroller.getBoundingClientRect();
    const seen = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const r = el.getBoundingClientRect();
      return r.bottom <= box.bottom + 8 && r.top < box.bottom && r.bottom > box.top;
    };
    const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    return {
      top: scroller.scrollTop,
      gap,
      end: gap <= 48,
      speed: seen(speed),
      wait: seen(wait),
      jump: !jump.hidden,
    };
  });
}

/**
 * @param {import("playwright").Page} page
 * @param {string} text
 */
async function appendLine(page, text) {
  await page.evaluate((line) => {
    const content = document.querySelector("[data-chat-follow-content]");
    const end = document.querySelector("[data-testid=ai-log-end]");
    const p = document.createElement("p");
    p.textContent = line;
    content?.insertBefore(p, end);
    const speed = document.querySelector("[data-testid=ai-speed]");
    if (speed) speed.textContent = `${20 + line.length}.0 tok/s · ${line.length} tokens · 1.0 s`;
  }, text);
  await settle(page);
}

/**
 * @param {import("playwright").Page} page
 */
async function readEarlier(page) {
  await page.evaluate(() => {
    const scroller = document.querySelector("[data-testid=ai-log]");
    if (!(scroller instanceof HTMLElement)) return;
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -140, bubbles: true }));
    scroller.scrollTop = 0;
  });
  await settle(page);
}

const svg = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="320"><rect width="120" height="320" fill="#3d5a80"/></svg>',
)}`;

/**
 * @param {import("playwright").Page} page
 */
function addImage(page) {
  return page.evaluate((src) => {
    const content = document.querySelector("[data-chat-follow-content]");
    const anchor = document.querySelector("[data-testid=ai-speed]");
    const img = document.createElement("img");
    img.alt = "generated plate";
    img.dataset.testid = "ai-chat-image";
    img.style.display = "block";
    img.style.width = "120px";
    img.style.height = "auto";
    return new Promise((resolve) => {
      img.onload = () => {
        const follow = window.follow;
        follow?.nudge("media");
        requestAnimationFrame(() => resolve(img.getBoundingClientRect().height));
      };
      img.src = src;
      content?.insertBefore(img, anchor);
    });
  }, svg);
}

test("follows a stream, stays put while reading, and jumps back after an image", async (t) => {
  const chrome = chromePath();
  if (!chrome) {
    t.skip("system Chrome is not installed");
    return;
  }
  mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: process.env.AI_SCROLL_HEADED !== "1",
    slowMo: process.env.AI_SCROLL_HEADED === "1" ? 60 : 0,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    for (const viewport of [
      { name: "desktop", width: 1280, height: 800 },
      { name: "phone", width: 390, height: 844 },
    ]) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      await page.setContent(pageHtml(), { waitUntil: "domcontentloaded" });
      await page.addScriptTag({ path: join(root, "src/lib/ai-chat-scroll.js"), type: "module" });
      await page.waitForFunction(() => typeof window.AiChatScroll?.attachChatFollow === "function");
      await page.evaluate(() => {
        const scroller = document.querySelector("[data-testid=ai-log]");
        const jump = document.querySelector("[data-testid=ai-jump]");
        if (!(scroller instanceof HTMLElement) || !(jump instanceof HTMLButtonElement)) throw new Error("log missing");
        window.follow = window.AiChatScroll.attachChatFollow({ scroller, jump });
      });
      await waitAtEnd(page);
      const opened = await view(page);
      assert.equal(opened.end, true, `${viewport.name} did not open on the newest line`);
      assert.equal(opened.speed, true, `${viewport.name} hid the tok/s line`);
      assert.equal(opened.wait, true, `${viewport.name} hid the GPU notice`);
      assert.equal(opened.jump, false, `${viewport.name} showed Jump while already latest`);
      await page.screenshot({ path: join(shots, `${viewport.name}-opened.png`) });

      for (let i = 0; i < 8; i++) await appendLine(page, `Streaming token ${i} keeps the reply in view as the model writes.`);
      await waitAtEnd(page);
      const streaming = await view(page);
      assert.equal(streaming.end, true, `${viewport.name} left the stream`);
      assert.equal(streaming.speed, true, `${viewport.name} lost the tok/s line during the stream`);
      assert.equal(streaming.wait, true, `${viewport.name} lost the GPU notice during the stream`);
      assert.equal(streaming.jump, false, `${viewport.name} offered Jump while following`);
      await page.screenshot({ path: join(shots, `${viewport.name}-streaming.png`) });

      await readEarlier(page);
      const parked = await view(page);
      assert.ok(parked.top < 30, `${viewport.name} did not stay on the earlier notes`);
      assert.equal(parked.jump, true, `${viewport.name} hid Jump to latest`);
      const parkedTop = parked.top;
      await appendLine(page, "This later sentence must not pull the reader down.");
      await page.evaluate(() => {
        const wait = document.querySelector("[data-testid=ai-gpu-wait]");
        if (wait) wait.textContent = "GPU busy making an image, about 21 s";
      });
      await hold(page);
      const held = await view(page);
      assert.ok(held.top < parkedTop + 30, `${viewport.name} yanked the reader down`);
      assert.equal(held.jump, true, `${viewport.name} hid Jump after more tokens`);
      assert.equal(held.end, false, `${viewport.name} showed the newest line while reading earlier`);
      await page.screenshot({ path: join(shots, `${viewport.name}-reading.png`) });

      await page.locator("[data-testid=ai-jump]").click();
      await waitAtEnd(page);
      const jumped = await view(page);
      assert.equal(jumped.end, true, `${viewport.name} Jump did not reach the latest line`);
      assert.equal(jumped.jump, false, `${viewport.name} left Jump showing at the bottom`);
      await appendLine(page, "Following resumes once the reader is back at the bottom.");
      await waitAtEnd(page);
      const resumed = await view(page);
      assert.equal(resumed.end, true, `${viewport.name} stopped following after Jump`);
      await page.screenshot({ path: join(shots, `${viewport.name}-jumped.png`) });

      await readEarlier(page);
      const beforeImage = (await view(page)).top;
      await addImage(page);
      await hold(page);
      const ignored = await view(page);
      assert.ok(ignored.top < beforeImage + 30, `${viewport.name} scrolled when an image loaded while reading`);
      assert.equal(ignored.jump, true, `${viewport.name} hid Jump after the image`);

      await page.locator("[data-testid=ai-jump]").click();
      await waitAtEnd(page);
      await addImage(page);
      await waitAtEnd(page);
      const shown = await view(page);
      assert.equal(shown.end, true, `${viewport.name} did not follow the image`);
      assert.equal(shown.speed, true, `${viewport.name} hid the tok/s line after the image`);
      await page.screenshot({ path: join(shots, `${viewport.name}-image.png`) });

      await page.evaluate(() => {
        const shell = document.querySelector("[data-shell]");
        if (shell instanceof HTMLElement) shell.style.height = "520px";
      });
      await waitAtEnd(page);
      const toolbar = await view(page);
      assert.equal(toolbar.end, true, `${viewport.name} lost the latest line when the viewport shrank`);
      await page.screenshot({ path: join(shots, `${viewport.name}-toolbar.png`) });

      await page.evaluate(() => {
        const scroller = document.querySelector("[data-testid=ai-log]");
        if (!(scroller instanceof HTMLElement)) return;
        const orig = scroller.scrollTo.bind(scroller);
        window.behaviors = [];
        scroller.scrollTo = (opts) => {
          if (opts && typeof opts === "object" && "behavior" in opts) window.behaviors.push(opts.behavior);
          return orig(opts);
        };
      });
      await readEarlier(page);
      await page.evaluate(() => {
        window.behaviors = [];
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.locator("[data-testid=ai-jump]").click();
      await settle(page);
      const reduced = await page.evaluate(() => window.behaviors);
      assert.ok(reduced.includes("auto"), `${viewport.name} reduced motion still eased (${reduced.join(",")})`);
      assert.equal(reduced.includes("smooth"), false, `${viewport.name} reduced motion used smooth`);

      await page.emulateMedia({ reducedMotion: "no-preference" });
      await readEarlier(page);
      await page.evaluate(() => {
        window.behaviors = [];
      });
      await page.locator("[data-testid=ai-jump]").click();
      await settle(page);
      const eased = await page.evaluate(() => window.behaviors);
      assert.ok(eased.includes("smooth"), `${viewport.name} Jump did not ease (${eased.join(",")})`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

function phoneLayoutCss() {
  const css = readFileSync(join(root, "src/styles.css"), "utf8");
  const helper = css.match(/html\[data-crok-helper\] \.crok-shell,[\s\S]*?overflow:\s*visible;\s*\}/);
  const frame = css.match(/\.ai-log-frame\s*\{[\s\S]*?\}/);
  assert.ok(helper, "phone helper shell rule missing");
  assert.ok(frame, "ai-log-frame rule missing");
  return `@media (max-width: 767px) {\n${helper[0]}\n${frame[0]}\n}`;
}

/**
 * A short copy of the local AI shell. The kettle rule and the log frame
 * come from styles.css, so a phone with the helper on still collapses the
 * absolute list unless that frame has a definite height.
 * @param {boolean} helper
 */
function shellHtml(helper) {
  const lines = Array.from({ length: 18 }, (_, i) => `<p class="msg">Earlier note ${i + 1}. The yard gate hinge was checked and logged.</p>`).join("");
  return `<!doctype html>
<html ${helper ? 'data-crok-helper="noob"' : ""}>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --app-header: 56px; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #0c0e11; color: #ececea; font: 15px/1.4 "IBM Plex Sans", sans-serif; }
  .h-dvh { height: 100dvh; }
  .overflow-hidden { overflow: hidden; }
  .flex { display: flex; }
  .flex-col { flex-direction: column; }
  .flex-1 { flex: 1 1 0%; }
  .min-h-0 { min-height: 0; }
  .shrink-0 { flex-shrink: 0; }
  .relative { position: relative; }
  .absolute { position: absolute; }
  .inset-0 { inset: 0; }
  .overflow-y-auto { overflow-y: auto; }
  header { height: var(--app-header); background: #15181d; display: flex; align-items: center; padding: 0 12px; }
  main.app-main-fill { padding: 8px 12px; }
  .title { height: 64px; }
  .tabs { height: 44px; margin-top: 8px; }
  .threads { height: 44px; }
  .pane { margin-top: 8px; gap: 8px; }
  .model { height: 44px; margin-bottom: 8px; }
  .msg { margin: 0 0 10px; padding: 8px 10px; background: #1c2128; border-radius: 8px; }
  [data-testid="ai-last"] { background: #243044; }
  [data-testid="ai-speed"] { color: #8b9198; font-size: 12px; }
  [data-help="ai-composer"] { margin-top: 8px; height: 128px; background: #15181d; border: 1px solid #2a3038; border-radius: 8px; padding: 8px; }
  footer { height: 40px; color: #6a7178; font-size: 11px; display: flex; align-items: center; justify-content: flex-end; padding: 0 12px; }
  .crok-corner { height: 72px; margin: 12px; color: #8b9198; }
  [data-testid="ai-jump"] { position: absolute; bottom: 8px; left: 50%; transform: translateX(-50%); height: 44px; }
  ${phoneLayoutCss()}
</style>
<body>
<div class="crok-shell grid h-dvh overflow-hidden" style="display:grid;grid-template-rows:1fr;grid-template-columns:minmax(0,1fr)">
  <div class="crok-column flex min-h-0 flex-col">
    <header>CROK</header>
    <main class="app-main-fill flex min-h-0 flex-1 flex-col overflow-hidden">
      <div class="flex min-h-0 flex-1 flex-col" data-testid="local-ai">
        <div class="title shrink-0"><strong>Local AI</strong><br><span style="color:#8b9198;font-size:12px">Only you can read your chats. They stay on the shop server.</span></div>
        <div class="tabs shrink-0">Chat</div>
        <div class="pane flex min-h-0 flex-1 flex-col">
          <div class="threads shrink-0">New chat</div>
          <div class="flex min-h-0 min-w-0 flex-1 flex-col">
            <div class="model shrink-0">Model</div>
            <div class="ai-log-frame relative min-h-0 flex-1">
              <div data-testid="ai-log" class="absolute inset-0 overflow-y-auto" style="overflow-anchor:none">
                <div data-chat-follow-content>
                  ${lines}
                  <p class="msg" data-testid="ai-last">Last message: the yard gate hinge is torqued to 40 ft-lb.</p>
                  <p data-testid="ai-speed">42.0 tok/s · 18 tokens · 0.4 s</p>
                  <div data-testid="ai-log-end"></div>
                </div>
              </div>
              <button type="button" data-testid="ai-jump" hidden>Jump to latest</button>
            </div>
            <form data-help="ai-composer" class="shrink-0">Message the local model</form>
          </div>
        </div>
      </div>
    </main>
    <footer>S-790 /apps/local-ai</footer>
    ${helper ? '<div class="crok-corner">kettle</div>' : ""}
  </div>
</div>
</body>
</html>`;
}

/**
 * @param {import("playwright").Page} page
 */
function layoutBox(page) {
  return page.evaluate(() => {
    const scroller = document.querySelector("[data-testid=ai-log]");
    const last = document.querySelector("[data-testid=ai-last]");
    const speed = document.querySelector("[data-testid=ai-speed]");
    const form = document.querySelector("[data-help=ai-composer]");
    const footer = document.querySelector("footer");
    const shell = document.querySelector(".crok-shell");
    const frame = document.querySelector(".ai-log-frame");
    if (!(scroller instanceof HTMLElement) || !(last instanceof HTMLElement) || !(form instanceof HTMLElement) || !(shell instanceof HTMLElement)) {
      throw new Error("missing phone shell");
    }
    const box = scroller.getBoundingClientRect();
    const lastBox = last.getBoundingClientRect();
    const speedBox = speed instanceof HTMLElement ? speed.getBoundingClientRect() : null;
    const formBox = form.getBoundingClientRect();
    const viewH = window.innerHeight;
    const locked = getComputedStyle(shell).overflowY === "hidden";
    const seen = (r) => Boolean(r && r.height > 0 && r.top < box.bottom && r.bottom > box.top && r.bottom <= box.bottom + 8 && r.top < viewH && r.bottom > 0);
    const onScreen = Math.min(box.bottom, viewH) - Math.max(box.top, 0);
    const footerBox = footer instanceof HTMLElement ? footer.getBoundingClientRect() : null;
    return {
      logHeight: box.height,
      onScreen,
      last: seen(lastBox),
      speed: seen(speedBox),
      composer: formBox.height > 0 && formBox.bottom <= viewH + 2 && formBox.top < viewH && formBox.top >= -1,
      footer: !locked || (footerBox ? footerBox.bottom <= viewH + 2 : true),
      inline: frame instanceof HTMLElement ? frame.style.height : "",
      flex: frame instanceof HTMLElement ? frame.style.flex : "",
    };
  });
}

test("the message list has height on a phone, with the kettle helper on or off", async (t) => {
  const chrome = chromePath();
  if (!chrome) {
    t.skip("system Chrome is not installed");
    return;
  }
  mkdirSync(phoneShots, { recursive: true });
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const cases = [
      { name: "phone-390-helper-on", width: 390, height: 844, helper: true, phone: true },
      { name: "phone-390-helper-off", width: 390, height: 844, helper: false, phone: true },
      { name: "phone-360-helper-on", width: 360, height: 780, helper: true, phone: true },
      { name: "phone-360-helper-off", width: 360, height: 780, helper: false, phone: true },
      { name: "desktop-helper-off", width: 1280, height: 800, helper: false, phone: false },
      { name: "desktop-helper-on", width: 1280, height: 800, helper: true, phone: false },
    ];
    for (const spec of cases) {
      const page = await browser.newPage({ viewport: { width: spec.width, height: spec.height } });
      await page.setContent(shellHtml(spec.helper), { waitUntil: "domcontentloaded" });
      const cssOnly = await layoutBox(page);
      assert.ok(cssOnly.logHeight > 100, `${spec.name} list height was ${cssOnly.logHeight} before measuring`);
      if (spec.helper && spec.phone) {
        const collapsed = await page.evaluate(() => {
          const frame = document.querySelector(".ai-log-frame");
          if (!(frame instanceof HTMLElement)) throw new Error("frame missing");
          frame.classList.remove("ai-log-frame");
          frame.style.height = "";
          frame.style.flex = "";
          frame.style.minHeight = "";
          const h = document.querySelector("[data-testid=ai-log]")?.getBoundingClientRect().height ?? -1;
          frame.classList.add("ai-log-frame");
          return h;
        });
        assert.ok(collapsed < 1, `${spec.name} absolute list did not collapse in the auto-height shell (h=${collapsed})`);
      }
      await page.addScriptTag({ path: join(root, "src/lib/ai-chat-scroll.js"), type: "module" });
      await page.waitForFunction(() => typeof window.AiChatScroll?.sizePhoneLog === "function");
      await page.evaluate(() => {
        const frame = document.querySelector(".ai-log-frame");
        const scroller = document.querySelector("[data-testid=ai-log]");
        const jump = document.querySelector("[data-testid=ai-jump]");
        if (!(frame instanceof HTMLElement) || !(scroller instanceof HTMLElement) || !(jump instanceof HTMLButtonElement)) throw new Error("log missing");
        const first = window.AiChatScroll.sizePhoneLog(frame);
        const second = window.AiChatScroll.sizePhoneLog(frame);
        if (Math.abs(first - second) > 1) throw new Error(`phone log height oscillated ${first} then ${second}`);
        window.follow = window.AiChatScroll.attachChatFollow({ scroller, jump });
      });
      await waitAtEnd(page);
      const fitted = await layoutBox(page);
      assert.ok(fitted.logHeight > 100, `${spec.name} list height was ${fitted.logHeight}`);
      assert.ok(fitted.onScreen > 100, `${spec.name} list is off screen (${fitted.onScreen})`);
      assert.equal(fitted.last, true, `${spec.name} hid the last message`);
      assert.equal(fitted.speed, true, `${spec.name} hid the tok/s line`);
      assert.equal(fitted.composer, true, `${spec.name} hid the composer`);
      assert.equal(fitted.footer, true, `${spec.name} clipped the footer`);
      if (spec.phone) {
        assert.match(fitted.inline, /px$/, `${spec.name} did not set a phone height`);
        assert.match(fitted.flex, /^(?:none|0 0 auto)$/, `${spec.name} flex was ${fitted.flex}`);
      } else {
        assert.equal(fitted.inline, "", `${spec.name} left a phone height on the desktop log`);
      }
      await page.screenshot({ path: join(phoneShots, `${spec.name}.png`) });

      await readEarlier(page);
      const reading = await view(page);
      assert.equal(reading.jump, true, `${spec.name} hid Jump to latest`);
      assert.equal(reading.end, false, `${spec.name} stayed pinned after scrolling up`);
      await page.locator("[data-testid=ai-jump]").click();
      await page.waitForFunction(() => {
        const scroller = document.querySelector("[data-testid=ai-log]");
        if (!(scroller instanceof HTMLElement)) return false;
        return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
      });
      const jumped = await layoutBox(page);
      assert.equal(jumped.last, true, `${spec.name} Jump hid the last message`);
      assert.equal(jumped.speed, true, `${spec.name} Jump hid the tok/s line`);
      await appendLine(page, "Streaming token stays at the bottom of the phone log.");
      await page.waitForFunction(() => {
        const scroller = document.querySelector("[data-testid=ai-log]");
        if (!(scroller instanceof HTMLElement)) return false;
        return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
      });
      const streamed = await layoutBox(page);
      assert.equal(streamed.last, true, `${spec.name} left the stream`);
      assert.equal(streamed.speed, true, `${spec.name} lost the tok/s line during the stream`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
