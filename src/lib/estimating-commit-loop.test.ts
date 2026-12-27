import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMIT_CLIENT_MS, COMMIT_POLL_MS, commitConfirmed, commitPhaseLabel, commitPollDelayMs, commitProgress, committedAssemblyCount, commitRetryable, commitStep, runCommitLoop } from "./estimating-commit-loop.ts";
import { applyListOrder, applyWorkRemains, commitAfterRates, commitBudgetStop } from "./estimating-workbook-core.ts";

describe("estimating commit loop", () => {
  it("rejects a missing or malformed step instead of reading done", () => {
    assert.equal(commitStep(undefined), null);
    assert.equal(commitStep(null), null);
    assert.equal(commitStep({}), null);
    assert.equal(commitStep({ done: true }), null);
    assert.equal(commitStep({ phase: "customers" }), null);
    assert.deepEqual(commitStep({ done: false, phase: "customers" }), { done: false, phase: "customers" });
    assert.deepEqual(commitStep({ done: true, phase: "finish", status: "committed", assemblies: 370 }), {
      done: true,
      phase: "finish",
      status: "committed",
      assemblies: 370,
    });
    assert.equal(commitConfirmed({ done: true, phase: "apply", status: "committing" }), false);
    assert.equal(commitConfirmed({ done: true, phase: "finish", status: "committing" }), false);
    assert.equal(commitConfirmed({ done: true, phase: "finish", status: "committed" }), true);
    assert.equal(committedAssemblyCount({ assemblies: 370 }), 370);
    assert.equal(committedAssemblyCount({}), 0);
    assert.equal(committedAssemblyCount(null), 0);
  });

  it("continues until done and retries a dropped reply", async () => {
    const pulls = [
      undefined,
      { done: false, phase: "rates" },
      { done: false, phase: "customers" },
      { done: true, phase: "finish", status: "committed", assemblies: 370 },
    ];
    let waits = 0;
    const step = await runCommitLoop({
      pull: async () => pulls.shift(),
      sleep: async () => {
        waits += 1;
      },
    });
    assert.deepEqual(step, { done: true, phase: "finish", status: "committed", assemblies: 370 });
    assert.equal(committedAssemblyCount(step), 370);
    assert.equal(waits, 1);
    assert.equal(pulls.length, 0);
  });

  it("keeps calling after rates hands off to customers", async () => {
    const seen: string[] = [];
    const pulls = [
      { done: false, phase: "rates", offset: 0, total: 1 },
      { done: false, phase: "customers", which: "catalog", offset: 0, total: 4, assemblies: 12 },
      { done: false, phase: "apply", offset: 0, total: 2 },
      { done: true, phase: "finish", status: "committed", assemblies: 12, parts: 40, lists: 3, offset: 1, total: 1 },
    ];
    const step = await runCommitLoop({
      pull: async () => pulls.shift(),
      sleep: async () => undefined,
      onStep: (row) => seen.push(row.phase),
    });
    assert.deepEqual(seen, ["rates", "customers", "apply", "finish"]);
    assert.equal(step.done, true);
    assert.equal(step.assemblies, 12);
    assert.equal(step.parts, 40);
    assert.equal(step.lists, 3);
    assert.equal(pulls.length, 0);
  });

  it("retries an aborted request, then stops on a real failure", async () => {
    let n = 0;
    const step = await runCommitLoop({
      pull: async () => {
        n += 1;
        if (n === 1) throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
        return { done: true, phase: "finish", status: "committed" };
      },
      sleep: async () => undefined,
    });
    assert.equal(step.done, true);
    const desk = readFileSync(join(import.meta.dirname, "..", "components", "estimating-workbook-desk.tsx"), "utf8");
    assert.match(desk, /importCommittedText\(committedAssemblyCount\(step\)/);
    assert.doesNotMatch(desk, /view\?\.counts\.assemblies/);
    assert.equal(commitRetryable(new Error("password rejected")), false);
    assert.deepEqual(commitAfterRates(), { phase: "customers", which: "preferred", catalogAt: 0, offset: 0 });
    assert.equal(commitBudgetStop("rates", 1, 20_000, 20_000), true);
    assert.equal(commitBudgetStop("customers", 1, 20_000, 20_000), false);
    assert.equal(commitBudgetStop("apply", 2, 20_000, 20_000), false);
    assert.equal(commitPhaseLabel("customers"), "Customer prices");
    assert.equal(commitPollDelayMs(null, { done: false, phase: "lists", offset: 0 }), 0);
    assert.equal(commitPollDelayMs({ phase: "lists", offset: 0 }, { done: false, phase: "rows", offset: 4 }), 0);
    assert.equal(commitPollDelayMs({ phase: "lists", offset: 0 }, { done: false, phase: "lists", offset: 0 }), COMMIT_POLL_MS);
    assert.equal(commitPollDelayMs({ phase: "apply", offset: 2, row: 0 }, { done: false, phase: "apply", offset: 2, row: 100 }), 0);
    assert.ok(COMMIT_CLIENT_MS > 20_000);
    assert.match(desk, /AbortSignal\.timeout\(COMMIT_CLIENT_MS\)/);
    assert.equal(COMMIT_POLL_MS >= 1000 && COMMIT_POLL_MS <= 2000, true);
    const polls = [
      { done: false, phase: "lists", offset: 0, total: 1 },
      { done: false, phase: "lists", offset: 0, total: 1 },
      { done: true, phase: "finish", status: "committed" },
    ];
    let sleeps = 0;
    const polled = await runCommitLoop({
      pull: async () => polls.shift(),
      sleep: async (ms) => {
        sleeps += 1;
        assert.equal(ms, COMMIT_POLL_MS);
      },
    });
    assert.equal(polled.done, true);
    assert.equal(sleeps, 1);
    assert.equal(polls.length, 0);
    assert.equal(commitProgress({ phase: "finish", done: true }), 1);
    assert.equal(commitProgress({ phase: "customers" }), null);
    await assert.rejects(
      runCommitLoop({
        pull: async () => {
          throw new Error("password rejected");
        },
        sleep: async () => undefined,
      }),
      /password rejected/,
    );
  });

  it("keeps going through three preferred-apply lists when the last step is slow", async () => {
    // GVOSS, SpecialPricing, then PARTLIST. which and catalogAt stay at the handoff.
    const cursor = { which: "preferred", catalogAt: 0, preferredListId: null, fallbackListId: null, catalogListIds: [14, 15, 16] as const };
    assert.deepEqual(applyListOrder(cursor), [16, 15, 14]);
    assert.equal(applyWorkRemains({ ...cursor, offset: 2 }), true);
    assert.equal(applyWorkRemains({ ...cursor, offset: 3 }), false);
    const desk = readFileSync(join(import.meta.dirname, "..", "components", "estimating-workbook-desk.tsx"), "utf8");
    assert.match(desk, /if \(commitConfirmed\(step\)\)/);
    assert.match(desk, /setNote\(null\)/);
    const pulls = [
      { done: false, phase: "apply", status: "committing", offset: 0, total: 3 },
      { done: false, phase: "apply", status: "committing", offset: 1, total: 3 },
      { done: true, phase: "apply", status: "committing", offset: 2, total: 3 },
      { done: false, phase: "apply", status: "committing", offset: 2, total: 3 },
      { done: true, phase: "finish", status: "committed", offset: 1, total: 1, assemblies: 4, lists: 3 },
    ];
    let slow = 0;
    const step = await runCommitLoop({
      pull: async () => {
        const next = pulls.shift();
        if (next?.phase === "apply" && next.offset === 2 && next.done === false) {
          slow += 1;
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        return next;
      },
      sleep: async () => undefined,
    });
    assert.equal(commitConfirmed(step), true);
    assert.equal(step.status, "committed");
    assert.equal(step.lists, 3);
    assert.equal(slow, 1);
    assert.equal(pulls.length, 0);
  });
});
