import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LEGACY_THEME_STORE, PALETTE_1, THEME_STORE, themeBootScript } from "./theme.ts";

type Store = Record<string, string>;

function boot(store: Store, pathname = "/me") {
  const data = { ...store };
  const style = {
    props: {} as Record<string, string>,
    backgroundColor: "",
    color: "",
    setProperty(name: string, value: string) {
      style.props[name] = value;
    },
  };
  const attrs: Record<string, string> = {};
  const localStorage = {
    getItem: (key: string) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key: string, value: string) => {
      data[key] = String(value);
    },
  };
  vm.runInNewContext(themeBootScript(), {
    location: { pathname },
    localStorage,
    document: {
      documentElement: {
        style,
        setAttribute(name: string, value: string) {
          attrs[name] = value;
        },
        removeAttribute(name: string) {
          delete attrs[name];
        },
      },
    },
    Array,
  });
  return { data, style, attrs };
}

const saved = JSON.stringify({ ...PALETTE_1, bg: "#112233", fg: "#eee8dc" });

describe("theme boot", () => {
  it("reads the CROK key and copies a missing one forward from the previous key", () => {
    assert.equal(THEME_STORE, "crok.theme.v1");
    assert.equal(LEGACY_THEME_STORE, "boss.theme.v1");
    const script = themeBootScript();
    assert.match(script, /crok\.theme\.v1/);
    assert.match(script, /setItem\(key,old\)/);
    const root = readFileSync(join(import.meta.dirname, "..", "routes", "__root.tsx"), "utf8");
    assert.match(root, /themeBootScript\(\)/);
    assert.doesNotMatch(root, /boss\.theme/);

    const current = boot({ [THEME_STORE]: saved, [LEGACY_THEME_STORE]: JSON.stringify({ bg: "#ffffff" }) });
    assert.equal(current.style.backgroundColor, "#112233");
    assert.equal(current.style.props["--color-bg"], "#112233");
    assert.equal(current.style.color, "#eee8dc");
    assert.equal(current.data[LEGACY_THEME_STORE], JSON.stringify({ bg: "#ffffff" }));

    const migrated = boot({ [LEGACY_THEME_STORE]: saved });
    assert.equal(migrated.data[THEME_STORE], saved);
    assert.equal(migrated.data[LEGACY_THEME_STORE], saved);
    assert.equal(migrated.style.backgroundColor, "#112233");
    assert.equal(migrated.style.props["--color-primary"], PALETTE_1.primary);

    const empty = boot({});
    assert.equal(empty.style.backgroundColor, "");
    assert.equal(THEME_STORE in empty.data, false);

    const marketing = boot({ [LEGACY_THEME_STORE]: saved }, "/");
    assert.equal(marketing.style.backgroundColor, "");
    assert.equal(THEME_STORE in marketing.data, false);
    assert.equal(marketing.data[LEGACY_THEME_STORE], saved);
  });
});
