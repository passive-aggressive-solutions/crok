/**
 * Builds docs/crok-helper.md from the help content (pure; the script and the test both call it).
 *
 * The doc is the written source of truth for the CROK helper: one section per module, screen and
 * level, listing every walkthrough step with its label, target and expected result. A local model
 * (or a person) can compare the live helper against it and report differences. Nothing here is
 * written by hand: change src/lib/help/screen-help.ts, then run
 *   node --experimental-strip-types scripts/helper-doc.mjs
 */
import type { AppScreen } from "../screens.ts";
import type { HelpBody, HelpStep, ScreenHelp } from "./screen-help-types.ts";

export type HelperDocInput = {
  screens: readonly AppScreen[];
  help: Readonly<Record<string, ScreenHelp>>;
  /** Display names for module ids (help-mode HELP_MODULES). Unknown ids fall back to the id. */
  moduleLabels: Readonly<Record<string, string>>;
  /** Component files that carry a selector: ["src/components/x.tsx"]. Empty when none is found. */
  anchorFiles: (selector: string) => string[];
};

export const HELPER_DOC_PATH = "docs/crok-helper.md";
export const HELPER_DOC_COMMAND = "node --experimental-strip-types scripts/helper-doc.mjs";

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;

function stepsFor(body: HelpBody, device: "desktop" | "mobile"): HelpStep[] {
  return body.noob.steps.filter((s) => {
    const d = s.device ?? "any";
    return d === "any" || d === device;
  });
}

function stepTable(body: HelpBody, anchorFiles: HelperDocInput["anchorFiles"]): string[] {
  const steps = body.noob.steps;
  if (!steps.length) return ["No walkthrough. The menu shows no Show me how button."];
  const split = steps.some((s) => s.device && s.device !== "any");
  const desktop = stepsFor(body, "desktop");
  const mobile = stepsFor(body, "mobile");
  const lines = [
    split
      ? `The walkthrough is split by screen width (phones and tablets are under ${body.mobileBelow ?? 640}px). Desktop shows ${desktop.length} steps, mobile shows ${mobile.length}.`
      : `The walkthrough has ${steps.length} step${steps.length === 1 ? "" : "s"} when every target is on screen.`,
    "",
    "| Step label | Device | Target | Lives in | Expected result | Behavior |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const step of steps) {
    const device = step.device ?? "any";
    const labels: string[] = [];
    if (device !== "mobile") labels.push(`Step ${desktop.indexOf(step) + 1} of ${desktop.length}`);
    if (device === "mobile" || (split && device === "any")) labels.push(`Step ${mobile.indexOf(step) + 1} of ${mobile.length}`);
    const label = split && device === "any" ? `${labels[0]} (desktop) / ${labels[1]} (mobile)` : labels.join(" / ");
    const files = anchorFiles(step.target);
    const behavior: string[] = [];
    if (step.optional) behavior.push("optional: skipped when the target is not on screen");
    if (step.waitFor) behavior.push(`waits for ${code(step.waitFor)}`);
    if (step.advanceOn) behavior.push(`advances when you ${step.advanceOn} the target`);
    if (step.kettle === "celebrate") behavior.push("kettle celebrates");
    if (step.when) behavior.push(`shown when: ${step.when}`);
    lines.push(
      `| ${cell(step.title ? `${step.title} (${label})` : label)} | ${device} | ${cell(code(step.target))} | ${cell(files.length ? files.map(code).join(", ") : "(not found)")} | ${cell(step.text)} | ${cell(behavior.join("; ") || "Next button")} |`,
    );
  }
  return lines;
}

function bodySections(body: HelpBody, anchorFiles: HelperDocInput["anchorFiles"], depth: string): string[] {
  const out: string[] = [];
  out.push(`${depth} Noob`, "");
  if (body.pending) out.push("Pending: only the purpose line shows. No greeting, steps or tips.", "");
  else {
    out.push(
      body.greeting
        ? `First-visit greeting (once per content version): ${body.greeting}`
        : "First-visit greeting: none written, so the bubble shows the purpose line.",
      "",
    );
    out.push(...stepTable(body, anchorFiles), "");
    const fields = Object.entries(body.noob.fields ?? {});
    if (fields.length) {
      out.push("Field hints (shown the first time a field gets focus):", "");
      for (const [id, text] of fields) out.push(`- ${code(`[data-help="${id}"]`)}: ${text}`);
      out.push("");
    }
    out.push(`Done message: ${body.noob.done ?? "Nice work!"}`, "");
  }
  out.push(`${depth} Novice`, "");
  if (!body.novice.tips.length) out.push("No tips.", "");
  else {
    for (const tip of body.novice.tips) out.push(`- ${tip.device && tip.device !== "any" ? `(${tip.device}) ` : ""}${tip.text}`);
    out.push("");
  }
  out.push(`${depth} Expert`, "");
  if (!body.expert.tips.length && !body.expert.shortcuts?.length) out.push("No tips or shortcuts.", "");
  else {
    if (body.expert.tips.length) {
      out.push("Power tips:", "");
      for (const tip of body.expert.tips) out.push(`- ${tip.device && tip.device !== "any" ? `(${tip.device}) ` : ""}${tip.text}`);
      out.push("");
    }
    if (body.expert.shortcuts?.length) {
      out.push("Keyboard:", "");
      for (const k of body.expert.shortcuts) out.push(`- ${code(k.keys)}: ${k.does}${k.planned ? " (planned, not built yet)" : ""}`);
      out.push("");
    }
  }
  const news = (body.expert.whatsNew ?? []).filter((w) => w.version >= body.version);
  if (news.length) {
    out.push("What's new (shown while the content version is at or below the item's version):", "");
    for (const w of news) out.push(`- v${w.version}: ${w.text}`);
    out.push("");
  }
  return out;
}

