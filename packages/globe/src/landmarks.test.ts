import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMMON_LANDMARK_INDICATOR,
  COUNTRY_LANDMARKS,
  IGNORED_REGION_CODES,
  US_STATE_LANDMARKS,
  filterViewerLandmarks,
  formatLandmarkLabel,
  resolveLandmark,
} from "./landmarks.ts";
import { CROK_GLOBE_TAG, defineCrokGlobeElement, parseViewerRegionsPayload } from "./element.ts";

describe("@crok/globe landmarks catalog", () => {
  it("resolves major countries to recognizable public landmarks", () => {
    const cases: Array<[string, string]> = [
      ["CH", "Swiss Alps"],
      ["JP", "Mount Fuji"],
      ["FR", "Mont Blanc"],
      ["GB", "Stonehenge"],
      ["AU", "Uluru"],
      ["CA", "Banff / Canadian Rockies"],
      ["DE", "Black Forest"],
      ["IT", "Dolomites"],
      ["BR", "Iguazu Falls"],
      ["IN", "Himalayas"],
    ];
    for (const [code, expectedName] of cases) {
      const hit = resolveLandmark({ country: code });
      assert.ok(hit, `expected landmark for ${code}`);
      assert.equal(hit.code, code);
      assert.equal(hit.name, expectedName);
      assert.ok(Number.isFinite(hit.lat) && Number.isFinite(hit.lng));
    }
  });

  it("normalizes lowercase and whitespace on country and region codes", () => {
    const ch = resolveLandmark({ country: "  ch " });
    assert.equal(ch?.name, "Swiss Alps");
    const ky = resolveLandmark({ country: " us ", region: " ky " });
    assert.equal(ky?.code, "US-KY");
    assert.equal(ky?.name, "Mammoth Cave");
    const prefixed = resolveLandmark({ country: "US", region: "us-ca" });
    assert.equal(prefixed?.code, "US-CA");
    assert.equal(prefixed?.name, "Yosemite Valley");
  });

  it("covers all 50 US states plus DC", () => {
    const keys = Object.keys(US_STATE_LANDMARKS);
    assert.equal(keys.length, 51);
    assert.ok(US_STATE_LANDMARKS["US-DC"]);
    assert.ok(US_STATE_LANDMARKS["US-TX"]);
    assert.ok(US_STATE_LANDMARKS["US-WA"]);
    assert.ok(US_STATE_LANDMARKS["US-NY"]);
  });

  it("includes US-NY visitors and points strictly to Statue of Liberty with no state label", () => {
    for (const input of [
      { country: "US", region: "NY" },
      { country: "us", region: "ny" },
      { country: "US", region: "US-NY" },
    ]) {
      const entry = resolveLandmark(input);
      assert.ok(entry, "US-NY must be included, not suppressed");
      assert.equal(entry.code, "US-NY");
      assert.equal(entry.name, "Statue of Liberty");
      assert.equal(entry.lat, 40.6892);
      assert.equal(entry.lng, -74.0445);
      assert.equal(entry.kind, "landmark");
      assert.equal(/new york/i.test(entry.name), false, "must not mention New York in name");
    }

    const pins = filterViewerLandmarks([{ country: "US", region: "NY", count: 3 }]);
    assert.equal(pins.length, 1);
    const pin = pins[0]!;
    assert.equal(pin.code, "US-NY");
    assert.equal(pin.label, "Statue of Liberty");
    assert.equal(pin.lat, 40.6892);
    assert.equal(pin.lng, -74.0445);
    assert.equal(pin.indicator, COMMON_LANDMARK_INDICATOR);
    assert.equal(pin.count, 3);
    assert.equal(/new york/i.test(pin.label), false);
    assert.equal(/new york/i.test(formatLandmarkLabel(pin)), false);
  });

  it("falls back to US country landmark when US region is omitted or unknown", () => {
    const noRegion = resolveLandmark({ country: "US" });
    assert.equal(noRegion?.code, "US");
    assert.equal(noRegion?.name, COUNTRY_LANDMARKS.US?.name);

    const unknownRegion = resolveLandmark({ country: "US", region: "ZZ" });
    assert.equal(unknownRegion?.code, "US");
  });

  it("ignores unknown, Tor, anonymous proxy, and satellite codes", () => {
    for (const code of IGNORED_REGION_CODES) {
      assert.equal(resolveLandmark({ country: code }), null, `${code} must be ignored`);
    }
    assert.equal(resolveLandmark({ country: "" }), null);
    assert.equal(resolveLandmark({ country: "ZZ" }), null);
    assert.equal(resolveLandmark(null), null);
    assert.equal(resolveLandmark(undefined), null);

    const pins = filterViewerLandmarks([
      { country: "XX", count: 5 },
      { country: "T1", count: 2 },
      { country: "A1", count: 1 },
      { country: "CH", count: 4 },
    ]);
    assert.equal(pins.length, 1);
    assert.equal(pins[0]?.code, "CH");
  });

  it("aggregates counts, uses one common indicator, and strips all extraneous metadata", () => {
    const dirtyInput = [
      { country: "CH", count: 2, ip: "198.51.100.1", userAgent: "Mozilla/5.0", rawLat: 47.37, rawLng: 8.54 },
      { country: "ch", count: 3, cookie: "sid=secret" },
      { country: "US", region: "NY", count: 1, ip: "203.0.113.9" },
      { country: "JP", count: 0 },
    ] as unknown as Parameters<typeof filterViewerLandmarks>[0];

    const pins = filterViewerLandmarks(dirtyInput);
    assert.equal(pins.length, 2);
    assert.deepEqual(
      pins.map((p) => p.code),
      ["CH", "US-NY"],
    );
    for (const pin of pins) {
      assert.equal(pin.indicator, "common");
      assert.deepEqual(Object.keys(pin).sort(), ["code", "count", "indicator", "label", "lat", "lng"]);
      assert.equal("ip" in pin, false);
      assert.equal("userAgent" in pin, false);
      assert.equal("cookie" in pin, false);
      assert.equal("rawLat" in pin, false);
    }
    assert.equal(pins[0]?.count, 5);
    assert.equal(pins[1]?.label, "Statue of Liberty");
  });
});

describe("@crok/globe/element helpers", () => {
  it("parses both array and { regions } payloads while dropping metadata", () => {
    const fromArray = parseViewerRegionsPayload([
      { country: "CH", count: 2, ip: "1.2.3.4" },
      { country: "US", region: "NY", count: 1, ua: "test" },
    ]);
    assert.deepEqual(fromArray, [
      { country: "CH", region: null, count: 2 },
      { country: "US", region: "NY", count: 1 },
    ]);

    const fromWrapped = parseViewerRegionsPayload({
      regions: [{ country: "JP" }, null, "bad"],
    });
    assert.deepEqual(fromWrapped, [{ country: "JP", region: null, count: undefined }]);
  });

  it("is safe to call defineCrokGlobeElement in SSR/Node without customElements", () => {
    assert.equal(CROK_GLOBE_TAG, "crok-globe");
    assert.doesNotThrow(() => defineCrokGlobeElement());
  });
});
