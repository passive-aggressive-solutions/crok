import { spawnSync } from "node:child_process";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { useClientNow } from "../components/use-client-now.ts";
import {
  calendarDay,
  clockFace,
  formatDeviceDateTime,
  formatDropExpiry,
  formatIsoWeekday,
  formatLocalDate,
  formatLocalTime,
  formatZonedTime,
  greetingLocal,
  localCalendarDay,
} from "./clock-time.ts";

/** 1:49 PM UTC on a Friday in October. In Eastern (EDT) that is 9:49 AM. */
const REPORTED = new Date("2026-10-16T13:49:00.000Z");

function clean(s: string): string {
  return s.replace(/[\u202f\u00a0]/g, " ");
}

describe("homepage clock uses the device clock", () => {
  it("formats with the local clock and does not pass a time zone", () => {
    assert.equal(
      formatLocalTime(REPORTED, false),
      clean(REPORTED.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: true })),
    );
    assert.equal(
      formatLocalTime(REPORTED, true),
      clean(REPORTED.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: false })),
    );
    assert.equal(
      formatLocalDate(REPORTED, { weekday: "long", month: "long", day: "numeric" }),
      clean(REPORTED.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })),
    );
    assert.equal(greetingLocal(REPORTED), greetingFromHour(REPORTED.getHours()));
    assert.equal(localCalendarDay(REPORTED), isoLocal(REPORTED));
  });

  it("stamps an instant in device local time and never names UTC", () => {
    assert.doesNotMatch(formatDeviceDateTime.toString(), /timeZone/);
    const script = `
      import { formatDeviceDateTime } from ${JSON.stringify(new URL("./clock-time.ts", import.meta.url).href)};
      const at = new Date("2026-10-24T16:46:00.000Z");
      process.stdout.write(formatDeviceDateTime(at));
    `;
    const eastern = runInZone(script, "America/New_York");
    const utc = runInZone(script, "UTC");
    assert.equal(eastern, "Oct 24, 2026, 12:46 PM");
    assert.equal(utc, "Oct 24, 2026, 4:46 PM");
    assert.doesNotMatch(eastern, /\bUTC\b/);
    assert.doesNotMatch(utc, /\bUTC\b/);
    assert.notEqual(eastern, utc);
  });

  it("stamps a drop expiry in device local time and never names UTC", () => {
    assert.doesNotMatch(formatDropExpiry.toString(), /timeZone/);
    assert.equal(formatDropExpiry(new Date("not-a-date")), "");
    const script = `
      import { formatDropExpiry } from ${JSON.stringify(new URL("./clock-time.ts", import.meta.url).href)};
      const at = new Date("2026-10-24T16:46:00.000Z");
      process.stdout.write(formatDropExpiry(at));
    `;
    const eastern = runInZone(script, "America/New_York");
    const utc = runInZone(script, "UTC");
    assert.equal(eastern, "Oct 24, 12:46 PM");
    assert.equal(utc, "Oct 24, 4:46 PM");
    assert.doesNotMatch(eastern, /\bUTC\b/);
    assert.doesNotMatch(utc, /\bUTC\b/);
    assert.notEqual(eastern, utc);
  });

  it("follows the device zone: Eastern shows 9:49 AM, UTC shows 1:49 PM", () => {
    const script = `
      import { formatLocalTime, greetingLocal, formatLocalDate } from ${JSON.stringify(new URL("./clock-time.ts", import.meta.url).href)};
      const at = new Date("2026-10-16T13:49:00.000Z");
      process.stdout.write([formatLocalTime(at, false), greetingLocal(at), formatLocalDate(at, { weekday: "long", month: "long", day: "numeric" })].join("|"));
    `;
    const eastern = runInZone(script, "America/New_York");
    const utc = runInZone(script, "UTC");
    assert.equal(eastern, "9:49 AM|Good morning|Friday, October 16");
    assert.equal(utc, "1:49 PM|Good afternoon|Friday, October 16");
    assert.notEqual(eastern.split("|")[0], utc.split("|")[0]);
  });

  it("keeps a chosen second zone even when the device zone is UTC", () => {
    const script = `
      import { clockFace } from ${JSON.stringify(new URL("./clock-time.ts", import.meta.url).href)};
      const at = new Date("2026-10-16T15:30:00.000Z");
      const face = clockFace(at, { tz2: "Asia/Tokyo", label2: "", hour24: false });
      process.stdout.write(face.time + "|" + face.second.time + "|" + face.second.weekday + "|" + face.second.label);
    `;
    assert.equal(runInZone(script, "UTC"), "3:30 PM|12:30 AM|Sat|Tokyo");
    assert.equal(runInZone(script, "America/New_York"), "11:30 AM|12:30 AM|Sat|Tokyo");
  });

  it("names the second zone's weekday only when that civil day differs from the device", () => {
    const same = clockFace(REPORTED, { tz2: "UTC", label2: "Shop", hour24: false });
    if (localCalendarDay(REPORTED) === calendarDay(REPORTED, "UTC")) {
      assert.equal(same.second?.weekday, "");
    }
    assert.equal(same.second?.label, "Shop");
    assert.equal(same.second?.time, formatZonedTime(REPORTED, "UTC", false));
  });

  it("reads a civil date's weekday without using the device zone", () => {
    assert.equal(formatIsoWeekday("2026-10-16"), "Fri");
    assert.equal(formatIsoWeekday("2026-10-16", "long"), "Friday");
    assert.equal(formatIsoWeekday("not-a-date"), "not-a-date");
  });

  it("renders no time text on the server", () => {
    function Probe() {
      const now = useClientNow(1000);
      return createElement(
        "div",
        { "data-ready": now ? "true" : "false", "data-testid": "clock" },
        now ? formatLocalTime(now, false) : "–:–",
      );
    }
    const html = renderToString(createElement(Probe));
    assert.match(html, /data-ready="false"/);
    assert.match(html, /–:–/);
    assert.doesNotMatch(html, /\d{1,2}:\d{2}/);
    assert.doesNotMatch(html, /\bAM\b|\bPM\b/);
  });
});

function greetingFromHour(h: number): string {
  if (h < 5) return "Working late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

function isoLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function runInZone(script: string, tz: string): string {
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script],
    { env: { ...process.env, TZ: tz }, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
