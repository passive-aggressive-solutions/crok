/**
 * The "Show me how" walkthrough plan (pure, so tests can load it).
 *
 * A tour is planned once, when it starts: the steps for this device whose target is on
 * screen (or that wait for an earlier action to put it there). "Step N of M" counts that
 * plan, so the number is always the position among the steps the person will really see.
 * Back and Next move inside the plan. A step whose target vanishes later is dropped from
 * the plan, and the walk carries on in the direction it was going, so Back never lands
 * on a step that skips itself forward again.
 */
import type { HelpStep } from "./screen-help-types.ts";

export type TourDirection = "forward" | "back";

/** The steps worth walking: on screen now, or waiting for an earlier step's action. */
export function planTour(steps: HelpStep[], isOnScreen: (selector: string) => boolean): HelpStep[] {
  return steps.filter((s) => Boolean(s.waitFor) || isOnScreen(s.target));
}

/** True when every step could be resolved now (nothing is left to wait for). */
export function planSettled(steps: HelpStep[], isOnScreen: (selector: string) => boolean): boolean {
  return steps.every((s) => Boolean(s.waitFor) || isOnScreen(s.target));
}

/** "Step 2 of 6". `index` is 0-based; `total` is the plan length. */
export function stepLabel(index: number, total: number): string {
  return `Step ${index + 1} of ${total}`;
}

/** The button on the last step finishes the tour. */
export function nextLabel(index: number, total: number): "Next" | "Done" {
  return index + 1 >= total ? "Done" : "Next";
}

/** Next goes one forward; past the last step the tour is over (index === plan length). */
export function stepForward(index: number): number {
  return index + 1;
}

/** Back goes one back and stops at the first step. */
export function stepBack(index: number): number {
  return Math.max(0, index - 1);
}

/**
 * A planned step whose target is gone. Remove it and keep the walk moving the way it was
 * going: forward, the next step slides into the same index; back, step to the one before.
 */
export function dropStep(plan: HelpStep[], index: number, direction: TourDirection): { plan: HelpStep[]; index: number } {
  const next = plan.filter((_, i) => i !== index);
  return { plan: next, index: direction === "back" ? Math.max(0, index - 1) : index };
}

/** True once the index has run past the plan (or the plan is empty). */
export function tourFinished(plan: HelpStep[], index: number): boolean {
  return index >= plan.length;
}
