import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  deskTabClass,
  engineeringPathSearch,
  engineeringSearch,
  engineeringTabs,
  pickSection,
  pickTop,
  readSettingsSection,
  writeSettingsSection,
  type EngineeringSection,
} from "./desk-tabs.ts";

const all = { canView: true, canSettings: true, canIssue: true };
const view = { canView: true, canSettings: false, canIssue: false };
const settingsOnly = { canView: false, canSettings: true, canIssue: false };
const none = { canView: false, canSettings: false, canIssue: false };

function ids(rows: readonly { id: string }[]): string[] {
  return rows.map((row) => row.id);
}

describe("engineering settings tabs", () => {
  it("puts the six admin pages under Settings and hides that tab when none of them show", () => {
    const admin = engineeringTabs(all);
    assert.deepEqual(ids(admin.top), ["library", "compare", "settings"]);
    assert.deepEqual(admin.top.map((row) => row.label), ["Library", "Compare", "Settings"]);
    assert.deepEqual(ids(admin.settings), ["keep", "holds", "purge", "import", "structure", "title"]);
    assert.deepEqual(ids(engineeringTabs(view).top), ["library", "compare"]);
    assert.deepEqual(engineeringTabs(view).settings, []);
    const it = engineeringTabs(settingsOnly);
    assert.deepEqual(ids(it.top), ["settings"]);
    assert.deepEqual(ids(it.settings), ["keep", "holds", "purge", "title"]);
    assert.deepEqual(engineeringTabs(none).top, []);
    assert.equal(pickTop(admin.top, undefined), "library");
    assert.equal(pickTop(it.top, "library"), "settings");
    assert.equal(pickTop([], "settings"), null);
  });

  it("keeps Import and Structure on issue, and the other four on vault settings", () => {
    const issueOnly = engineeringTabs({ canView: true, canSettings: false, canIssue: true });
    assert.deepEqual(ids(issueOnly.settings), ["import", "structure"]);
    const settings = engineeringTabs({ canView: true, canSettings: true, canIssue: false });
    assert.deepEqual(ids(settings.settings), ["keep", "holds", "purge", "title"]);
  });

  it("maps old tab links onto the matching Settings sub-tab", () => {
    assert.deepEqual(engineeringSearch({ tab: "keep" }), { tab: "settings", section: "keep" });
    assert.deepEqual(engineeringSearch({ tab: "holds" }), { tab: "settings", section: "holds" });
    assert.deepEqual(engineeringSearch({ tab: "purge" }), { tab: "settings", section: "purge" });
    assert.deepEqual(engineeringSearch({ tab: "import" }), { tab: "settings", section: "import" });
    assert.deepEqual(engineeringSearch({ tab: "structure" }), { tab: "settings", section: "structure" });
    assert.deepEqual(engineeringSearch({ tab: "title" }), { tab: "settings", section: "title" });
    assert.deepEqual(engineeringSearch({ tab: "title-block" }), { tab: "settings", section: "title" });
    assert.deepEqual(engineeringSearch({ tab: "Title block" }), { tab: "settings", section: "title" });
    assert.deepEqual(engineeringSearch({ tab: "settings", section: "import" }), { tab: "settings", section: "import" });
    assert.deepEqual(engineeringSearch({ tab: "settings" }), { tab: "settings" });
    assert.deepEqual(engineeringSearch({ tab: "browse" }), { tab: "library", checkout: "out" });
    assert.deepEqual(engineeringSearch({ tab: "checked out" }), { tab: "library", checkout: "out" });
    assert.deepEqual(engineeringSearch({ tab: "compare" }), { tab: "compare" });
    assert.deepEqual(engineeringPathSearch("compare"), { tab: "compare" });
    assert.deepEqual(engineeringSearch({ tab: "drawings" }), { tab: "library" });
    assert.deepEqual(engineeringSearch({ tab: "checkout" }), { tab: "library", checkout: "out" });
    assert.deepEqual(engineeringSearch({ checkout: "mine" }), { checkout: "mine" });
    assert.deepEqual(engineeringSearch({ tab: "library" }), { tab: "library" });
    assert.deepEqual(engineeringSearch({ tab: "Library" }), { tab: "library" });
    assert.deepEqual(engineeringSearch({ section: "purge" }), { tab: "settings", section: "purge" });
    assert.deepEqual(engineeringSearch({ tab: "nope" }), {});
    assert.deepEqual(engineeringPathSearch("keep"), { tab: "settings", section: "keep" });
    assert.deepEqual(engineeringPathSearch("holds"), { tab: "settings", section: "holds" });
    assert.deepEqual(engineeringPathSearch("purge"), { tab: "settings", section: "purge" });
    assert.deepEqual(engineeringPathSearch("import"), { tab: "settings", section: "import" });
    assert.deepEqual(engineeringPathSearch("structure"), { tab: "settings", section: "structure" });
    assert.deepEqual(engineeringPathSearch("title"), { tab: "settings", section: "title" });
    assert.deepEqual(engineeringPathSearch("title-block"), { tab: "settings", section: "title" });
    assert.deepEqual(engineeringPathSearch("settings/structure"), { tab: "settings", section: "structure" });
    assert.deepEqual(engineeringPathSearch("settings"), { tab: "settings" });
    assert.deepEqual(engineeringPathSearch("browse"), { tab: "library", checkout: "out" });
    assert.deepEqual(engineeringPathSearch("drawings"), { tab: "library" });
    assert.deepEqual(engineeringPathSearch("checkout"), { tab: "library", checkout: "out" });
    assert.deepEqual(engineeringPathSearch("library"), { tab: "library" });
    assert.deepEqual(engineeringPathSearch("missing"), {});
    assert.deepEqual(engineeringPathSearch(""), {});
  });

  it("uses the last sub-tab when the link does not name one", () => {
    const tabs: { id: EngineeringSection }[] = [{ id: "keep" }, { id: "holds" }, { id: "structure" }];
    assert.equal(pickSection(tabs, "structure", "keep"), "structure");
    assert.equal(pickSection(tabs, "import", "holds"), "holds");
    assert.equal(pickSection(tabs, undefined, "holds"), "holds");
    assert.equal(pickSection(tabs, undefined, "import"), "keep");
    assert.equal(pickSection(tabs, undefined, null), "keep");
    assert.equal(pickSection([], "keep", "keep"), null);
    const box = new Map<string, string>();
    const storage = {
      getItem: (key: string) => box.get(key) ?? null,
      setItem: (key: string, value: string) => {
        box.set(key, value);
      },
    };
    assert.equal(readSettingsSection(storage), null);
    writeSettingsSection(storage, "purge");
    assert.equal(readSettingsSection(storage), "purge");
    assert.equal(readSettingsSection({ getItem: () => { throw new Error("blocked"); }, setItem: () => {} }), null);
  });

  it("marks the open tab with weight and an underline, not color alone", () => {
    const on = deskTabClass(true);
    const off = deskTabClass(false);
    assert.match(on, /font-semibold/);
    assert.match(on, /underline/);
    assert.match(off, /font-medium/);
    assert.match(off, /no-underline/);
    const shape = (value: string) => value.replace(/\b(?:bg|text|border|decoration)-[\w[\]/-]+\b/g, "").replace(/\s+/g, " ").trim();
    assert.notEqual(shape(on), shape(off));
  });

  it("sends the old paths at the route, and the desk renders Settings as a sub-tab row", () => {
    const legacy = readFileSync(new URL("../../routes/engineering.$.tsx", import.meta.url), "utf8");
    const layout = readFileSync(new URL("../../routes/engineering.tsx", import.meta.url), "utf8");
    const page = readFileSync(new URL("../../routes/engineering.index.tsx", import.meta.url), "utf8");
    const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");
    assert.match(legacy, /throw redirect\(/);
    assert.match(legacy, /engineeringPathSearch/);
    assert.match(layout, /engineeringSearch/);
    assert.match(layout, /<Outlet \/>/);
    assert.match(page, /AppShell/);
    assert.match(desk, /aria-label=\{`\$\{VAULT_TITLE\} settings`\}/);
    assert.match(desk, /deskTabClass/);
    assert.equal(desk.includes("PaneModal"), true);
    assert.equal(/Settings[\s\S]{0,400}Dialog/.test(desk), false);
  });
});
