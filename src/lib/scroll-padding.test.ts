import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("focused fields clear the sticky header", () => {
  it("pads document scroll by the measured header height", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    assert.match(
      css,
      /html \{[^}]*overflow-y:\s*scroll;[^}]*scroll-padding-top:\s*calc\(var\(--app-header,\s*0px\)\s*\+\s*var\(--sticky-top,\s*0px\)\);[^}]*scroll-padding-bottom:\s*calc\(var\(--sticky-bottom,\s*0px\)\s*\+\s*var\(--phone-save-bar,\s*0px\)\s*\+\s*var\(--mint-panel,\s*0px\)\);/,
    );
    assert.match(shell, /setProperty\("--app-header", `\$\{el\.getBoundingClientRect\(\)\.height\}px`\)/);
    assert.match(shell, /sticky top-0/);
  });

  it("sits Revisions, Save, Discard, and Search beside the estimate identity", () => {
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    const page = readFileSync(join(import.meta.dirname, "..", "routes", "jobs.$ref.tsx"), "utf8");
    const bar = shell.slice(shell.indexOf('data-testid="desktop-top-bar"'), shell.indexOf("<MobileNavBar"));
    const identity = bar.slice(bar.indexOf('id="estimate-identity-host"'), bar.indexOf('data-testid="desktop-header-actions"'));
    const actions = bar.slice(bar.indexOf('data-testid="desktop-header-actions"'), bar.indexOf("</div>", bar.indexOf("<CommandLaunch")));
    assert.match(identity, /id="estimate-identity-host"/);
    assert.match(identity, /peer/);
    assert.match(identity, /min-w-0/);
    assert.match(identity, /max-w-full/);
    assert.match(identity, /flex-1/);
    assert.match(identity, /empty:hidden/);
    assert.doesNotMatch(identity, /mr-auto/);
    assert.match(actions, /ml-auto/);
    assert.match(actions, /shrink-0/);
    assert.match(actions, /id="estimate-revisions-desktop"/);
    assert.match(actions, /id="estimate-save-desktop"/);
    assert.ok(actions.indexOf("estimate-revisions-desktop") < actions.indexOf("estimate-save-desktop"));
    assert.ok(actions.indexOf("estimate-save-desktop") < actions.indexOf("<CommandLaunch"));
    const saveBar = readFileSync(join(import.meta.dirname, "..", "components", "save", "sticky-save-bar.tsx"), "utf8");
    assert.match(saveBar, /estimate-save-desktop/);
    assert.match(saveBar, /estimate-save-phone/);
    assert.doesNotMatch(saveBar, /estimate-save-mobile/);
    assert.match(page, /getElementById\("estimate-identity-host"\)/);
    assert.match(page, /getElementById\("estimate-revisions-desktop"\)/);
    assert.match(page, /useDesktopSlot\("estimate-tabs-host"\)/);
    const identityAt = bar.indexOf('id="estimate-identity-host"');
    const actionsAt = bar.indexOf('data-testid="desktop-header-actions"');
    const tabsAt = bar.indexOf('id="estimate-tabs-host"');
    assert.ok(identityAt >= 0 && actionsAt > identityAt && tabsAt > actionsAt, "desk tabs sit under the job line");
    assert.match(bar.slice(tabsAt, tabsAt + 200), /empty:hidden/);
    const copy = page.slice(page.indexOf("function EstimateIdentity"), page.indexOf("function JobHeader"));
    // One row while the top bar is wide; below that the status chips may wrap under the names.
    assert.match(copy, /@min-\[80rem\]\/topbar:flex-nowrap/);
    assert.match(copy, /text-xs font-semibold/);
    assert.match(copy, /truncate/);
  });

  it("keeps Revisions, Save, Discard, and Search inside the page column", () => {
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    assert.match(shell, /const PAGE_COLUMN = "w-full min-w-0 max-w-\[88rem\]"/);
    const bar = shell.slice(shell.indexOf('data-testid="desktop-top-bar"'), shell.indexOf("<MobileNavBar"));
    const columnAt = bar.indexOf("PAGE_COLUMN");
    const actionsAt = bar.indexOf('data-testid="desktop-header-actions"');
    assert.ok(columnAt >= 0 && actionsAt > columnAt, "header actions sit inside the page column");
    const column = bar.slice(columnAt, actionsAt);
    assert.match(column, /px-3/);
    assert.match(column, /sm:px-4/);
    assert.doesNotMatch(bar.slice(0, columnAt), /ml-auto|max-w-\[88rem\]/);
    const actions = bar.slice(actionsAt, bar.indexOf("</div>", bar.indexOf("<CommandLaunch")));
    assert.match(actions, /ml-auto/);
    assert.match(actions, /estimate-revisions-desktop/);
    assert.match(actions, /estimate-save-desktop/);
    assert.match(actions, /<CommandLaunch/);
    const main = shell.slice(shell.indexOf("<main"), shell.indexOf("</main>"));
    assert.match(main, /PAGE_COLUMN/);
    assert.match(main, /px-3 sm:px-4/);
  });
});
