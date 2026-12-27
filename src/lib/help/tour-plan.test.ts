import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SCREEN_HELP } from "./screen-help.ts";
import type { HelpStep } from "./screen-help-types.ts";
import { dropStep, nextLabel, planSettled, planTour, stepBack, stepForward, stepLabel, tourFinished } from "./tour-plan.ts";

const steps = (n: number): HelpStep[] => Array.from({ length: n }, (_, i) => ({ target: `[data-help="s${i}"]`, text: `Step text ${i}` }));

test("the label counts the planned steps, from 1", () => {
  assert.equal(stepLabel(0, 7), "Step 1 of 7");
  assert.equal(stepLabel(6, 7), "Step 7 of 7");
  assert.equal(nextLabel(5, 7), "Next");
  assert.equal(nextLabel(6, 7), "Done");
  assert.equal(nextLabel(0, 1), "Done");
});

test("a tour always starts at step 1 of the steps that are on screen, never partway in", () => {
  // The old tour planned 7 steps, silently skipped the first 3 (targets missing) and showed "Step 4 of 7".
  const all = steps(7);
  const onScreen = new Set(all.slice(3).map((s) => s.target));
  const plan = planTour(all, (sel) => onScreen.has(sel));
  assert.equal(plan.length, 4);
  assert.equal(plan[0], all[3]);
  assert.equal(stepLabel(0, plan.length), "Step 1 of 4");
  assert.equal(stepLabel(plan.length - 1, plan.length), "Step 4 of 4");
});

test("steps that wait for an earlier action stay in the plan", () => {
  const all: HelpStep[] = [
    { target: "[data-help=a]", text: "a" },
    { target: "[data-help=panel]", waitFor: "[data-help=panel]", text: "panel" },
    { target: "[data-help=gone]", text: "gone" },
  ];
  const on = (sel: string) => sel === "[data-help=a]";
  assert.deepEqual(planTour(all, on).map((s) => s.text), ["a", "panel"]);
  assert.equal(planSettled(all, on), false);
  assert.equal(planSettled(all.slice(0, 2), on), true);
});

test("Back and Next walk every step in order and Back stops at step 1", () => {
  const plan = steps(5);
  let i = 0;
  const seen = [i];
  for (let n = 0; n < 4; n++) {
    i = stepForward(i);
    seen.push(i);
  }
  assert.deepEqual(seen, [0, 1, 2, 3, 4]);
  assert.equal(tourFinished(plan, i), false);
  assert.equal(tourFinished(plan, stepForward(i)), true, "Next on the last step finishes");
  for (let n = 0; n < 4; n++) i = stepBack(i);
  assert.equal(i, 0);
  assert.equal(stepBack(0), 0, "Back on step 1 stays on step 1");
});

test("a step that vanishes is dropped and the walk keeps its direction", () => {
  const plan = steps(5);
  const fwd = dropStep(plan, 2, "forward");
  assert.equal(fwd.plan.length, 4);
  assert.equal(fwd.index, 2);
  assert.equal(fwd.plan[2].text, "Step text 3", "the next step slides into the same slot");
  const back = dropStep(plan, 2, "back");
  assert.equal(back.index, 1);
  assert.equal(back.plan[1].text, "Step text 1", "Back lands on the step before, so it does not skip forward again");
  assert.equal(dropStep(plan, 0, "back").index, 0);
  assert.equal(tourFinished(dropStep(steps(1), 0, "forward").plan, 0), true, "dropping the only step ends the tour");
});

test("every screen's steps survive a full forward and backward walk with correct labels", () => {
  for (const [id, screen] of Object.entries(SCREEN_HELP)) {
    for (const [name, body] of [[id, screen] as const, ...Object.entries(screen.panes ?? {})]) {
      const plan = planTour(body.noob.steps, () => true);
      if (!plan.length) continue;
      const labels: string[] = [];
      for (let i = 0; !tourFinished(plan, i); i = stepForward(i)) labels.push(stepLabel(i, plan.length));
      assert.equal(labels.length, plan.length, name);
      assert.equal(labels[0], `Step 1 of ${plan.length}`, name);
      assert.equal(labels.at(-1), `Step ${plan.length} of ${plan.length}`, name);
      let i = plan.length - 1;
      while (i > 0) i = stepBack(i);
      assert.equal(i, 0, name);
    }
  }
});

test("the helper component uses the plan for the label, Back, Next and the first step", () => {
  const src = readFileSync(new URL("../../components/crok-helper.tsx", import.meta.url), "utf8");
  assert.match(src, /stepLabel\(step, plan\?\.length \?\? 0\)/, "the label counts the plan");
  assert.match(src, /nextLabel\(step, plan\?\.length \?\? 0\)/);
  assert.match(src, /disabled=\{step === 0\} onClick=\{goBack\}/);
  assert.doesNotMatch(src, /Step \$\{step \+ 1\} of \$\{steps\.length\}/, "the label must not count the unfiltered list");
  assert.doesNotMatch(src, /else goNext\(\);/, "a missing target must not silently skip forward");
  const begin = src.slice(src.indexOf("function beginTour()"), src.indexOf("// Next and Back only move"));
  assert.match(begin, /setStep\(0\)/);
  assert.match(begin, /setPlan\(null\)/);
});

test("Jobs (field), 7 steps: with the jobs list collapsed the tour starts at step 1, not step 4 of 7", () => {
  const field = SCREEN_HELP.field.noob.steps;
  assert.ok(field.length >= 7);
  const listSteps = new Set([
    '[data-testid="job-list-controls"]',
    '[data-help="job-filter"]',
    '[data-help="job-list"]',
  ]);
  // Collapsed: the list column is display:none, the Jobs tab (jobs-expand) is on screen, a job is open.
  const collapsed = planTour(field, (sel) => !listSteps.has(sel) && sel !== '[data-testid="job-list-controls"]');
  assert.equal(collapsed[0]?.target, '[data-testid="jobs-expand"]');
  assert.equal(stepLabel(0, collapsed.length), `Step 1 of ${collapsed.length}`);
  assert.ok(collapsed.every((s) => !listSteps.has(s.target)), "no list step is planned while the list is hidden");
  // Back is disabled on step 1 and Next walks the whole plan.
  assert.equal(stepBack(0), 0);
  // Showing the list: the expand tab is gone and the list steps lead the tour.
  const shown = planTour(field, (sel) => sel !== '[data-testid="jobs-expand"]');
  assert.equal(shown[0]?.target, '[data-testid="job-list-controls"]');
  assert.equal(stepLabel(0, shown.length), `Step 1 of ${shown.length}`);
});

test("Lists: the form steps wait for Add item instead of being skipped", () => {
  const lists = SCREEN_HELP.lists.noob.steps;
  const plan = planTour(lists, (sel) => sel !== '[data-help="lists-form"]' && sel !== '[data-help="lists-save"]');
  assert.ok(plan.some((s) => s.target === '[data-help="lists-form"]'), "form step kept for waiting");
  assert.ok(plan.some((s) => s.target === '[data-help="lists-save"]'), "save step kept for waiting");
  assert.equal(lists.find((s) => s.target === '[data-testid="lists-add"]')?.advanceOn, "click");
});
