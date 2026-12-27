import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SCREENS } from "../screens.ts";
import { SCREEN_HELP, helpFor } from "./screen-help.ts";
import type { HelpBody } from "./screen-help-types.ts";

const SRC = new URL("../../", import.meta.url).pathname;

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsxFiles(p);
    return p.endsWith(".tsx") ? [p] : [];
  });
}
const source = tsxFiles(SRC).map((p) => readFileSync(p, "utf8")).join("\n");

/** A literal attribute, a HelpAnchor help prop, a conditional expression, or a `prefix-${id}` template. */
function hasAnchor(kind: "help" | "testid", name: string): boolean {
  const attr = `data-${kind}`;
  if (source.includes(`${attr}="${name}"`)) return true;
  if (kind === "help" && source.includes(` help="${name}"`)) return true;
  if (kind === "testid" && source.includes(` testId="${name}"`)) return true;
  if (new RegExp(`${attr}=\\{[^}\\n]*"${name}"`).test(source)) return true;
  // A template such as data-testid={`vault-compare-pick-${side}`}: any prefix of the name that ends at a hyphen.
  for (let i = name.indexOf("-"); i >= 0; i = name.indexOf("-", i + 1)) {
    const prefix = name.slice(0, i + 1);
    if (new RegExp(`${attr}=\\{[^\\x60\\n]*\\x60${prefix}\\$\\{`).test(source)) return true;
  }
  return false;
}

/** Every body in the file, with a name for messages. */
function bodies(): [string, HelpBody][] {
  return Object.entries(SCREEN_HELP).flatMap(([id, s]) => [
    [id, s] as [string, HelpBody],
    ...Object.entries(s.panes ?? {}).map(([p, b]) => [`${id}:${p}`, b] as [string, HelpBody]),
  ]);
}
function strings(b: HelpBody): string[] {
  return [
    b.purpose,
    b.greeting ?? "",
    ...b.noob.steps.flatMap((s) => [s.text, s.title ?? ""]),
    ...Object.values(b.noob.fields ?? {}),
    b.noob.done ?? "",
    ...b.novice.tips.map((t) => t.text),
    ...b.expert.tips.map((t) => t.text),
    ...(b.expert.shortcuts ?? []).map((s) => s.does),
    ...(b.expert.whatsNew ?? []).map((w) => w.text),
  ].filter(Boolean);
}

test("every live screen has a help entry", () => {
  const missing = SCREENS.filter((s) => s.stage === "live" && !SCREEN_HELP[s.id]).map((s) => s.id);
  assert.deepEqual(missing, []);
});

test("every help entry belongs to a real screen", () => {
  const ids = new Set(SCREENS.map((s) => s.id));
  for (const [id, s] of Object.entries(SCREEN_HELP)) {
    assert.ok(ids.has(id), `${id} is not in SCREENS`);
    assert.equal(s.screen, id);
  }
});

test("every step target and field hint points at an anchor that exists in a component", () => {
  for (const [id, b] of bodies()) {
    for (const step of b.noob.steps) {
      const m = /^\[data-(help|testid)="([^"]+)"\]$/.exec(step.target);
      assert.ok(m, `${id}: target ${step.target} must be [data-help=..] or [data-testid=..]`);
      assert.ok(hasAnchor(m![1] as "help" | "testid", m![2]), `${id}: no component has ${step.target}`);
    }
    for (const field of Object.keys(b.noob.fields ?? {})) {
      assert.ok(source.includes(`data-help="${field}"`), `${id}: field hint ${field} has no data-help anchor`);
    }
  }
});

test("no screen numbers, no old product name, short plain text", () => {
  for (const [id, b] of bodies()) {
    for (const text of strings(b)) {
      assert.ok(!/S-\d{2,4}/.test(text), `${id}: screen number in "${text}"`);
      assert.ok(!/BOSS/i.test(text), `${id}: old product name in "${text}"`);
      assert.ok(text.length <= 160, `${id}: ${text.length} chars: "${text}"`);
    }
  }
});

test("pending panes show the purpose line only", () => {
  for (const pane of ["employees", "pid", "lock"]) {
    const b = SCREEN_HELP.crok.panes?.[pane];
    assert.ok(b?.pending, `${pane} should be pending`);
    assert.equal(b!.noob.steps.length + b!.novice.tips.length + b!.expert.tips.length, 0);
    assert.ok(b!.purpose.length > 0);
  }
});

test("helpFor picks the pane and keys memory per pane", () => {
  assert.equal(helpFor("time")?.key, "time");
  assert.equal(helpFor("crok", "roles")?.key, "crok:roles");
  assert.equal(helpFor("crok", "nope")?.key, "crok");
  assert.equal(helpFor("no-such-screen"), null);
});

test("estimate cost help names each section", () => {
  const text = SCREEN_HELP["estimate-desk"].noob.steps.map((step) => step.text).join("\n");
  assert.match(text, /By section lists each section/);
  assert.doesNotMatch(text, /By group/);
});

test("estimate help no longer points at the removed Part lists card", () => {
  const json = JSON.stringify([SCREEN_HELP["new-estimate"], SCREEN_HELP["estimate-desk"]]);
  assert.ok(!json.includes("part-list"), "no help step may target part-list hooks");
  assert.ok(!/By part list/.test(json));
});

test("no client component renders the Part lists card", () => {
  for (const f of tsxFiles(SRC)) {
    assert.ok(!readFileSync(f, "utf8").includes("@/components/part-lists"), f);
  }
});

test("open storage help names the shop file host and not a hostname", () => {
  const html = readFileSync(join(SRC, "../public/open-storage-how.html"), "utf8");
  assert.match(html, /the shop's file host/);
  assert.match(html, /before it is encrypted/);
  assert.match(html, /plaintext is never stored/i);
  assert.match(html, /CROK cannot read the file/);
  assert.doesNotMatch(html, /files\.crok\.us\.com/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /BOSS/);
  assert.equal(html.includes("<a "), false);
});

test("CROKPIT locked help (non-owners, demo visitors) has no walkthrough and says owner only", async () => {
  const { CROKPIT_LOCKED_HELP } = await import("./screen-help.ts");
  assert.equal(CROKPIT_LOCKED_HELP.noob.steps.length, 0);
  assert.match(CROKPIT_LOCKED_HELP.purpose, /owner only/);
  assert.match(String(CROKPIT_LOCKED_HELP.greeting), /owner only/);
  assert.doesNotMatch(JSON.stringify(CROKPIT_LOCKED_HELP), /BOSS/);
});
