import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  COMMON_US_TIME_ZONES,
  filterTimeZones,
  formatOfficeClock,
  formatOfficeZoneLabel,
  isRemoteOfficeZone,
  listTimeZones,
  normalizeTimeZone,
} from "./time-zones.ts";

const root = join(import.meta.dirname, "..", "..");

describe("office time zones", () => {
  it("lists common US zones first", () => {
    const listed = listTimeZones([
      "Europe/Paris",
      "America/Chicago",
      "Pacific/Honolulu",
      "America/New_York",
      "UTC",
    ]);
    assert.deepEqual(listed.slice(0, 3), [
      "America/New_York",
      "America/Chicago",
      "Pacific/Honolulu",
    ]);
    assert.equal(listed.at(-1), "UTC");
    assert.ok(listed.indexOf("Europe/Paris") > listed.indexOf("Pacific/Honolulu"));
    assert.deepEqual(listTimeZones([]), [...COMMON_US_TIME_ZONES]);
  });

  it("filters without dropping the US-first order", () => {
    const zones = listTimeZones([
      "America/New_York",
      "America/Chicago",
      "Europe/London",
      "America/Los_Angeles",
    ]);
    assert.deepEqual(filterTimeZones(zones, "america"), [
      "America/New_York",
      "America/Chicago",
      "America/Los_Angeles",
    ]);
    assert.deepEqual(filterTimeZones(zones, "new york"), ["America/New_York"]);
  });

  it("formats an office clock in that zone", () => {
    const instant = new Date("2026-10-22T16:24:00.000Z");
    assert.equal(formatOfficeClock(instant, "America/New_York"), "12:24 PM EDT");
    assert.equal(formatOfficeClock(instant, "America/Chicago"), "11:24 AM CDT");
    assert.equal(formatOfficeZoneLabel("America/New_York", instant), "New York · EDT");
    assert.equal(formatOfficeClock(instant, "Not/AZone"), "—");
    assert.equal(normalizeTimeZone(""), "America/New_York");
    assert.equal(normalizeTimeZone("America/Phoenix"), "America/Phoenix");
    assert.equal(isRemoteOfficeZone("America/Chicago", "America/New_York"), true);
    assert.equal(isRemoteOfficeZone("America/New_York", "America/New_York"), false);
  });

  it("leaves the device clock and time entry alone", () => {
    const clock = readFileSync(join(root, "src/lib/clock-time.ts"), "utf8");
    const sheet = readFileSync(join(root, "src/components/time-sheet.tsx"), "utf8");
    const mobile = readFileSync(join(root, "src/components/time-mobile.tsx"), "utf8");
    for (const source of [clock, sheet, mobile]) {
      assert.doesNotMatch(source, /formatOfficeClock|OfficeClock|time-zones/);
    }
    const field = readFileSync(join(root, "src/routes/field.index.tsx"), "utf8");
    const schedule = readFileSync(join(root, "src/routes/jobs.$ref.tsx"), "utf8");
    assert.match(field, /remoteOnly/);
    assert.match(schedule, /schedule-office-zone/);
    assert.match(schedule, /officeTimeZone/);
  });
});
