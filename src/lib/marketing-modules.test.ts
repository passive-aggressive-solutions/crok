import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_CAREERS_HOST } from "./careers-core.ts";
import { MODULE_REGISTRY, moduleTitle } from "./modules.ts";
import { MARKETING_MODULE_IDS, PUBLIC_CAREERS_HOST, publicModules, publicStatusLabel } from "./marketing-modules.ts";

describe("public module list", () => {
  const mods = publicModules();
  const byId = new Map(mods.map((m) => [m.id, m]));

  it("follows the registry for every featured id", () => {
    assert.deepEqual(
      mods.map((m) => m.id),
      [...MARKETING_MODULE_IDS],
    );
    for (const card of mods) {
      const src = MODULE_REGISTRY.find((m) => m.id === card.id);
      assert.ok(src, card.id);
      assert.equal(card.title, moduleTitle(src));
      assert.equal(card.status, src.status);
      assert.equal(card.statusLabel, publicStatusLabel(src.status));
      assert.equal(card.summary, (src.summary || src.blurb).trim());
    }
  });

  it("uses Live, Beta, and Not open from the real statuses", () => {
    assert.equal(byId.get("estimate")?.statusLabel, "Live");
    assert.equal(byId.get("crm")?.statusLabel, "Live");
    assert.equal(byId.get("job")?.statusLabel, "Live");
    assert.equal(byId.get("time")?.statusLabel, "Live");
    assert.equal(byId.get("expense")?.statusLabel, "Live");
    assert.equal(byId.get("labor")?.statusLabel, "Live");
    assert.equal(byId.get("report")?.statusLabel, "Live");
    assert.equal(byId.get("storage")?.statusLabel, "Live");
    assert.equal(byId.get("apps")?.statusLabel, "Live");
    assert.equal(byId.get("chat")?.statusLabel, "Live");
    assert.equal(byId.get("recruit")?.statusLabel, "Beta");
    assert.equal(byId.get("material")?.statusLabel, "Beta");
    assert.equal(byId.get("account")?.statusLabel, "Beta");
    assert.equal(byId.get("mail")?.statusLabel, "Beta");
    assert.equal(byId.get("local-ai")?.statusLabel, "Beta");
    assert.equal(byId.get("windows")?.statusLabel, "Beta");
    assert.equal(byId.get("manufacture")?.statusLabel, "Not open");
    assert.equal(byId.get("receiving")?.statusLabel, "Not open");
    assert.equal(byId.get("shipping")?.statusLabel, "Not open");
    assert.equal(byId.get("engineering")?.statusLabel, "Not open");
    assert.equal(publicStatusLabel("planned"), "Not open");
    assert.equal(publicStatusLabel("hidden"), "Not open");
    assert.equal(publicStatusLabel("in_progress"), "Not open");
  });

  it("uses the careers host from the careers site", () => {
    assert.equal(PUBLIC_CAREERS_HOST, DEFAULT_CAREERS_HOST);
  });

  it("does not publish owner tools or a second status table", () => {
    for (const hidden of ["me", "crok", "diagnostics", "infrastructure"]) {
      assert.equal(byId.has(hidden), false, hidden);
    }
  });
});

describe("landing copy", () => {
  const page = readFileSync(new URL("../components/crok-x-landing.tsx", import.meta.url), "utf8");

  it("renders the registry list and a sign-in link", () => {
    assert.match(page, /publicModules\(/);
    assert.match(page, /signInHref/);
    assert.match(page, /Sign in/);
    assert.doesNotMatch(page, /Get started/);
  });

  it("states the current product facts and drops the stale ones", () => {
    assert.match(page, /PUBLIC_CAREERS_HOST/);
    assert.match(page, /Coming soon/);
    assert.match(page, /Accept opens the job/);
    assert.match(page, /shop server/);
    assert.match(page, /run clients\. any os\. browser only\./);
    assert.doesNotMatch(page, /BOSS|Vercel|Neon|OnlyOffice|Better Auth|LXC|Get started|pricing|testimonial/i);
    assert.doesNotMatch(page, /Post your resume|resume submission/i);
  });
});
