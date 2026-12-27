import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CODES } from "./industry-seeds-core.ts";
import {
  DEFAULT_TAX_PERCENT,
  DEMO_INDUSTRIES,
  DEMO_SIGNUP_HREF,
  demoIndustryHref,
  FEATURED_MODULE_IDS,
  MARKETING_THEME_KEY,
} from "./marketing-demo.ts";
import { publicModules } from "./marketing-modules.ts";

const root = join(import.meta.dirname, "..", "..");
const require = createRequire(import.meta.url);

type LandingModule = {
  CrokXLanding: (props: { search?: string }) => ReactElement;
};

let landing: LandingModule;
let bundleDir = "";

async function loadLanding() {
  const rolldownPath = require.resolve("rolldown");
  const rolldownMod = (await import(pathToFileURL(rolldownPath).href)) as {
    rolldown: (options: Record<string, unknown>) => Promise<{
      write: (options: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, "mkt-"));
  const bundle = await rolldownMod.rolldown({
    cwd: root,
    input: join(root, "src/components/crok-x-landing.tsx"),
    external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    resolve: { alias: { "@": join(root, "src") } },
    plugins: [
      {
        name: "stub-industry-demo-server",
        resolveId(id: string) {
          if (id === "@/lib/industry-demo" || id.endsWith("/industry-demo.ts"))
            return "\0industry-demo-stub";
          return null;
        },
        load(id: string) {
          if (id !== "\0industry-demo-stub") return null;
          return "export function startIndustryDemo(){ return Promise.resolve({ ok: false, error: 'stub' }); }\nexport function getIndustryDemoCaptcha(){ return Promise.resolve({ siteKey: null }); }\n";
        },
      },
    ],
  });
  try {
    await bundle.write({ dir: bundleDir, format: "esm", entryFileNames: "landing.mjs" });
  } finally {
    await bundle.close();
  }
  landing = (await import(pathToFileURL(join(bundleDir, "landing.mjs")).href)) as LandingModule;
}

function html(props: { search?: string } = {}) {
  return renderToString(createElement(landing.CrokXLanding, props));
}

describe("demo industry links", () => {
  it("leads with Industrial Controls and the built-in industry set", () => {
    assert.equal(DEMO_INDUSTRIES[0], "Industrial Controls");
    assert.deepEqual(new Set(DEMO_INDUSTRIES), new Set(Object.keys(DEFAULT_CODES)));
    assert.equal(DEMO_INDUSTRIES.length, Object.keys(DEFAULT_CODES).length);
  });

  it("links a same-origin signup route and drops anything off-site", () => {
    assert.equal(demoIndustryHref(null, "Electrical"), null);
    assert.equal(demoIndustryHref("https://evil.example/demo", "Electrical"), null);
    assert.equal(demoIndustryHref("//evil.example", "Electrical"), null);
    assert.equal(
      demoIndustryHref("/demo", "Industrial Controls"),
      "/demo?industry=Industrial+Controls",
    );
    assert.equal(demoIndustryHref("/demo?from=home", "HVAC"), "/demo?from=home&industry=HVAC");
  });

  it("uses the real default tax percent", () => {
    const prefs = readFileSync(join(root, "src/lib/print-prefs.ts"), "utf8");
    assert.match(prefs, /taxPct:\s*0\.0825/);
    assert.equal(DEFAULT_TAX_PERCENT, 8.25);
  });
});

describe("signed-out marketing page", () => {
  before(async () => {
    await loadLanding();
  });

  after(() => {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  });

  it("renders the public page with sign-in and careers, and no tracking", () => {
    const page = html();
    assert.match(page, /data-testid="marketing-home"/);
    assert.match(page, /href="\/login"/);
    const nav = /aria-label="Page"[\s\S]*?<\/nav>/.exec(page);
    assert.ok(nav, "page nav");
    assert.deepEqual(
      [...nav[0].matchAll(/href="([^"]+)"/g)].map((hit) => hit[1]),
      ["/hardware", "#modules", "#demo", "#how", "https://careers.crok.us.com"],
    );
    assert.match(
      nav[0],
      /Hardware requirements[\s\S]*Modules[\s\S]*Try a demo[\s\S]*How it runs[\s\S]*Careers/,
    );
    assert.match(page, /https:\/\/careers\.crok\.us\.com/);
    assert.match(page, /Sign in/);
    assert.match(page, /Coming soon/);
    assert.match(page, /Accept opens the job/);
    assert.match(page, /shop server/);
    assert.match(page, /run clients\. any os\. browser only\./);
    assert.match(page, /aria-label="CROK"/);
    assert.match(page, /class="mkt-mark-word"/);
    assert.match(page, /class="mkt-mark-pot"/);
    assert.match(page, new RegExp(MARKETING_THEME_KEY));
    assert.match(page, /prefers-reduced-motion|mkt-anim/);
    const live = publicModules().filter((mod) => mod.statusLabel === "Live").length;
    assert.match(page, new RegExp(`data-testid="stat-live"[^>]*>\\s*${live}\\s*<`));
    assert.match(page, /data-testid="stat-tax"[^>]*>\s*8\.25\s*</);
    // The signed-out hero carries no application notice.
    assert.equal(page.includes(["patent", "notice"].join("-")), false);
    assert.equal(new RegExp(["patent", "pending"].join(" "), "i").test(page), false);
    assert.match(page, /data-testid="stat-steps"[^>]*>\s*2\s*</);
    assert.match(page, /data-testid="stat-layers"[^>]*>\s*4\s*</);
    for (const title of [
      "Estimating",
      "Jobs",
      "Purchasing",
      "Recruit",
      "Sandbox",
      "Chat",
      "Reports",
    ]) {
      assert.match(page, new RegExp(title));
    }
    for (const id of FEATURED_MODULE_IDS) assert.match(page, new RegExp(`data-module="${id}"`));
    assert.match(page, /data-testid="demo-signup"/);
    assert.match(page, />Industrial Controls</);
    assert.match(page, /Email me a confirmation/);
    assert.equal(DEMO_INDUSTRIES[0], "Industrial Controls");
    assert.equal(DEMO_SIGNUP_HREF, null);
    assert.doesNotMatch(
      page,
      /BOSS|Get started|gtag|google-analytics|googletagmanager|plausible|segment\.com/i,
    );
    assert.doesNotMatch(page, /href="\/me"|href="\/estimates"|href="\/field"|href="\/purchasing"/);
  });

  it("shows the Coming Soon Halo blurb with a local image and the official link", () => {
    const page = html();
    const start = page.indexOf('data-testid="halo-coming-soon"');
    assert.ok(start >= 0, "halo blurb");
    const card = page.slice(start, page.indexOf("</article>", start));
    assert.match(card, /Coming Soon — Built on Halo/);
    assert.match(card, /built on Brilliant Labs Halo\s+open-source smart glasses/);
    assert.match(card, /Q2 2027/);
    assert.match(
      card,
      /<img[^>]*src="\/marketing\/brilliant-labs-halo\.webp"[^>]*alt="Brilliant Labs Halo smart glasses"/,
    );
    assert.match(
      card,
      /<a[^>]*href="https:\/\/brilliant\.xyz\/products\/halo"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
    );
    assert.doesNotMatch(card, /partner|endorse/i);
    assert.ok(existsSync(join(root, "public/marketing/brilliant-labs-halo.webp")));
    assert.doesNotMatch(page, /brilliant\.xyz\/cdn|cdn\.shopify/);
  });

  it("keeps a return path on sign-in", () => {
    assert.match(html({ search: "?next=/reports" }), /href="\/login\?next=%2Freports"/);
  });

  it("turns motion down for reduced-motion viewers", () => {
    const css = readFileSync(join(root, "src/components/marketing-home.css"), "utf8");
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(css, /\.mkt-anim \{\s*animation: none !important;/);
    assert.match(css, /scroll-behavior: auto/);
    assert.match(css, /scroll-behavior: smooth/);
    const route = readFileSync(join(root, "src/routes/index.tsx"), "utf8");
    assert.match(route, /marketing-home\.css/);
    assert.match(route, /CrokXLanding/);
    assert.match(route, /if \(!context\.sessionUser\) return/);
    assert.doesNotMatch(route, /AppShell/);
  });
});

function jpegSize(buf: Buffer): { width: number; height: number } {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("link preview is not a jpeg");
  let i = 2;
  while (i + 8 < buf.length) {
    if (buf[i] !== 0xff) break;
    while (buf[i] === 0xff) i += 1;
    const marker = buf[i];
    i += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    const len = buf.readUInt16BE(i);
    const sof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (sof) return { height: buf.readUInt16BE(i + 3), width: buf.readUInt16BE(i + 5) };
    i += len;
  }
  throw new Error("link preview jpeg has no size");
}

describe("link preview", () => {
  it("ships one 1200x630 CROK card and no second social image", () => {
    const jpg = readFileSync(join(root, "public/og.jpg"));
    assert.deepEqual(jpegSize(jpg), { width: 1200, height: 630 });
    assert.ok(jpg.length < 600 * 1024);
    assert.equal(existsSync(join(root, "public/og.png")), false);
    assert.equal(existsSync(join(root, "public/twitter.jpg")), false);
    assert.equal(existsSync(join(root, "public/x-banner.jpg")), false);
    const site = JSON.parse(readFileSync(join(root, "src/lib/og/site.json"), "utf8")) as {
      title: string;
      description: string;
    };
    assert.equal(site.title, "CROK");
    assert.match(site.description, /Company Repository of Knowledge/);
    assert.doesNotMatch(`${site.title}\n${site.description}`, /BOSS/i);
  });
});

describe("app routes still require sign-in", () => {
  it("leaves the marketing page as the public exception and gates the desks", () => {
    const crawl = readFileSync(join(root, "src/lib/auth/auth-crawl.test.ts"), "utf8");
    const block = /export const PUBLIC_PAGES = new Set\(\[([\s\S]*?)\]\)/.exec(crawl);
    assert.ok(block, "PUBLIC_PAGES");
    const pages = block[1];
    assert.match(pages, /src\/routes\/index\.tsx/);
    for (const closed of [
      "field.index.tsx",
      "estimates.tsx",
      "me.index.tsx",
      "purchasing.tsx",
      "reports.tsx",
      "storage.tsx",
      "chat.tsx",
      "recruit.tsx",
    ]) {
      assert.doesNotMatch(pages, new RegExp(closed));
    }
    const gated = [
      "src/routes/me.index.tsx",
      "src/routes/field.index.tsx",
      "src/routes/estimates.tsx",
      "src/routes/purchasing.tsx",
      "src/routes/reports.tsx",
      "src/routes/storage.tsx",
      "src/routes/chat.tsx",
      "src/routes/recruit.tsx",
      "src/routes/jobs.index.tsx",
      "src/components/time-sheet.tsx",
    ];
    for (const rel of gated) {
      assert.match(readFileSync(join(root, rel), "utf8"), /AppShell/, rel);
    }
  });
});
