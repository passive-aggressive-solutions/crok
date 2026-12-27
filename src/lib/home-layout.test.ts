import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ON,
  LAYOUT_JSON_MAX,
  LAYOUT_VERSION,
  LINKS_MAX,
  NOTE_MAX,
  WIDGET_IDS,
  defaultLayout,
  isTimeZone,
  moveWidget,
  normalizeUrl,
  sanitizePlace,
  setWidgetOn,
  setWidgetSettings,
  validateLayout,
} from "./home-layout.ts";
import { describeWeather, parseWeather } from "./weather.ts";

describe("default layout", () => {
  it("turns on Weather, Quick links, Feedback, Settings in that order", () => {
    const l = defaultLayout();
    assert.deepEqual(
      l.widgets.filter((w) => w.on).map((w) => w.id),
      ["weather", "links", "feedback", "settings"],
    );
    assert.deepEqual([...DEFAULT_ON], ["weather", "links", "feedback", "settings"]);
    assert.deepEqual([...WIDGET_IDS], ["weather", "clock", "links", "feedback", "notes", "settings"]);
    assert.equal(l.v, LAYOUT_VERSION);
    assert.deepEqual(new Set(l.widgets.map((w) => w.id)), new Set(WIDGET_IDS));
    assert.equal(l.settings.weather.units, "F");
    assert.equal(l.settings.weather.location, null);
  });
  it("is what null, garbage and a missing widgets list give", () => {
    for (const raw of [null, undefined, 42, "x", [], {}, { widgets: "nope" }]) {
      assert.deepEqual(validateLayout(raw), defaultLayout());
    }
  });
  it("returns fresh objects (editing one does not change the defaults)", () => {
    const a = defaultLayout();
    a.settings.links.links.push({ name: "x", url: "https://x.test/" });
    assert.equal(defaultLayout().settings.links.links.length, 0);
  });
});

