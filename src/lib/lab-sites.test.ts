import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import {
  LAB_SITES_PATH,
  LAB_SPEED_NOTE,
  LAB_VARIANTS,
  LAB_NORTHLINE_SWITCH,
  isLabSitesOwner,
  labKeyFromBundlePath,
  labEggTargetFor,
  labFileKey,
  labRestFromPath,
  labGalleryRewrite,

  serveLabSite,
  type LabFiles,
} from "./lab-sites-core.ts";
import { EGG_TIMING, pushEggClick } from "./lab-egg-core.ts";

process.env.CROK_ADMIN_EMAIL = "owner@example.com";
const OWNER_EMAIL = "owner@example.com";

const root = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

/** Served key ("concept/img/a.webp") to the file on disk ("concept/img/a.webp.b64"). */
const diskPath: Record<string, string> = {};

/** The real bundled sites, read from disk the way the build inlines them (photos as base64 text, keyed without .b64). */
function diskFiles(): LabFiles {
  const files: LabFiles = {};
  for (const v of LAB_VARIANTS) {
    const walk = (dir: string) => {
      for (const e of readdirSync(join(root, "lab-sites", dir), { withFileTypes: true })) {
        const rel = dir + "/" + e.name;
        if (e.isDirectory()) walk(rel);
        else {
          const key = labKeyFromBundlePath("/lab-sites/" + rel);
          diskPath[key] = rel;
          files[key] = async () => readFileSync(join(root, "lab-sites", rel), "utf8");
        }
      }
    };
    walk(v.id);
  }
  return files;
}

/** HTML page counts per site. */
const PAGES: Record<string, number> = { sample: 13, preview: 13, "concept": 19 };

const FAKE: LabFiles = {
  "sample/index.html": async () => "<html>sample home</html>",
  "preview/index.html": async () => "<html>preview home</html>",
  "preview/about/index.html": async () => "<html>preview about</html>",
  "sample/_astro/site.css": async () => "body{}",
};

describe("lab sites: owner gate", () => {
  it("the owner gets 200", async () => {
    const r = await serveLabSite({ email: OWNER_EMAIL, rest: "sample/", files: FAKE });
    assert.equal(r.status, 200);
    assert.equal(r.body, "<html>sample home</html>");
    assert.match(r.headers["content-type"] ?? "", /^text\/html/);
  });

  it("the owner email match ignores case and spaces", async () => {
    const r = await serveLabSite({ email: "  Owner@Example.COM ", rest: "preview/about/", files: FAKE });
    assert.equal(r.status, 200);
  });

  it("everyone else gets a plain 404 with no body that names the page", async () => {
    for (const email of [null, undefined, "", "someone@example.com", "owner@example.com.evil.com", "xowner@example.com", "owner@example.org"]) {
      for (const rest of ["sample/", "preview/", "preview/about/", "sample/_astro/site.css", "nope/", ""]) {
        const r = await serveLabSite({ email, rest, files: FAKE });
        assert.equal(r.status, 404, `${String(email)} ${rest}`);
        assert.equal(r.body, "Not found");
      }
    }
  });

  it("only the exact software-owner email counts", () => {
    assert.equal(isLabSitesOwner("owner@example.com"), true);
    assert.equal(isLabSitesOwner("someone@example.com"), false);
    assert.equal(isLabSitesOwner(null), false);
    assert.equal(labEggTargetFor("owner@example.com"), LAB_SITES_PATH);
    assert.equal(labEggTargetFor("someone@example.com"), null);
    assert.equal(labEggTargetFor(undefined), null);
  });

  it("denied answers are not cacheable and say nothing about the route", async () => {
    const r = await serveLabSite({ email: "x@example.com", rest: "preview/", files: FAKE });
    assert.equal(r.status, 404);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["x-robots-tag"], "noindex, nofollow");
    assert.ok(!JSON.stringify(r).toLowerCase().includes("lab"));
  });
});

