import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GROWTH_DEFAULTS, growthEstimate, SUMMARY_ROWS, TIERS } from "./hardware-guide.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("public hardware page", () => {
  it("adds only the hardware guide to the public page allowlist", () => {
    const crawl = read("src/lib/auth/auth-crawl.test.ts");
    const block = /export const PUBLIC_PAGES = new Set\(\[([\s\S]*?)\]\)/.exec(crawl);
    assert.ok(block, "PUBLIC_PAGES");
    const pages = [...block[1].matchAll(/["']([^"']+)["']/g)].map((hit) => hit[1]);
    assert.deepEqual(pages, [
      "src/routes/index.tsx",
      "src/routes/hardware.tsx",
      "src/routes/login.tsx",
      "src/routes/reset-password.tsx",
      "src/routes/verify-email.tsx",
      "src/routes/set-password.tsx",
      "src/routes/setup.tsx",
    ]);
  });

  it("serves /hardware as marketing, without the desk shell", () => {
    const route = read("src/routes/hardware.tsx");
    assert.match(route, /createFileRoute\("\/hardware"\)/);
    assert.match(route, /marketing-home\.css/);
    assert.match(route, /HardwareGuide/);
    assert.doesNotMatch(route, /AppShell|RedirectToSignIn|createServerFn/);
    const guide = read("src/components/hardware-guide.tsx");
    assert.match(guide, /data-testid="hardware-guide"|testId="hardware-guide"/);
    assert.match(guide, /page="hardware"/);
  });

  it("puts Hardware requirements first in the marketing nav", () => {
    const frame = read("src/components/marketing-frame.tsx");
    const nav = /<nav className="mkt-nav"[\s\S]*?<\/nav>/.exec(frame);
    assert.ok(nav, "page nav");
    const labels = [...nav[0].matchAll(/>([^<{]+)</g)].map((hit) => hit[1].trim()).filter(Boolean);
    assert.deepEqual(labels, [
      "Hardware requirements",
      "Modules",
      "Try a demo",
      "How it runs",
      "Careers",
    ]);
    assert.match(nav[0], /href="\/hardware"/);
    assert.match(frame, /onHome \? "#modules" : "\/#modules"/);
  });
});

describe("hardware guide figures", () => {
  it("keeps five tiers and the coming-soon marks", () => {
    assert.deepEqual(
      SUMMARY_ROWS.map((row) => row.tier),
      ["0 Solo", "1 Team", "2 Growing", "3 Mid-size", "4 Enterprise"],
    );
    assert.match(SUMMARY_ROWS[3]!.backup, /coming soon/i);
    assert.match(SUMMARY_ROWS[4]!.backup, /coming soon/i);
    assert.match(TIERS[3]!.hosts, /coming soon/i);
    assert.match(TIERS[4]!.db, /coming soon/i);
    assert.match(TIERS[2]!.next, /coming soon/i);
  });

  it("computes the default storage estimate", () => {
    const grown = growthEstimate(GROWTH_DEFAULTS);
    assert.equal(grown.years, 3);
    assert.deepEqual(grown.rows[0], ["Year 1", "200 GB", "1 GB", "80 GB", "281 GB", "522 GB"]);
    assert.equal(grown.totalEnd, "683 GB");
    assert.equal(grown.usable, "1.3 TB");
    assert.equal(grown.rawMirror, "2.5 TB");
    assert.equal(grown.backup, "1.8 TB");
  });

  it("keeps the estimate wording and a width-fitting chart", () => {
    const page = [
      read("src/components/hardware-guide.tsx"),
      read("src/lib/hardware-guide.ts"),
      read("src/components/hardware-guide.css"),
    ].join("\n");
    const intro = /className="hw-intro"[\s\S]*?<\/section>/.exec(page);
    assert.ok(intro, "hw-intro");
    assert.match(intro[0], /Figures are estimates/);
    assert.equal([...intro[0].matchAll(/estimate/gi)].length, 1);
    assert.equal([...intro[0].matchAll(/https:\/\/crok\.us\.com/g)].length, 1);
    assert.match(intro[0], /See CROK at crok\.us\.com/);
    assert.equal([...intro[0].matchAll(/className="mkt-lede"/g)].length, 1);
    assert.doesNotMatch(intro[0], /living planning guide|See the product at|See it at/);
    assert.match(page, /All figures are planning estimates/);
    assert.match(page, /id="people"/);
    assert.match(page, /id="cpu"/);
    assert.match(page, /id="gpu"/);
    assert.match(page, /id="storage"/);
    assert.match(page, /id="backup"/);
    assert.match(page, /§1/);
    assert.match(page, /§T/);
    assert.match(page, /table-layout:\s*fixed/);
    assert.match(page, /hw-cards/);
    assert.match(page, /\(selected\)/);
    assert.doesNotMatch(page, /overflow-x:\s*(auto|scroll)/);
    assert.doesNotMatch(page, /BOSS|Get started/i);
  });
});
