import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { meTabIsCurrent, meTabs } from "./me-tabs.ts";
import { emptyGrants } from "./screens.ts";

const base = { role: "technician", isOwner: false, isDeveloper: false, access: {}, grants: emptyGrants() };
const labels = (m: typeof base) => meTabs(m).map((t) => t.label);
const paths = (m: typeof base) => meTabs(m).map((t) => t.path);

describe("Me tabs", () => {
  it("owner sees every Me page, Overview first", () => {
    assert.deepEqual(labels({ ...base, role: "owner", isOwner: true }), [
      "Overview",
      "Inbox",
      "Company mail",
      "My Files",
      "Settings",
    ]);
    assert.deepEqual(paths({ ...base, role: "owner", isOwner: true }), [
      "/me",
      "/me/inbox",
      "/me/mail-settings",
      "/me/files",
      "/me/settings",
    ]);
  });

  it("developer sees every tab, even if My Files is turned off for the role", () => {
    const grants = emptyGrants();
    grants.screens[420] = false;
    assert.deepEqual(labels({ ...base, isDeveloper: true, grants }), [
      "Overview",
      "Inbox",
      "Company mail",
      "My Files",
      "Settings",
    ]);
  });

  it("a regular person sees Overview, My Files, and Settings", () => {
    assert.deepEqual(paths(base), ["/me", "/me/files", "/me/settings"]);
  });

  it("an admin who cannot open new screens does not see Inbox or Company mail", () => {
    assert.deepEqual(paths({ ...base, role: "admin" }), ["/me", "/me/files", "/me/settings"]);
  });

  it("hides My Files when the role turns that screen off", () => {
    const grants = emptyGrants();
    grants.screens[420] = false;
    assert.deepEqual(paths({ ...base, grants }), ["/me", "/me/settings"]);
    assert.deepEqual(paths({ ...base, role: "owner", isOwner: true, grants }), [
      "/me",
      "/me/inbox",
      "/me/mail-settings",
      "/me/settings",
    ]);
  });

  it("Overview is only the home path", () => {
    const overview = { path: "/me" };
    assert.equal(meTabIsCurrent(overview, "/me"), true);
    assert.equal(meTabIsCurrent(overview, "/me/"), true);
    assert.equal(meTabIsCurrent(overview, "/me/files"), false);
    assert.equal(meTabIsCurrent(overview, "/me/settings"), false);
    assert.equal(meTabIsCurrent({ path: "/me/files" }, "/me/files"), true);
    assert.equal(meTabIsCurrent({ path: "/me/inbox" }, "/me/mail-settings"), false);
  });
});

describe("Me tab bar on the pages", () => {
  const ui = readFileSync(new URL("../components/me-tabs.tsx", import.meta.url), "utf8");

  it("matches the desk tab pattern and asks before leaving unsaved work", () => {
    assert.match(ui, /role="tablist"/);
    assert.match(ui, /role="tab"/);
    assert.match(ui, /aria-selected/);
    assert.match(ui, /unsavedActive\(\)/);
    assert.match(ui, /LEAVE_PROMPT/);
    assert.match(ui, /overflow-x-auto/);
    assert.match(ui, /max-sm:min-h-11/);
    assert.match(ui, /max-sm:min-w-11/);
    assert.doesNotMatch(ui, /flex-wrap/);
    assert.doesNotMatch(ui, /data-testid="tool-strip"/);
  });

  it("is mounted on every /me route", () => {
    for (const file of ["me.index.tsx", "me.inbox.tsx", "me.mail-settings.tsx", "me.settings.tsx"]) {
      const src = readFileSync(new URL(`../routes/${file}`, import.meta.url), "utf8");
      assert.match(src, /<MeTabs\s*\/>/);
      assert.doesNotMatch(src, /AppShell fill/);
    }
  });

  it("keeps the homepage heading under the tabs in a narrow split pane", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const embed = readFileSync(new URL("../components/page-split.tsx", import.meta.url), "utf8");
    const home = readFileSync(new URL("../routes/me.index.tsx", import.meta.url), "utf8");
    const rule = css.slice(css.indexOf("html.crok-page-split [data-testid=\"me-home\"]"));
    assert.match(rule, /html\.crok-page-split \[data-testid="me-home"\] \[data-testid="me-tabs"\]/);
    assert.match(rule, /\.crok-embed-pane \[data-testid="me-home"\] \[data-testid="me-tabs"\]/);
    assert.match(rule.slice(0, 400), /top:\s*0;/);
    assert.match(embed, /crok-embed-pane/);
    assert.match(home, /@container flex flex-wrap items-end gap-3/);
    assert.match(home, /w-full @min-\[36rem\]:w-auto @min-\[36rem\]:flex-1/);
    assert.match(home, /<MeTabs\s*\/>/);
  });

  it("stays in flow on the fill page so the heading is not under the strip", () => {
    assert.match(ui, /dock\?: "page" \| "fill"/);
    assert.match(ui, /inFill \? "inline" : "top"/);
    assert.match(ui, /inFill \? null : "sticky top-\[var\(--app-header,0px\)\] z-20"/);
    const files = readFileSync(new URL("../routes/me.files.tsx", import.meta.url), "utf8");
    assert.match(files, /<AppShell fill>/);
    assert.match(files, /<MeTabs dock="fill" \/>/);
    const heading = files.indexOf("<MeTabs");
    const body = files.indexOf("<MyFiles");
    assert.ok(heading >= 0 && body > heading);
  });
});