describe("lab sites: paths", () => {
  it("serves directories, assets and redirects a missing trailing slash", async () => {
    assert.equal((await serveLabSite({ email: OWNER_EMAIL, rest: "preview/about/", files: FAKE })).status, 200);
    const css = await serveLabSite({ email: OWNER_EMAIL, rest: "sample/_astro/site.css", files: FAKE });
    assert.equal(css.status, 200);
    assert.match(css.headers["content-type"] ?? "", /^text\/css/);
    const redirect = await serveLabSite({ email: OWNER_EMAIL, rest: "preview/about", files: FAKE });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.location, "/lab/sites/preview/about/");
  });

  it("owner still gets 404 for unknown variants, files and anything that climbs out", async () => {
    for (const rest of [
      "",
      "other/",
      "sample/missing/",
      "sample/missing.html",
      "sample/../preview/index.html",
      "sample/%2e%2e/preview/index.html",
      "sample/..%2fpreview/index.html",
      "sample/.env",
      "sample/.git/config",
      "sample\\..\\x",
      "sample/%00",
      "sample/%zz",
      "..",
      "../../etc/passwd",
      "sample/index.exe",
    ]) {
      const r = await serveLabSite({ email: OWNER_EMAIL, rest, files: FAKE });
      assert.equal(r.status, 404, rest);
    }
  });

  it("the path after /lab/sites/ keeps its trailing slash, so a directory is not mistaken for a file", async () => {
    assert.equal(labRestFromPath("/lab/sites/sample/"), "sample/");
    assert.equal(labRestFromPath("/lab/sites/sample"), "sample");
    assert.equal(labRestFromPath("/lab/sites/preview/about/"), "preview/about/");
    assert.equal(labRestFromPath("/other"), "");
    const dir = await serveLabSite({ email: OWNER_EMAIL, rest: labRestFromPath("/lab/sites/sample/"), files: FAKE });
    assert.equal(dir.status, 200);
    const bare = await serveLabSite({ email: OWNER_EMAIL, rest: labRestFromPath("/lab/sites/sample"), files: FAKE });
    assert.equal(bare.status, 302);
    assert.equal(bare.headers.location, "/lab/sites/sample/");
    assert.match(read("src/routes/lab.sites.$.ts"), /labRestFromPath\(new URL\(request\.url\)\.pathname\)/);
  });

  it("file keys only ever name a known variant", () => {
    assert.deepEqual(labFileKey("sample/"), { key: "sample/index.html" });
    assert.deepEqual(labFileKey("preview/services/robotics/"), { key: "preview/services/robotics/index.html" });
    assert.equal(labFileKey("etc/passwd"), null);
  });

  it("files are served through the gate only: nothing in the public folders", () => {
    assert.ok(!existsSync(join(root, "public", "lab-sites")));
    assert.ok(!existsSync(join(root, "public", "lab")));
    assert.ok(!existsSync(join(root, "public", "preview")));
    const route = read("src/routes/lab.sites.$.ts");
    assert.match(route, /authorizeRoute\(/);
    assert.match(route, /routeSessionUserId/);
    assert.match(route, /if \(!gate\.ok \|\| !gate\.userId\) return reply\(notFound\(\)\)/);
    assert.match(read("src/lib/lab-sites.server.ts"), /labEmailForUser/);
  });
});

