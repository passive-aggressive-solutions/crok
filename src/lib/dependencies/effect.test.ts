import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONFIRM_DOWN_MS,
  CONFIRM_FAILS,
  confirmProbes,
  healthBadge,
  holdBody,
  moduleImpact,
  nextDownStreak,
  noticeDecision,
  presentProbe,
  snapshotForRequest,
  unavailableCopy,
  volumeFit,
  type Probe,
} from "./effect.ts";
import { DEPENDENCY_LABEL } from "./registry.ts";

function probe(id: Probe["id"], state: Probe["state"]): Probe {
  return { id, label: DEPENDENCY_LABEL[id], state, latencyMs: state === "up" ? 12 : null, detail: state };
}

describe("dependency effect", () => {
  it("pauses a module when a required dependency is down and keeps an optional one open", () => {
    const probes = [
      probe("database", "up"),
      probe("office_healthcheck", "up"),
      probe("office_api", "down"),
      probe("office_callback", "up"),
      probe("office_signer", "up"),
      probe("livekit", "down"),
    ];
    const apps = moduleImpact("apps", probes, [], null);
    assert.equal(apps.blocked, true);
    assert.equal(apps.reason, "dependency");
    assert.match(apps.message, /ONLYOFFICE editor script/);
    assert.doesNotMatch(apps.message, /UTC/);
    const chat = moduleImpact("chat", probes, [], null);
    assert.equal(chat.blocked, false);
    assert.ok(chat.hits.some((hit) => hit.id === "livekit" && !hit.blocking));
    const badge = healthBadge([apps, chat], probes);
    assert.equal(badge.tone, "red");
    assert.equal(badge.lead, "ONLYOFFICE editor script");
  });

  it("goes amber for an optional outage and for maintenance", () => {
    const probes = [probe("database", "up"), probe("livekit", "down")];
    const chat = moduleImpact("chat", probes, [], null);
    assert.equal(healthBadge([chat], probes).tone, "amber");
    const offline = moduleImpact("time", [probe("database", "up")], [], { offline: true, note: "Back Monday." });
    assert.equal(offline.blocked, true);
    assert.match(offline.message, /Back Monday/);
    assert.equal(healthBadge([offline], [probe("database", "up")]).tone, "amber");
    assert.equal(holdBody(offline).error, "unavailable");
  });

  it("does not block when a service is simply not set up", () => {
    const probes = [probe("database", "up"), probe("ollama", "off"), probe("windows", "off"), probe("shop_mail", "off")];
    assert.equal(moduleImpact("local-ai", probes, [], null).blocked, false);
    assert.equal(moduleImpact("windows", probes, [], null).blocked, false);
    assert.equal(moduleImpact("mail", probes, [], null).blocked, false);
    assert.equal(healthBadge([], probes).tone, "green");
  });

  it("blocks storage when its volume is not ready", () => {
    assert.equal(volumeFit("storage", []), "missing");
    assert.equal(volumeFit("storage", [{ moduleId: "storage", status: "planned" }]), "not_ready");
    assert.equal(volumeFit("storage", [{ moduleId: "storage", status: "ready" }]), "ready");
    assert.equal(volumeFit("time", []), "unused");
    const paused = moduleImpact("storage", [probe("database", "up"), probe("file_volumes", "up")], [], null);
    assert.equal(paused.blocked, true);
    assert.match(paused.message, /file volume/);
    const estimate = moduleImpact("estimate", [probe("database", "up"), probe("file_volumes", "up")], [], null);
    assert.equal(estimate.blocked, false);
    assert.equal(healthBadge([estimate], [probe("database", "up"), probe("file_volumes", "up")]).tone, "amber");
    const copy = unavailableCopy("Storage", { kind: "offline", note: "" });
    assert.match(copy.message, /offline for maintenance/);
  });

  it("waits for three failures or two minutes before a required dependency closes a module", () => {
    const raw = probe("office_api", "down");
    const once = presentProbe(raw, false);
    assert.equal(once.state, "degraded");
    assert.equal(moduleImpact("apps", [probe("database", "up"), once, probe("office_healthcheck", "up"), probe("office_callback", "up"), probe("office_signer", "up")], [], null).blocked, false);
    assert.equal(healthBadge([], [once]).tone, "amber");
    let streak = nextDownStreak(undefined, true, 0);
    assert.equal(streak.confirmed, false);
    for (let i = 1; i < CONFIRM_FAILS; i++) streak = nextDownStreak(streak, true, i * 1000);
    assert.equal(streak.confirmed, true);
    const shown = confirmProbes([raw], new Map(), 0);
    assert.equal(shown.probes[0]?.state, "degraded");
    const third = confirmProbes([raw], shown.streaks, 1000);
    const fourth = confirmProbes([raw], third.streaks, 2000);
    assert.equal(fourth.probes[0]?.state, "down");
    assert.equal(moduleImpact("apps", [probe("database", "up"), fourth.probes[0]!, probe("office_healthcheck", "up"), probe("office_callback", "up"), probe("office_signer", "up")], [], null).blocked, true);
    const aged = nextDownStreak({ consecutive: 1, since: 0 }, true, CONFIRM_DOWN_MS);
    assert.equal(aged.confirmed, true);
    const recovered = confirmProbes([probe("office_api", "up")], fourth.streaks, 3000);
    assert.equal(recovered.probes[0]?.state, "up");
    assert.equal(recovered.streaks.get("office_api")?.consecutive, 0);
    assert.equal(noticeDecision(null, "degraded", 1), "skip");
    assert.equal(noticeDecision(null, "down", 1), "notify-down");
    assert.equal(noticeDecision({ outage: true, notifiedAt: 1 }, "up", 1 + 31 * 60 * 1000), "notify-up");
  });

  it("serves unknown instead of a made-up database failure, and unknown does not close a module", () => {
    const empty = snapshotForRequest(null);
    const database = empty.probes.find((row) => row.id === "database");
    assert.equal(database?.state, "unknown");
    assert.equal(empty.volumesKnown, false);
    assert.equal(moduleImpact("apps", empty.probes, empty.volumes, null, empty.volumesKnown).blocked, false);
    assert.equal(moduleImpact("estimate", empty.probes, empty.volumes, null, empty.volumesKnown).blocked, false);
    const kept = snapshotForRequest({ probes: [probe("database", "up")], volumes: [] });
    assert.equal(kept.probes[0]?.state, "up");
    assert.equal(kept.volumesKnown, true);
  });

  it("notifies on a state change and waits out a flap", () => {
    assert.equal(noticeDecision(null, "up", 1_000), "skip");
    assert.equal(noticeDecision(null, "down", 1_000), "notify-down");
    assert.equal(noticeDecision({ outage: true, notifiedAt: 1_000 }, "down", 2_000), "skip");
    assert.equal(noticeDecision({ outage: true, notifiedAt: 1_000 }, "up", 2_000), "wait");
    assert.equal(noticeDecision({ outage: true, notifiedAt: 1_000 }, "up", 1_000 + 31 * 60 * 1000), "notify-up");
    assert.equal(noticeDecision({ outage: false, notifiedAt: 1_000 }, "degraded", 1_000 + 31 * 60 * 1000), "skip");
  });

  it("Purchasing has no volume, so it leaves the Diagnostics badge green", () => {
    const probes = [probe("database", "up"), probe("file_volumes", "up")];
    const rows = [{ moduleId: "job", status: "ready" }];
    assert.equal(volumeFit("material", rows), "unused");
    const purchasing = moduleImpact("material", probes, rows, null);
    assert.equal(purchasing.label, "Purchasing");
    assert.deepEqual(purchasing.hits, []);
    assert.equal(healthBadge([purchasing], probes).tone, "green");
  });
});
