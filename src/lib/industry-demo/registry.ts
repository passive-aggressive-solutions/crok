/**
 * Industries a prospect can open from the public home page.
 * Add a definition file and one entry here. Do not read another company's rows.
 */
import { INDUSTRIAL_CONTROLS } from "./industrial-controls.ts";
import type { IndustryDemo } from "./core.ts";

export const INDUSTRY_DEMOS: readonly IndustryDemo[] = [INDUSTRIAL_CONTROLS];

export function industryDemoList(): { id: string; label: string; blurb: string }[] {
  return INDUSTRY_DEMOS.map((demo) => ({ id: demo.id, label: demo.label, blurb: demo.blurb }));
}

export function industryDemoById(id: string): IndustryDemo | null {
  return INDUSTRY_DEMOS.find((demo) => demo.id === id) ?? null;
}