describe("lab sites: the bundled sites", () => {
  const files = diskFiles();
  const keys = Object.keys(files);

  it("all three sites are there and every file is one the owner can fetch", async () => {
    assert.ok(keys.includes("sample/index.html") && keys.includes("preview/index.html") && keys.includes("concept/index.html"));
    for (const v of LAB_VARIANTS) assert.equal(keys.filter((k) => k.startsWith(v.id + "/") && k.endsWith(".html") && !k.startsWith(v.id + "/dash/")).length, PAGES[v.id], v.id);
    for (const k of keys) {
      const rest = k.endsWith("/index.html") ? k.slice(0, -"index.html".length) : k;
      const r = await serveLabSite({ email: OWNER_EMAIL, rest, files });
      assert.equal(r.status, 200, k);
    }
  });

  it("every internal link stays inside its own variant (or is the lab switch to the other Northline version) and resolves to a file", () => {
    const previewIds = LAB_NORTHLINE_SWITCH.map((a) => a.id);
    for (const v of LAB_VARIANTS) {
      for (const k of keys.filter((x) => x.startsWith(v.id + "/") && x.endsWith(".html"))) {
        const html = readFileSync(join(root, "lab-sites", k), "utf8");
        const links = [...html.matchAll(/\b(?:href|src)="(\/[^"#?]*)"/g)].map((m) => m[1]!);
        for (const m of html.matchAll(/\bsrcset="([^"]*)"/g)) for (const part of m[1]!.split(",")) links.push(part.trim().split(/\s+/)[0]!);
        for (const link of links) {
          const other = previewIds.includes(v.id) ? previewIds.find((id) => id !== v.id && link.startsWith(`${LAB_SITES_PATH}/${id}/`)) : undefined;
          assert.ok(link.startsWith(`${LAB_SITES_PATH}/${v.id}/`) || other, `${k} links outside its site: ${link}`);
          const rest = link.slice(LAB_SITES_PATH.length + 1);
          const want = rest.endsWith("/") ? rest + "index.html" : rest;
          assert.ok(keys.includes(want), `${k} links to missing ${link}`);
        }
      }
    }
  });

  it("no network posts, no outside assets, no Northline image or logo files", () => {
    for (const k of keys) {
      const photo =
        ((k.startsWith("concept/img/") && /\.webp$/.test(k)) || (k.startsWith("concept/icons/") && /\.(png|ico)$/.test(k))) && diskPath[k] === k + ".b64";
      assert.ok(/\.(html|css|svg|json)$/.test(k) || photo, `unexpected file type ${k}`);
      if (photo) continue;
      const text = readFileSync(join(root, "lab-sites", k), "utf8");
      if (k.endsWith(".html")) {
        assert.ok(!/<form[^>]*method="post"/i.test(text), `${k} posts a form`);
        assert.ok(!/fetch\(/.test(text), `${k} calls fetch`);
        assert.ok(!/(?:src|href|srcset)="https?:\/\//i.test(text), `${k} loads an outside asset`);
        // The clone and the sample use no image files; the v2 concept uses only its own generated photos.
        if (!k.startsWith("concept/")) assert.ok(!/<img\b/i.test(text), `${k} uses an image file`);
      }
      assert.ok(!/wp-content/.test(text), `${k} points at Northline's uploads`);
    }
  });

  it("the preview site carries Northline's public details and none of the sample ones", () => {
    const preview = keys.filter((k) => k.startsWith("preview/") && k.endsWith(".html")).map((k) => readFileSync(join(root, "lab-sites", k), "utf8")).join("\n");
    for (const want of ["sales@northline.example", "(555) 010-0199", "tel:+15550100199", "100 Example Way, Nashville, TN 37000", "200 Sample Street, Sampletown, TN 37000", "Northline Integration"]) {
      assert.ok(preview.includes(want), want);
    }
    for (const gone of ["Sample Controls", "hello@example.com", "(555) 010-0142", "100 Example Way, Suite 4", "Sampleville"]) {
      assert.ok(!preview.includes(gone), gone);
    }
    const sample = keys.filter((k) => k.startsWith("sample/") && k.endsWith(".html")).map((k) => readFileSync(join(root, "lab-sites", k), "utf8")).join("\n");
    assert.ok(!sample.includes("northline"));
    assert.ok(!sample.includes("Northline"));
  });

  it("the forms are demo only", () => {
    for (const v of LAB_VARIANTS) {
      for (const page of v.id === "concept" ? ["contact", "careers"] : ["contact", "free-consultation"]) {
        const html = readFileSync(join(root, "lab-sites", v.id, page, "index.html"), "utf8");
        assert.match(html, /<form[^>]*data-demo/);
        assert.match(html, /nothing and stores nothing|sends nothing/);
        assert.ok(!/\/api\//.test(html));
      }
    }
  });

  it("site files carry no-store, noindex and a CSP that blocks form posts", async () => {
    const r = await serveLabSite({ email: OWNER_EMAIL, rest: "preview/contact/", files });
    assert.equal(r.headers["cache-control"], "private, no-store");
    assert.equal(r.headers["x-robots-tag"], "noindex, nofollow");
    assert.match(r.headers["content-security-policy"] ?? "", /form-action 'none'/);
    assert.match(r.body as string, /<meta name="robots" content="noindex"/);
  });
});

describe("lab sites: the Northline v2 concept", () => {
  const files = diskFiles();
  const html = Object.keys(files)
    .filter((k) => k.startsWith("concept/") && k.endsWith(".html"))
    .map((k) => readFileSync(join(root, "lab-sites", k), "utf8"))
    .join("\n");

  it("photos are served to the owner as image bytes, decoded from their base64 text files", async () => {
    const r = await serveLabSite({ email: OWNER_EMAIL, rest: "concept/img/hero-1280.webp", files });
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-type"], "image/webp");
    assert.ok(r.body instanceof Uint8Array);
    const b = r.body as Uint8Array;
    assert.equal(String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!), "RIFF");
    assert.equal(String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!), "WEBP");
    assert.ok(b.length < 200_000, "photos stay web-sized");
    assert.equal((await serveLabSite({ email: "x@example.com", rest: "concept/img/hero-1280.webp", files })).status, 404);
    assert.equal((await serveLabSite({ email: OWNER_EMAIL, rest: "concept/img/hero-1280.webp.b64", files })).status, 404);
  });

  it("every v2 page carries the Northline favicon set, served as the right bytes to the owner only", async () => {
    const home = html.slice(0, html.indexOf("</head>"));
    const hrefs = [...home.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="(\/lab\/sites\/concept\/icons\/[^"]+)"/g)].map((x) => x[1]!.replace("/lab/sites/", ""));
    assert.equal(hrefs.length, 5, "ico, svg, png 32, png 16, apple-touch-icon");
    const magic: Record<string, number[]> = { ico: [0, 0, 1, 0], png: [0x89, 0x50, 0x4e, 0x47], svg: [0x3c, 0x73, 0x76, 0x67] };
    const types: Record<string, string> = { ico: "image/vnd.microsoft.icon", png: "image/png", svg: "image/svg+xml" };
    for (const rest of hrefs) {
      const ext = rest.slice(rest.lastIndexOf(".") + 1);
      assert.match(rest, /\.[0-9a-f]{8}\.(ico|svg|png)$/, "hashed name");
      const r = await serveLabSite({ email: OWNER_EMAIL, rest, files });
      assert.equal(r.status, 200, rest);
      assert.equal(r.headers["content-type"], types[ext]);
      const bytes = typeof r.body === "string" ? new TextEncoder().encode(r.body) : (r.body as Uint8Array);
      assert.deepEqual([...bytes.slice(0, 4)], magic[ext]);
      assert.equal((await serveLabSite({ email: "x@example.com", rest, files })).status, 404);
    }
    const pages = Object.keys(files).filter((k) => k.startsWith("concept/") && k.endsWith("/index.html") || k === "concept/index.html" || k === "concept/404.html");
    for (const k of pages) {
      const head = readFileSync(join(root, "lab-sites", k), "utf8");
      for (const rest of hrefs) assert.ok(head.includes(rest.replace("concept/", "/lab/sites/concept/")), k + " lacks " + rest);
    }
  });

  it("bundle paths map to served keys", () => {
    assert.equal(labKeyFromBundlePath("/lab-sites/concept/img/a.webp.b64"), "concept/img/a.webp");
    assert.equal(labKeyFromBundlePath("/lab-sites/sample/index.html"), "sample/index.html");
  });

  it("names no one it should not: no prior employer, no people, no assistants, no CROK, no testimonials or awards", () => {
    for (const bad of [/\bPRIOR-CORP\b/, /private-surname/i, /private-first/i, /\bSBOT\b/, /\bCROK\b/i, /\bMrs?\.? [BR]\b/, /testimonial/i, /award-winning/i, /certified partner/i]) {
      assert.ok(!bad.test(html), String(bad));
    }
  });

  it("carries Northline's public contact details and the swap slots for teammates", () => {
    for (const want of ["sales@northline.example", "(555) 010-0199", "100 Example Way, Nashville, TN 37000", "200 Sample Street, Sampletown, TN 37000"]) {
      assert.ok(html.includes(want), want);
    }
    for (const slot of ["3d-hero-cell", "3d-mower", "3d-panel", "3d-part-preview", "dash-line-oee", "dash-fleet"]) {
      assert.ok(html.includes(`data-slot="${slot}"`), slot);
    }
  });

  it("both Northline versions carry the lab switch to each other", () => {
    assert.match(html, /data-lab-switch[\s\S]{0,400}href="\/lab\/sites\/preview\//);
    const previewHome = readFileSync(join(root, "lab-sites", "preview", "index.html"), "utf8");
    assert.match(previewHome, /data-lab-switch[\s\S]{0,800}href="\/lab\/sites\/concept\/"/);
  });
});

describe("lab sites: Northline v2 teammate assets", () => {
  const files = diskFiles();

  it("the four 3D renders fill their slots, lazy-loaded, with alt text and a 720w variant", () => {
    const want: Record<string, string[]> = {
      "concept/index.html": ["3d-hero-cell"],
      "concept/edge-ai/index.html": ["3d-mower"],
      "concept/services/plc-hmi-scada/index.html": ["3d-panel"],
      "concept/parts/index.html": ["3d-part-preview"],
    };
    for (const [page, ids] of Object.entries(want)) {
      const html = readFileSync(join(root, "lab-sites", page), "utf8");
      for (const id of ids) {
        const fig = html.match(new RegExp('<figure class="render" data-slot="' + id + '"[\\s\\S]*?</figure>'));
        assert.ok(fig, page + " " + id);
        assert.match(fig![0], /loading="lazy"/);
        assert.match(fig![0], /alt="3D render of [^"]{10,}"/);
        assert.match(fig![0], new RegExp("/lab/sites/concept/img/" + id + "-720\\.webp 720w"));
        for (const w of ["720", "1280"]) assert.ok(Object.keys(files).includes("concept/img/" + id + "-" + w + ".webp"), id + w);
      }
    }
    // No placeholder is left for a delivered 3D render, and nothing calls the welding cell a cutaway.
    const all = Object.keys(files).filter((k) => k.startsWith("concept/") && k.endsWith(".html")).map((k) => readFileSync(join(root, "lab-sites", k), "utf8")).join("\n");
    assert.ok(!/class="slot [^"]*" data-slot="3d-/.test(all));
    assert.ok(!/cutaway/i.test(all));
  });

  it("the dashboards are same-origin iframes, and make no outside requests themselves", () => {
    for (const [page, file] of [["concept/index.html", "dash-line-oee"], ["concept/services/plc-hmi-scada/index.html", "dash-line-oee"], ["concept/edge-ai/index.html", "dash-fleet"]]) {
      const html = readFileSync(join(root, "lab-sites", page!), "utf8");
      assert.match(html, new RegExp('<iframe src="/lab/sites/concept/dash/' + file + '\\.html"[^>]*loading="lazy"'), page);
      assert.ok(Object.keys(files).includes("concept/dash/" + file + ".html"), file);
    }
    for (const file of ["dash-line-oee", "dash-fleet"]) {
      const d = readFileSync(join(root, "lab-sites", "concept", "dash", file + ".html"), "utf8");
      assert.ok(!/(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(d), file + " loads an outside asset");
      assert.ok(!/@import|url\(\s*["']?(?:https?:)?\/\//i.test(d), file + " imports an outside asset");
      assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/.test(d), file + " makes a network call");
      assert.ok(!/\bPRIOR-CORP\b|private-surname|\bCROK\b/i.test(d), file + " names something it should not");
    }
  });

  it("dashboard files are served to the owner only", async () => {
    assert.equal((await serveLabSite({ email: OWNER_EMAIL, rest: "concept/dash/dash-fleet.html", files })).status, 200);
    assert.equal((await serveLabSite({ email: "x@example.com", rest: "concept/dash/dash-fleet.html", files })).status, 404);
  });
});

describe("lab sites: hidden everywhere", () => {
  it("only the page, the route handlers and the egg mention the route", () => {
    const allowed = new Set([
      "src/lib/lab-sites-core.ts",
      "src/lib/lab-sites.test.ts",
      "src/lib/lab-share-core.ts",
      "src/lib/lab-share.test.ts",
      "src/components/lab-sites-page.tsx",
      "src/routes/lab.sites.$.ts",
      "src/routes/lab.sites.index.tsx",
      "src/routeTree.gen.ts",
      "server/middleware/crok-lab-sites-gate.ts",
    ]);
    const walk = (dir: string, out: string[] = []) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p, out);
        else if (/\.(ts|tsx|css|json|html)$/.test(e.name)) out.push(p);
      }
      return out;
    };
    for (const dir of ["src", "server", "public"]) {
      for (const p of walk(join(root, dir))) {
        const rel = relative(root, p).split("\\").join("/");
        if (allowed.has(rel)) continue;
        assert.ok(!/lab\/sites/.test(readFileSync(p, "utf8")), `${rel} mentions the hidden route`);
      }
    }
  });

  it("the gallery page is noindex and 404s for non-owners", () => {
    const page = read("src/routes/lab.sites.index.tsx");
    assert.match(read("src/components/lab-sites-page.tsx"), /noindex, nofollow/);
    assert.match(page, /labSitesAccess\(\)/);
    assert.match(page, /if \(!allowed\) throw notFound\(\)/);
    assert.match(read("src/lib/lab-sites.ts"), /isLabSitesOwner\(await labEmailForUser\(context\.userId\)\)/);
  });

  it("the gallery shows the speed note and a new-tab Open link per site", () => {
    assert.equal(LAB_SPEED_NOTE, "Built in 6 min 41 s on 2026-12-12");
    const page = read("src/components/lab-sites-page.tsx");
    assert.match(page, /LAB_SPEED_NOTE/);
    assert.match(page, /target="_blank"/);
    assert.deepEqual(LAB_VARIANTS.map((v) => v.title), [
      "Sample Controls Integration Co.",
      "Northline Integration (find-and-replace preview)",
      "Northline Controls v2 (concept site)",
    ]);
  });

  it("the gallery has a switch between the current Northline clone and the v2 concept", () => {
    assert.deepEqual(LAB_NORTHLINE_SWITCH.map((a) => a.id), ["preview", "concept"]);
    for (const a of LAB_NORTHLINE_SWITCH) assert.ok(LAB_VARIANTS.some((v) => v.id === a.id), a.id);
    const page = read("src/components/lab-sites-page.tsx");
    assert.match(page, /LAB_NORTHLINE_SWITCH/);
    assert.match(page, /data-testid="lab-preview-switch"/);
    assert.match(page, /<iframe/);
  });
});

describe("lab sites: hidden hotspot egg", () => {
  it("timing constants: five clicks, 8 s total, reset after 2.5 s idle", () => {
    assert.equal(EGG_TIMING.clicks, 5);
    assert.equal(EGG_TIMING.totalWindowMs, 8000);
    assert.equal(EGG_TIMING.idleResetMs, 2500);
  });

  it("five unhurried clicks fire once, then start over", () => {
    let times: number[] = [];
    let fired = false;
    for (let i = 0; i < 5; i++) {
      const r = pushEggClick(times, 1000 + i * 1500);
      times = r.times;
      fired = r.fired;
      if (i < 4) assert.equal(fired, false);
    }
    assert.equal(fired, true);
    assert.deepEqual(times, []);
    assert.equal(pushEggClick(times, 9000).fired, false);
  });

  it("one click and four clicks never fire", () => {
    assert.equal(pushEggClick([], 0).fired, false);
    let times: number[] = [];
    for (let i = 0; i < 4; i++) times = pushEggClick(times, i * 100).times;
    assert.equal(times.length, 4);
  });

  it("a pause longer than 2.5 s starts the count over", () => {
    let times: number[] = [];
    for (let i = 0; i < 4; i++) times = pushEggClick(times, i * 500).times;
    assert.equal(times.length, 4);
    const after = pushEggClick(times, 1500 + EGG_TIMING.idleResetMs + 1);
    assert.equal(after.fired, false);
    assert.equal(after.times.length, 1);
    const kept = pushEggClick(times, 1500 + EGG_TIMING.idleResetMs);
    assert.equal(kept.fired, true);
  });

  it("five clicks spread over more than 8 s in total do not fire", () => {
    let times: number[] = [];
    let fired = false;
    for (let i = 0; i < 5; i++) {
      const r = pushEggClick(times, i * 2100); // gaps under 2.5 s, span 8.4 s
      times = r.times;
      fired = r.fired;
    }
    assert.equal(fired, false);
  });

  it("the logo and brand marks no longer carry the egg", () => {
    const rail = read("src/components/nav-rail.tsx");
    assert.ok(!/onClick=\{labEgg\}/.test(rail));
    assert.ok(!/useLabEgg/.test(rail));
    assert.ok(!/labEgg/.test(read("src/components/mint-desk.tsx")));
    const hook = read("src/lib/lab-egg.ts");
    assert.ok(!/preventDefault|stopPropagation/.test(hook));
    assert.match(hook, /if \(r\.path\) window\.location\.assign\(r\.path\)/);
    assert.match(hook, /\.catch\(\(\) => undefined\)/);
  });

  it("the hotspot moved to the main content top-left padding; the old rail, drawer and mint strips are gone", () => {
    const shell = read("src/components/app-shell.tsx");
    assert.match(shell, /import \{ LabHotspot \} from "@\/components\/lab-hotspot"/);
    assert.equal((shell.match(/<LabHotspot\b/g) ?? []).length, 1);
    // Inside <main>, as its first child, before the page content.
    const mainAt = shell.indexOf("<main\n");
    const spotAt = shell.indexOf("<LabHotspot");
    const kidsAt = shell.indexOf("{screenOk ? children", mainAt);
    assert.ok(mainAt >= 0 && spotAt > mainAt && spotAt < kidsAt);
    assert.match(shell.slice(mainAt, spotAt), /"relative",/);
    for (const f of ["src/components/nav-rail.tsx", "src/components/mint-desk.tsx"]) {
      const src = read(f);
      assert.ok(!/LabHotspot|hotspot-slot/.test(src), f);
    }
    // Exactly one hotspot in the whole app.
    const files = readdirSync(join(root, "src"), { recursive: true }).map(String).filter((f) => /\.tsx$/.test(f) && !/lab-hotspot\.tsx$/.test(f));
    const uses = files.filter((f) => /<LabHotspot\b/.test(read(join("src", f))));
    assert.deepEqual(uses, ["components/app-shell.tsx"]);
  });

  it("the hotspot stays inside main's top padding, above the tab row, and is 80 px wide", () => {
    const shell = read("src/components/app-shell.tsx");
    // Normal pages: main has py-4 (16 px) and sm:py-6 (24 px); the box is h-4 / sm:h-6, never taller.
    assert.match(shell, /: "py-4 sm:py-6",/);
    assert.match(shell, /: "left-3 top-0 h-4 w-20 sm:left-4 sm:h-6"} \/>/);
    // Fill pages: main has py-2 (8 px); the box is h-2.
    assert.match(shell, /"app-main-fill flex min-h-0 flex-1 flex-col overflow-hidden py-2"/);
    assert.match(shell, /<LabHotspot className=\{fill \? "left-3 top-0 h-2 w-20 sm:left-4"/);
    // w-20 = 5 rem = 80 px, top-0 = flush with the top of main's padding box.
    // The Me tab row (Overview / Inbox ...) is the first thing in the page, so it starts below main's padding.
    const me = read("src/routes/me.index.tsx");
    assert.match(me, /<AppShell>\s*<div[^>]*>\s*<MeTabs \/>/);
  });

  it("the hotspot renders only for the software owner", () => {
    const h = read("src/components/lab-hotspot.tsx");
    assert.match(h, /useCurrentUserState\(\)/);
    assert.match(h, /if \(!user \|\| user\.isDevFallback \|\| !isLabSitesOwner\(user\.primaryEmail\)\) return null;/);
    assert.equal(isLabSitesOwner(OWNER_EMAIL), true);
    assert.equal(isLabSitesOwner("someone@example.com"), false);
  });

  it("the hotspot is invisible, unfocusable and shifts nothing", () => {
    const h = read("src/components/lab-hotspot.tsx");
    assert.match(h, /aria-hidden="true"/);
    assert.match(h, /bg-transparent/);
    assert.match(h, /cursor-default/);
    assert.match(h, /outline-none/);
    assert.ok(!/tabIndex|<button|<a\b|title=|role=/.test(h));
    for (const f of ["src/components/nav-rail.tsx", "src/components/mint-desk.tsx"]) {
      const src = read(f);
      assert.equal((src.match(/hotspot-slot/g) ?? []).length, (src.match(/className="relative h-0" data-testid="[a-z]+-hotspot-slot"/g) ?? []).length, f);
    }
  });
});

describe("lab sites: denied gallery looks exactly like an unknown address", () => {
  it("the gate sends signed-out and non-owner gallery requests to an address that does not exist", () => {
    assert.equal(labGalleryRewrite("/lab/sites", false), "/__crok_not_found__");
    assert.equal(labGalleryRewrite("/lab/sites/", false), "/__crok_not_found__");
  });

  it("the owner passes through, and site files are left to their own handler", () => {
    assert.equal(labGalleryRewrite("/lab/sites", true), null);
    assert.equal(labGalleryRewrite("/lab/sites/", true), null);
    for (const p of ["/lab/sites/sample/", "/lab/sites/preview/about/", "/lab/nothing", "/me", "/"]) {
      assert.equal(labGalleryRewrite(p, false), null, p);
      assert.equal(labGalleryRewrite(p, true), null, p);
    }
  });

  it("the middleware checks the owner on the server and fails closed", () => {
    const mw = read("server/middleware/crok-lab-sites-gate.ts");
    assert.match(mw, /labEmailForUser/);
    assert.match(mw, /isLabSitesOwner/);
    assert.match(mw, /sessionRowLive/);
    assert.match(mw, /employmentAllowsLogin/);
    assert.match(mw, /catch \{\s*return false;/);
    assert.match(mw, /event\.url\.pathname = target/);
  });

  it("the route sets no title or robots tag of its own, so a denied page carries none", () => {
    const page = read("src/routes/lab.sites.index.tsx");
    assert.ok(!/head:/.test(page));
    assert.ok(!/Sample sites/.test(page));
    assert.ok(!/notFoundComponent/.test(page));
  });

  it("a signed-out caller cannot make the gate throw: the access check is caught and treated as not found", () => {
    const page = read("src/routes/lab.sites.index.tsx");
    assert.match(page, /try \{\s*\(\{ allowed \} = await labSitesAccess\(\)\);\s*\} catch \{/);
    assert.match(page, /if \(!allowed\) throw notFound\(\)/);
  });

  it("the easter egg server function answers signed-out callers with an error the click handler swallows, and returns the route only to the owner", () => {
    const fn = read("src/lib/lab-sites.ts");
    assert.match(fn, /labEggTarget[\s\S]*labEggTargetFor\(await labEmailForUser/);
    assert.equal(labEggTargetFor("someone@example.com"), null);
    assert.equal(labEggTargetFor(null), null);
    assert.equal(labEggTargetFor(OWNER_EMAIL), "/lab/sites");
    assert.match(read("src/lib/lab-egg.ts"), /\.catch\(\(\) => undefined\)/);
  });
});