export function buildHelperDoc(input: HelperDocInput): string {
  const { screens, help, moduleLabels, anchorFiles } = input;
  const lines: string[] = [];
  lines.push(
    "# CROK helper reference",
    "",
    `Generated from \`src/lib/help/screen-help.ts\`. Do not edit by hand. Change the help content, then run \`${HELPER_DOC_COMMAND}\`. A test fails when this file is out of date.`,
    "",
    "This file says what the in-app helper (the kettle in the bottom-left corner) must show on every screen at every level. Compare the live helper against it and report differences. Do not change the site.",
    "",
    "## How the helper works",
    "",
    "Levels are set per module in My settings (or from the kettle menu on any screen):",
    "",
    "| Level | Menu hint | What it shows |",
    "| --- | --- | --- |",
    "| Off | No helper | Only a small glyph to turn it back on. No bubble, no tour, no tips. |",
    "| Noob | Show me everything | First-visit greeting once per screen and content version (not on Manufacture, Receiving, Shipping or Purchasing, and not when you chose Don't greet me here). Field hints on first focus. The menu shows the purpose line, Show me how, Good to know (the Novice tips) and More tips (the Expert tips). |",
    "| Novice | Just tips | No greeting and no field hints. The menu shows the purpose line, Show me how, Good to know (the Novice tips) and More tips (the Expert tips). |",
    "| Expert | Stay quiet | No greeting and no field hints. The menu shows the purpose line, Show me how, Power tips (the Expert tips), Keyboard shortcuts, What's new and Basics (the Novice tips). A dot on the kettle marks unseen What's new. |",
    "",
    "Show me how (the walkthrough) is the same at Noob, Novice and Expert. Rules, in `src/components/crok-helper.tsx` and `src/lib/help/tour-plan.ts`:",
    "",
    "- It always starts at step 1. The steps are planned once, when it starts: the steps for this screen width whose target is on screen, plus steps that wait for an earlier action.",
    "- The bubble title is `Step N of M`. M counts the planned steps, so the number is the real position. A step whose target is not on screen is left out of the plan, never shown and never counted.",
    "- Back goes one step back and is disabled on step 1. Next goes one forward. The last step's button reads Done. Skip tour and Esc close it. Close and Done remember the tour was seen.",
    "- If a target disappears during the tour, that step is dropped and the walk goes on in the direction it was going. Back never lands on a step that skips itself forward again.",
    "- If no target is on screen the kettle says it has nothing to point at.",
    "- Steps marked optional point at things that depend on a role, a tab or data on the page. A step with a device is shown only at that width.",
    "- A screen with panes (CROKPIT, Account, CROK Vault) has its own help per pane, chosen by the `?pane=` or `?tab=` value in the address.",
    "",
    "Content rules: plain words, name the visible button label, no screen numbers, no old product name, no person or assistant names, text of 160 characters or less, and no wording that limits CROK to one trade.",
    "",
    "## Contents",
    "",
  );
  const modules = new Map<string, AppScreen[]>();
  for (const sc of screens) {
    if (!help[sc.id]) continue;
    modules.set(sc.module, [...(modules.get(sc.module) ?? []), sc]);
  }
  for (const [id, list] of modules) {
    lines.push(`- ${moduleLabels[id] ?? id} (${code(id)}): ${list.map((s) => s.label + (s.query ? ` [${s.query}]` : "")).join(", ")}`);
  }
  lines.push("");
  for (const [id, list] of modules) {
    lines.push(`## Module: ${moduleLabels[id] ?? id} (${code(id)})`, "");
    for (const sc of list) {
      const entry = help[sc.id]!;
      const url = sc.path + (sc.query ? `?${sc.query}` : "");
      lines.push(`### Screen: ${sc.label} (${code(sc.id)})`, "");
      lines.push(`- Address: ${code(url)}`);
      lines.push(`- Content version: ${entry.version}`);
      lines.push(`- Purpose line: ${entry.purpose}`, "");
      lines.push(...bodySections(entry, anchorFiles, "####"));
      for (const [pane, body] of Object.entries(entry.panes ?? {})) {
        lines.push(`#### Pane: ${pane} (${code(`${sc.id}:${pane}`)})`, "");
        lines.push(`- Chosen by ${code(`?pane=${pane}`)} or ${code(`?tab=${pane}`)} in the address.`);
        lines.push(`- Content version: ${body.version}`);
        lines.push(`- Purpose line: ${body.purpose}`, "");
        lines.push(...bodySections(body, anchorFiles, "#####"));
      }
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
