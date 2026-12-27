import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  accelQueueText,
  aiLimitHint,
  poolMemberLabel,
  quorumCopy,
  upsReadingVisible,
} from "./diag-display-core.ts";

describe("diagnostics display", () => {



  it("does not invent host memory, disk state, quorum, UPS, or a queue", () => {
        assert.deepEqual(poolMemberLabel("online", undefined), { text: "not checked", live: false });
    assert.deepEqual(poolMemberLabel("online", true), { text: "online", live: true });
    assert.equal(upsReadingVisible(false), false);
    assert.equal(upsReadingVisible(undefined), false);
    assert.equal(upsReadingVisible(true), true);
    assert.equal(quorumCopy({ votes: 3, expected: 3, quorate: true, confirmed: false, source: "none", note: "seed" }).headline, "Not confirmed");
    assert.equal(quorumCopy({ votes: 3, expected: 3, quorate: true, confirmed: true, source: "proxmox", note: "both in" }).headline, "Quorate");
    assert.match(aiLimitHint({ queued: 1, maxConcurrent: 2, maxQueue: 4 }), /configured limit 2/);
    assert.equal(accelQueueText(false, 0), "not reporting");
    assert.equal(accelQueueText(true, 0), "0");
  });

  it("the cluster map no longer invents guest CPU and memory", () => {
    const src = readFileSync(join(import.meta.dirname, "cluster.ts"), "utf8");
    assert.doesNotMatch(src, /restored|APP_MODULES|100 \+ i/);
    assert.doesNotMatch(src, /\(i \* 13\) % 22/);
    assert.doesNotMatch(src, /\(i \* 7\) % 40/);
    const card = readFileSync(join(import.meta.dirname, "../components/infrastructure-diagnostics.tsx"), "utf8");
    assert.match(card, /GuestCard/);
    assert.doesNotMatch(card, /QDevice/);
    assert.match(card, /quorumCopy/);
    assert.doesNotMatch(card, /UTC/);
  });
});
