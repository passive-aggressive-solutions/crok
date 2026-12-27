/**
 * Company map live tracked devices: the software-owner gate, normalization, and graceful failures.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import {
  mergeTrackedDevices,
  trackedDeviceDetail,
  trackedDeviceStale,
  trackedLastSeenText,
  validTrackedPoint,
} from "./company-map-traccar.ts";
import {
  clearTrackedCache,
  fetchTrackedDevices,
  loadTrackedDevices,
  trackedConfig,
} from "./company-map-traccar.server.ts";

const devices = [
  { id: 1, name: "Unit A", status: "online", lastUpdate: "2026-12-18T20:24:00Z", positionId: 11, attributes: { devicePassword: "x" } },
  { id: 2, name: "Unit B", status: "offline", lastUpdate: "2026-12-17T02:02:00Z", positionId: 0 },
  { id: 3, name: "Unit C", status: "online", lastUpdate: null, positionId: 13 },
  { id: 4, name: "", status: "weird", positionId: 14 },
];
const positions = [
  {
    id: 11,
    deviceId: 1,
    latitude: 10.5,
    longitude: 20.25,
    fixTime: "2026-12-18T20:23:50Z",
    accuracy: 12,
    speed: 3.5,
    course: 90,
    valid: true,
    attributes: { batteryLevel: 76.4, deviceToken: "push-secret-token" },
  },
  { id: 12, deviceId: 2, latitude: 11, longitude: 21, fixTime: "2026-12-17T02:00:00Z", attributes: { batteryLevel: "80" } },
  { id: 13, deviceId: 3, latitude: 0, longitude: 0, valid: true, attributes: {} },
  { id: 14, deviceId: 4, latitude: 200, longitude: 5, attributes: { batteryLevel: 150 } },
];

describe("tracked device normalization", () => {
  it("merges devices with their latest position and keeps each device's own name", () => {
    const out = mergeTrackedDevices(devices, positions);
    assert.deepEqual(out.map((d) => d.name), ["Device 4", "Unit A", "Unit B", "Unit C"]);
    const a = out.find((d) => d.id === 1)!;
    assert.equal(a.lat, 10.5);
    assert.equal(a.lng, 20.25);
    assert.equal(a.status, "online");
    assert.equal(a.lastUpdate, "2026-12-18T20:24:00.000Z");
    assert.equal(a.fixTime, "2026-12-18T20:23:50.000Z");
    assert.equal(a.accuracy, 12);
    assert.equal(a.speed, 3.5);
    assert.equal(a.course, 90);
    const b = out.find((d) => d.id === 2)!;
    assert.equal(b.lat, 11, "falls back to the position whose deviceId matches");
    assert.equal(b.status, "offline");
  });

  it("filters out invalid coordinates (0,0 and out of range) but keeps the device", () => {
    const out = mergeTrackedDevices(devices, positions);
    for (const id of [3, 4]) {
      const d = out.find((x) => x.id === id)!;
      assert.equal(d.lat, null);
      assert.equal(d.lng, null);
    }
    assert.equal(validTrackedPoint(91, 0), null);
    assert.equal(validTrackedPoint("1", "2")?.lng, 2);
    const invalid = mergeTrackedDevices([{ id: 9, name: "N", positionId: 90 }], [{ id: 90, deviceId: 9, latitude: 5, longitude: 5, valid: false }]);
    assert.equal(invalid[0].lat, null);
  });

  it("strips raw attributes and push tokens, and extracts only a numeric battery level", () => {
    const out = mergeTrackedDevices(devices, positions);
    const json = JSON.stringify(out);
    assert.ok(!json.includes("push-secret-token"));
    assert.ok(!json.includes("attributes"));
    assert.ok(!json.includes("devicePassword"));
    for (const d of out) {
      assert.deepEqual(Object.keys(d).sort(), [
        "accuracy",
        "batteryLevel",
        "course",
        "fixTime",
        "id",
        "lastUpdate",
        "lat",
        "lng",
        "name",
        "speed",
        "status",
      ]);
    }
    assert.equal(out.find((d) => d.id === 1)!.batteryLevel, 76);
    assert.equal(out.find((d) => d.id === 2)!.batteryLevel, null, "a string battery value is not trusted");
    assert.equal(out.find((d) => d.id === 4)!.batteryLevel, null, "out of range");
  });

  it("describes status, last seen in Eastern time, and battery", () => {
    const a = mergeTrackedDevices(devices, positions).find((d) => d.id === 1)!;
    assert.equal(trackedLastSeenText(a), "Dec 18, 3:24 PM ET");
    const now = Date.parse("2026-12-18T20:30:00Z");
    assert.equal(trackedDeviceStale(a, now), false);
    assert.match(trackedDeviceDetail(a, now), /^Online · Last seen Dec 18, 3:24 PM ET · Battery 76%$/);
    assert.equal(trackedDeviceStale(a, now + 60 * 60_000), true);
    const b = mergeTrackedDevices(devices, positions).find((d) => d.id === 2)!;
    assert.match(trackedDeviceDetail(b, now), /^Offline · /);
  });

  it("handles junk input", () => {
    assert.deepEqual(mergeTrackedDevices(null, "x"), []);
    assert.deepEqual(mergeTrackedDevices([null, 3, { id: -1 }], []), []);
  });
});

function fakeFetch(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  const calls: { url: string; auth: string }[] = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, auth: String((init.headers as Record<string, string>).authorization ?? "") });
    return handler(url, init);
  };
  return { calls, fn };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("tracked device server read", () => {
  beforeEach(() => clearTrackedCache());

  it("reports not configured when TRACCAR_URL or TRACCAR_TOKEN is unset, without calling out", async () => {
    const f = fakeFetch(() => json([]));
    for (const env of [{}, { TRACCAR_URL: "http://tracker.lan:8082" }, { TRACCAR_TOKEN: "t" }, { TRACCAR_URL: "ftp://x", TRACCAR_TOKEN: "t" }]) {
      assert.deepEqual(await fetchTrackedDevices(env, f.fn), { enabled: true, configured: false, devices: [] });
    }
    assert.equal(f.calls.length, 0);
    assert.equal(trackedConfig({ TRACCAR_URL: "http://u:p@tracker.lan", TRACCAR_TOKEN: "t" }).ok, false);
  });

  it("reads devices and positions with the bearer token and returns normalized devices", async () => {
    const f = fakeFetch((url) => json(url.endsWith("/api/devices") ? devices : positions));
    const r = await fetchTrackedDevices({ TRACCAR_URL: "http://tracker.lan:8082/", TRACCAR_TOKEN: "tok" }, f.fn);
    assert.equal(r.enabled, true);
    assert.ok(r.enabled && r.configured);
    assert.equal(r.devices.length, 4);
    assert.deepEqual(f.calls.map((c) => c.url).sort(), ["http://tracker.lan:8082/api/devices", "http://tracker.lan:8082/api/positions"]);
    assert.ok(f.calls.every((c) => c.auth === "Bearer tok"));
    assert.ok(!JSON.stringify(r).includes("tok"));
  });

  it("returns an error result, not a crash, when the tracking server is unreachable or refuses", async () => {
    const down = fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    });
    const r = await fetchTrackedDevices({ TRACCAR_URL: "http://tracker.lan:8082", TRACCAR_TOKEN: "tok" }, down.fn);
    assert.deepEqual(r, { enabled: true, configured: true, error: "The tracking server could not be reached.", devices: [] });
    const refused = fakeFetch(() => json({ error: "no" }, 401));
    const r2 = await fetchTrackedDevices({ TRACCAR_URL: "http://tracker.lan:8082", TRACCAR_TOKEN: "tok" }, refused.fn);
    assert.ok(r2.enabled && "error" in r2);
  });

  it("caches for 15 seconds", async () => {
    const f = fakeFetch((url) => json(url.endsWith("/api/devices") ? devices : positions));
    const env = { TRACCAR_URL: "http://tracker.lan:8082", TRACCAR_TOKEN: "tok" };
    let t = 1_000_000;
    await loadTrackedDevices(env, f.fn, () => t);
    t += 10_000;
    await loadTrackedDevices(env, f.fn, () => t);
    assert.equal(f.calls.length, 2);
    t += 6_000;
    await loadTrackedDevices(env, f.fn, () => t);
    assert.equal(f.calls.length, 4);
  });
});

describe("software-owner gate", () => {
  const map = readFileSync(new URL("./company-map.ts", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../components/company-map-desk.tsx", import.meta.url), "utf8");

  it("returns disabled and never loads the tracking server for a non-owner", () => {
    const fn = map.slice(map.indexOf("export const getCompanyMapTrackedDevices"));
    const gate = fn.indexOf("if (!who.softwareOwner) return");
    const load = fn.indexOf("loadTrackedDevices()");
    assert.ok(gate > 0 && load > gate, "the owner check comes before any tracking read");
    assert.match(fn, /TRACKED_NOT_ALLOWED/);
    assert.match(map, /softwareOwner: me\.isOwner === true/);
    assert.match(map, /canViewTrackedDevices: who\.softwareOwner/);
  });

  it("shows the toggle, list, and polling only when the server grants canViewTrackedDevices", () => {
    assert.match(desk, /const canViewDevices = data\?\.caps\.canViewTrackedDevices === true/);
    assert.match(desk, /enabled: canViewDevices && showDevices/);
    assert.match(desk, /refetchInterval: 20_000/);
    const toggle = desk.indexOf('data-testid="cmap-layer-devices"');
    assert.ok(toggle > 0 && desk.lastIndexOf("{canViewDevices ? (", toggle) > 0);
    assert.match(desk, /\{canViewDevices && showDevices \? \(/);
  });

  it("never hardcodes device names and never sends the token to the client", () => {
    const files = ["company-map-traccar.ts", "company-map-traccar.server.ts", "company-map.ts"].map((f) =>
      readFileSync(new URL("./" + f, import.meta.url), "utf8"),
    );
    files.push(desk);
    for (const src of files) {
      assert.doesNotMatch(src, /\b(Doug|Dad|Tom|Wife|Daughter|Pat)\b/);
    }
    assert.doesNotMatch(desk, /TRACCAR_/);
    assert.doesNotMatch(files[0], /TRACCAR_TOKEN/);
  });
});
