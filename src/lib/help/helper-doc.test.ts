import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SCREENS } from "../screens.ts";
import { SCREEN_HELP } from "./screen-help.ts";
import { HELPER_DOC_COMMAND, HELPER_DOC_PATH } from "./helper-doc.ts";
import { helperDocText } from "./helper-doc-source.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const doc = readFileSync(`${root}${HELPER_DOC_PATH}`, "utf8");

test("docs/crok-helper.md matches the help content exactly", () => {
  assert.equal(doc, helperDocText(root), `${HELPER_DOC_PATH} is out of date. Run: ${HELPER_DOC_COMMAND}`);
});

test("the helper doc has a section for every screen with help, and a Noob, Novice and Expert part for each", () => {
  for (const sc of SCREENS.filter((s) => SCREEN_HELP[s.id])) {
    assert.ok(doc.includes(`### Screen: ${sc.label} (\`${sc.id}\`)`), `${sc.id} has no section`);
  }
  const screens = (doc.match(/^### Screen: /gm) ?? []).length;
  const panes = (doc.match(/^#### Pane: /gm) ?? []).length;
  const bodies = (doc.match(/^#{4,5} Noob$/gm) ?? []).length;
  assert.equal(bodies, screens + panes);
  assert.equal((doc.match(/^#{4,5} Novice$/gm) ?? []).length, bodies);
  assert.equal((doc.match(/^#{4,5} Expert$/gm) ?? []).length, bodies);
});

test("every step in the doc names a component that carries its target", () => {
  const missing = doc.split("\n").filter((line) => line.startsWith("| ") && line.includes("(not found)"));
  assert.deepEqual(missing, []);
});

test("every step label counts from 1 and never exceeds its total", () => {
  for (const m of doc.matchAll(/Step (\d+) of (\d+)/g)) {
    const [n, total] = [Number(m[1]), Number(m[2])];
    assert.ok(n >= 1 && n <= total, `${m[0]}`);
  }
});

test("help content and the helper doc keep to the content rules", () => {
  const all = JSON.stringify(SCREEN_HELP) + doc;
  assert.doesNotMatch(all, /network[- ]map/i);
  assert.doesNotMatch(all, /\bDoug\b|\bSBOT\b|Mr\.? B\b|Grok Bot/);
  assert.doesNotMatch(all, /construction[- ]only|only for construction|for contractors only/i);
});

test("the vault has a pane for each of its tabs, so a step only points at what that tab shows", () => {
  const vault = SCREEN_HELP.engineering;
  assert.ok(vault.panes?.compare && vault.panes?.settings);
  const lib = vault.noob.steps.map((s) => s.target).join(" ");
  assert.doesNotMatch(lib, /vault-compare"|drawing-import|vault-structure|drawing-title-map/, "Library steps must not point at other tabs");
});