describe("validateLayout", () => {
  it("drops unknown and duplicate widgets and appends missing ones switched off", () => {
    const l = validateLayout({
      v: LAYOUT_VERSION,
      widgets: [
        { id: "notes", on: true },
        { id: "hack", on: true },
        { id: "notes", on: false },
        { id: "weather", on: "yes" },
      ],
    });
    assert.deepEqual(l.widgets.slice(0, 2), [
      { id: "notes", on: true },
      { id: "weather", on: false },
    ]);
    assert.equal(l.widgets.length, WIDGET_IDS.length);
    assert.ok(l.widgets.slice(2).every((w) => !w.on));
  });
  it("keeps only http(s) quick links, fills names, caps the count", () => {
    const links = [
      { name: "Good", url: "https://example.com/a" },
      { name: "", url: "example.org" },
      { name: "JS", url: "javascript:alert(1)" },
      { name: "Data", url: "data:text/html,hi" },
      { name: "File", url: "file:///etc/passwd" },
      { name: "Creds", url: "https://user:pw@example.com" },
      { name: "Bad", url: "not a url at all" },
      ...Array.from({ length: 40 }, (_, i) => ({ name: `n${i}`, url: `http://h${i}.test/` })),
    ];
    const l = validateLayout({ widgets: [], settings: { links: { links } } });
    const got = l.settings.links.links;
    assert.equal(got.length, LINKS_MAX);
    assert.deepEqual(got[0], { name: "Good", url: "https://example.com/a" });
    assert.deepEqual(got[1], { name: "example.org", url: "https://example.org/" });
    assert.ok(got.every((x) => /^https?:\/\//.test(x.url)));
  });
  it("clips notes to the size limit", () => {
    const l = validateLayout({ widgets: [], settings: { notes: { text: "a".repeat(NOTE_MAX + 50) } } });
    assert.equal(l.settings.notes.text.length, NOTE_MAX);
    assert.equal(validateLayout({ widgets: [], settings: { notes: { text: 7 } } }).settings.notes.text, "");
  });
  it("validates weather location and units", () => {
    const ok = validateLayout({
      widgets: [],
      settings: { weather: { units: "C", location: { name: "Atlanta", lat: 33.74901234, lon: -84.38798, tz: "America/New_York" } } },
    });
    assert.equal(ok.settings.weather.units, "C");
    assert.deepEqual(ok.settings.weather.location, { name: "Atlanta", lat: 33.749, lon: -84.388, tz: "America/New_York" });
    for (const location of [{ lat: 91, lon: 0 }, { lat: "1", lon: 2 }, { lat: 1 }, "Atlanta"]) {
      const l = validateLayout({ widgets: [], settings: { weather: { units: "K", location } } });
      assert.equal(l.settings.weather.location, null);
      assert.equal(l.settings.weather.units, "F");
    }
    assert.equal(sanitizePlace({ lat: 1, lon: 2, tz: "Mars/Base" })?.tz, undefined);
    assert.equal(sanitizePlace({ lat: 1, lon: 2 })?.name, "My location");
  });
  it("validates the clock's second time zone", () => {
    assert.ok(isTimeZone("Europe/London"));
    assert.ok(!isTimeZone("Not/AZone"));
    const good = validateLayout({ widgets: [], settings: { clock: { tz2: "Asia/Tokyo", label2: "Tokyo office", hour24: true } } });
    assert.deepEqual(good.settings.clock, { tz2: "Asia/Tokyo", label2: "Tokyo office", hour24: true });
    const bad = validateLayout({ widgets: [], settings: { clock: { tz2: "Nowhere", label2: "x", hour24: "yes" } } });
    assert.deepEqual(bad.settings.clock, { tz2: "", label2: "", hour24: false });
  });
  it("drops unknown setting keys", () => {
    const l = validateLayout({ widgets: [], settings: { bogus: { a: 1 } } });
    assert.ok(!("bogus" in l.settings));
  });
  it("drops the removed My Files and Office documents widgets from saved layouts", () => {
    const saved = {
      v: 1,
      widgets: [
        { id: "weather", on: true },
        { id: "files", on: true },
        { id: "office", on: true },
        { id: "links", on: true },
        { id: "settings", on: true },
        { id: "clock", on: false },
        { id: "notes", on: false },
      ],
      settings: { files: { count: 6 }, office: { count: 4 }, notes: { text: "keep me" } },
    };
    const l = validateLayout(saved);
    assert.deepEqual(
      l.widgets.filter((w) => w.on).map((w) => w.id),
      ["weather", "links", "feedback", "settings"],
    );
    assert.equal(l.widgets.length, WIDGET_IDS.length);
    assert.ok(l.widgets.every((w) => (WIDGET_IDS as readonly string[]).includes(w.id)));
    assert.ok(!("files" in l.settings) && !("office" in l.settings));
    assert.equal(l.settings.notes.text, "keep me");
  });
  it("switches Feedback on once for layouts saved before it existed", () => {
    const v1 = {
      v: 1,
      widgets: [
        { id: "clock", on: true },
        { id: "links", on: true },
        { id: "weather", on: false },
        { id: "notes", on: true },
        { id: "settings", on: false },
      ],
    };
    const l = validateLayout(v1);
    assert.equal(l.v, LAYOUT_VERSION);
    assert.deepEqual(
      l.widgets.map((w) => `${w.id}:${w.on ? "on" : "off"}`),
      ["clock:on", "links:on", "feedback:on", "weather:off", "notes:on", "settings:off"],
    );
    // Without Quick links in the saved list it goes at the end.
    const noLinks = validateLayout({ v: 1, widgets: [{ id: "weather", on: true }] });
    assert.deepEqual(noLinks.widgets.find((w) => w.id === "feedback"), { id: "feedback", on: true });
    // Once saved at v2, turning it off sticks, and so does where it was moved.
    const off = setWidgetOn(moveWidget(l, 2, 0), "feedback", false);
    const again = validateLayout(JSON.parse(JSON.stringify(off)));
    assert.deepEqual(again.widgets[0], { id: "feedback", on: false });
    assert.deepEqual(again, off);
  });
  it("round-trips through JSON unchanged and stays under the size cap", () => {
    let l = defaultLayout();
    l = setWidgetSettings(l, "notes", { text: "x".repeat(NOTE_MAX) });
    l = setWidgetSettings(l, "links", {
      links: Array.from({ length: LINKS_MAX }, (_, i) => ({ name: "n".repeat(60), url: `https://example.com/${"p".repeat(200)}${i}` })),
    });
    const again = validateLayout(JSON.parse(JSON.stringify(l)));
    assert.deepEqual(again, l);
    assert.ok(JSON.stringify(l).length < LAYOUT_JSON_MAX);
  });
});

describe("layout edits", () => {
  it("moves, toggles and sanitizes settings", () => {
    const l = defaultLayout();
    const moved = moveWidget(l, 0, 2);
    assert.deepEqual(moved.widgets.slice(0, 3).map((w) => w.id), ["links", "feedback", "weather"]);
    assert.equal(moveWidget(l, 0, 99), l);
    const on = setWidgetOn(l, "notes", true);
    assert.ok(on.widgets.find((w) => w.id === "notes")?.on);
    const s = setWidgetSettings(l, "links", { links: [{ name: "x", url: "ftp://x" }] });
    assert.deepEqual(s.settings.links.links, []);
  });
  it("normalizeUrl only yields http(s)", () => {
    assert.equal(normalizeUrl("crok.us.com/me"), "https://crok.us.com/me");
    assert.equal(normalizeUrl("http://a.test"), "http://a.test/");
    assert.equal(normalizeUrl("javascript:alert(1)"), null);
    assert.equal(normalizeUrl("mailto:a@b.c"), null);
    assert.equal(normalizeUrl(""), null);
    assert.equal(normalizeUrl(5), null);
  });
});

describe("weather helpers", () => {
  it("maps WMO codes", () => {
    assert.equal(describeWeather(0).kind, "clear");
    assert.equal(describeWeather(3).label, "Overcast");
    assert.equal(describeWeather(63).kind, "rain");
    assert.equal(describeWeather(75).kind, "snow");
    assert.equal(describeWeather(95).kind, "storm");
  });
  it("parses an Open-Meteo answer and rejects an empty one", () => {
    const w = parseWeather({
      timezone: "America/New_York",
      current: { temperature_2m: 65.6, apparent_temperature: 64.9, weather_code: 3, wind_speed_10m: 13.9, relative_humidity_2m: 95, is_day: 1 },
      daily: {
        time: ["2026-10-10", "2026-10-11"],
        weather_code: [63, 3],
        temperature_2m_max: [66.3, 66.7],
        temperature_2m_min: [58.1, 57],
        precipitation_probability_max: [90, null],
      },
    });
    assert.equal(w.now.temp, 65.6);
    assert.equal(w.days.length, 2);
    assert.equal(w.days[1].rain, null);
    assert.throws(() => parseWeather({}));
  });
});
