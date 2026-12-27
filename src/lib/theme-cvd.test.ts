import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { PALETTE_1, PALETTES, THEME_SLOTS, contrastRatio, paletteFor, themeBootScript } from "./theme.ts";
import {
  OKABE,
  PALETTE_SAFE_BASE,
  RAIL_CVD,
  CVD_MATRIX,
  cvdPtoColor,
  cvdScheduleColor,
  deltaE,
  hueChroma,
  presentTheme,
  readColorBlind,
  simulateCvd,
  unsafeAccent,
  type CvdKind,
} from "./theme-cvd.ts";
import { loadUserTheme, saveUserTheme, themeCustomJson, themeFromRow } from "./theme-prefs.ts";

const PAIRS = ["bg", "surface", "raised"] as const;

function isGreen(hex: string): boolean {
  const { hue, chroma } = hueChroma(hex);
  const deg = (hue + 360) % 360;
  return chroma > 0.04 && deg > 115 && deg < 200;
}

describe("color-blind safe overlay", () => {
  it("keeps Graphite as slot 1 and adds a safe tile without renumbering", () => {
    assert.deepEqual(THEME_SLOTS.slice(0, 6), ["1", "2", "3", "4", "5", "custom"]);
    assert.equal(THEME_SLOTS.at(-1), "safe");
    assert.equal(paletteFor("1").bg, PALETTE_1.bg);
    assert.equal(paletteFor("1").ok, PALETTE_1.ok);
    assert.notEqual(paletteFor("safe").bg, paletteFor("1").ok);
    assert.equal(presentTheme(PALETTE_1, false).palette.ok, PALETTE_1.ok);
  });

  it("remaps status colors on every shop palette and holds WCAG", () => {
    const palettes = [...Object.values(PALETTES), PALETTE_SAFE_BASE];
    for (const base of palettes) {
      const off = presentTheme(base, false);
      assert.equal(off.palette.ok, base.ok);
      const { palette, extras } = presentTheme(base, true);
      for (const key of ["ok", "warn", "danger", "assist"] as const) {
        assert.equal(isGreen(palette[key]), false, `${key} ${palette[key]}`);
        for (const ground of PAIRS) {
          const ratio = contrastRatio(palette[key], palette[ground]);
          assert.ok(ratio >= 3, `${key} on ${ground} ${ratio.toFixed(2)} ${palette[key]} / ${palette[ground]}`);
        }
        assert.ok(contrastRatio(palette[key], palette.bg) >= 4.5, palette[key]);
        assert.ok(contrastRatio(palette[key], palette.surface) >= 4.5, palette[key]);
        assert.ok(contrastRatio(palette.primaryFg, palette[key]) >= 3, `ink on ${key}`);
      }
      assert.ok(contrastRatio(palette.fg, palette.bg) >= 4.5);
      assert.ok(contrastRatio(palette.fg, palette.surface) >= 4.5);
      assert.ok(contrastRatio(palette.muted, palette.bg) >= 4.5, palette.muted);
      assert.ok(contrastRatio(palette.muted, palette.surface) >= 4.5, palette.muted);
      assert.ok(contrastRatio(palette.border, palette.bg) >= 3, palette.border);
      assert.ok(contrastRatio(palette.border, palette.surface) >= 3, palette.border);
      assert.ok(contrastRatio(palette.borderStrong, palette.bg) >= 3);
      assert.ok(contrastRatio(palette.primaryFg, palette.primary) >= 4.5, palette.primary);
      assert.equal(isGreen(extras.umber), false, extras.umber);
      assert.equal(isGreen(extras.pto), false);
      if (contrastRatio("#ffffff", palette.bg) > contrastRatio("#000000", palette.bg)) {
        assert.equal(unsafeAccent(extras.umber), false, extras.umber);
      }
      assert.notEqual(extras.pto.toLowerCase(), "#000000");
      for (const kind of Object.keys(CVD_MATRIX) as CvdKind[]) {
        const pairs: [string, string, string][] = [
          ["ok", palette.ok, palette.danger],
          ["warn", palette.warn, palette.danger],
          ["ok-warn", palette.ok, palette.warn],
        ];
        for (const [name, a, b] of pairs) {
          const gap = deltaE(simulateCvd(a, kind), simulateCvd(b, kind));
          assert.ok(gap >= 0.05, `${kind} ${name} ${gap.toFixed(3)} ${a} vs ${b}`);
        }
      }
    }
  });

  it("does not pair a green with a red, and schedule bars are not black", () => {
    const { palette } = presentTheme(PALETTE_1, true);
    assert.ok(deltaE(palette.ok, palette.danger) >= 0.08);
    for (let id = 0; id < 12; id += 1) {
      const fill = cvdScheduleColor(id);
      assert.equal(isGreen(fill), false, fill);
      const channels = fill.slice(1).match(/../g)!.map((part) => Number.parseInt(part, 16));
      assert.equal(channels.every((n) => n <= 48), false, fill);
    }
    assert.notEqual(cvdPtoColor().toLowerCase(), "#000000");
  });

  it("shifts shop-green and umber accents off green and brown", () => {
    assert.equal(unsafeAccent(PALETTES["4"].primary), true);
    assert.equal(unsafeAccent(PALETTES["5"].primary), true);
    assert.equal(unsafeAccent(PALETTES["1"].primary), false);
    const shop = presentTheme(PALETTES["4"], true).palette;
    const umber = presentTheme(PALETTES["5"], true).palette;
    assert.equal(unsafeAccent(shop.primary), false, shop.primary);
    assert.equal(unsafeAccent(umber.primary), false, umber.primary);
    assert.equal(shop.bg, PALETTES["4"].bg);
    assert.equal(umber.bg, PALETTES["5"].bg);
  });

  it("stores the switch in the existing theme JSON and round-trips it", async () => {
    assert.equal(readColorBlind({ colorBlind: true, bg: "#111111" }), true);
    assert.equal(readColorBlind({ bg: "#111111" }), false);
    const custom = { ...PALETTE_1, bg: "#112233" };
    const json = themeCustomJson(custom, true);
    const row = themeFromRow({ slot: "safe", custom: json });
    assert.equal(row.slot, "safe");
    assert.equal(row.colorBlind, true);
    assert.equal(row.custom.bg, "#112233");
    assert.equal(row.custom.ok, PALETTE_1.ok);
    const again = themeFromRow({ slot: "nope", custom: themeCustomJson(row.custom, false) });
    assert.equal(again.slot, "1");
    assert.equal(again.colorBlind, false);

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const migration = readFileSync(new URL("../../migrations/0021_user_theme.sql", import.meta.url), "utf8");
    await db.exec(migration);
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const saved = await saveUserTheme(sql, "person-1", { slot: "3", custom, colorBlind: true });
    assert.equal(saved.colorBlind, true);
    assert.equal(saved.slot, "3");
    const loaded = await loadUserTheme(sql, "person-1");
    assert.equal(loaded.colorBlind, true);
    assert.equal(loaded.slot, "3");
    assert.equal(loaded.custom.bg, "#112233");
    const kept = await saveUserTheme(sql, "person-1", { slot: "1", custom: loaded.custom, colorBlind: true });
    assert.equal(kept.slot, "1");
    assert.equal(kept.colorBlind, true);
    const other = await loadUserTheme(sql, "person-2");
    assert.equal(other.colorBlind, false);
    assert.equal(other.slot, "1");
  });

  it("paints the boot flag for a stored switch and leaves Graphite alone", () => {
    const script = themeBootScript();
    assert.match(script, /data-cvd/);
    assert.match(script, /--color-diff-add/);
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    assert.match(css, new RegExp(`--rail-bg: ${RAIL_CVD.bg}`));
    assert.match(css, new RegExp(`--rail-accent: ${RAIL_CVD.accent}`));
    assert.ok(contrastRatio(RAIL_CVD.ink, RAIL_CVD.bg) >= 4.5);
    assert.ok(contrastRatio(RAIL_CVD.muted, RAIL_CVD.bg) >= 4.5);
    assert.ok(contrastRatio(RAIL_CVD.accentInk, RAIL_CVD.accent) >= 4.5);
    assert.ok(contrastRatio(RAIL_CVD.accent, RAIL_CVD.bg) >= 3);
    assert.equal(unsafeAccent(RAIL_CVD.accent), false);
    assert.ok(Object.values(OKABE).includes("#0072B2" as (typeof OKABE)[keyof typeof OKABE]));
  });
});
