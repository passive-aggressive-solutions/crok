import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nwsCode, parseNws, parseOpenMeteo, validCoords, weatherKey } from "./weather-core.ts";

const p = (startTime: string, isDaytime: boolean, temperature: number, shortForecast: string, rain: number | null = null) => ({
  startTime, isDaytime, temperature, temperatureUnit: "F", windSpeed: "10 mph", shortForecast,
  probabilityOfPrecipitation: { value: rain }, relativeHumidity: { value: 60 },
});

describe("weather core", () => {
  it("parses an NWS forecast into the card shape", () => {
    const daily = { properties: { periods: [
      p("2026-10-15T06:00:00-04:00", true, 72, "Sunny", 5),
      p("2026-10-15T18:00:00-04:00", false, 50, "Clear"),
      p("2026-10-16T06:00:00-04:00", true, 65, "Chance Rain Showers", 40),
      p("2026-10-16T18:00:00-04:00", false, 48, "Mostly Cloudy", 20),
    ] } };
    const hourly = { properties: { periods: [p("2026-10-15T08:00:00-04:00", true, 61, "Partly Sunny")] } };
    const w = parseNws(daily, hourly, "America/Kentucky/Louisville", "F");
    assert.equal(w.now.temp, 61);
    assert.equal(w.now.wind, 10);
    assert.equal(w.now.humidity, 60);
    assert.equal(w.days.length, 2);
    assert.deepEqual(w.days[0], { date: "2026-10-15", code: 0, hi: 72, lo: 50, rain: 5 });
    assert.equal(w.days[1]!.code, 80);
    assert.equal(w.days[1]!.rain, 40);
    assert.equal(parseNws(daily, hourly, "UTC", "C").now.temp, 16.1);
  });
  it("rejects an empty NWS answer", () => {
    assert.throws(() => parseNws({}, {}, "UTC", "F"));
  });
  it("maps NWS text to WMO codes", () => {
    assert.equal(nwsCode("Slight Chance Thunderstorms"), 95);
    assert.equal(nwsCode("Light Snow"), 73);
    assert.equal(nwsCode("Patchy Fog"), 45);
    assert.equal(nwsCode("Mostly Sunny"), 2);
  });
  it("still parses Open-Meteo", () => {
    assert.equal(parseOpenMeteo({ current: { temperature_2m: 70 }, daily: { time: [] } }).now.temp, 70);
  });
  it("keys and validates coordinates", () => {
    assert.equal(weatherKey(38.18123, -85.4567, "F"), "38.18,-85.46,F");
    assert.ok(validCoords(38.18, -85.46));
    assert.ok(!validCoords(Number.NaN, 0));
    assert.ok(!validCoords(91, 0));
  });
});
