/** Reads the repo (component files for anchors) and builds the helper doc text. Node only. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { MODULE_REGISTRY } from "../modules.ts";
import { SCREENS } from "../screens.ts";
import { HELP_MODULES } from "./help-mode.ts";
import { SCREEN_HELP } from "./screen-help.ts";
import { buildHelperDoc } from "./helper-doc.ts";

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsxFiles(p);
    return p.endsWith(".tsx") ? [p] : [];
  });
}

/** The component files that carry `[data-help="x"]` or `[data-testid="x"]` (literal, help prop, testId prop, or template prefix). */
export function anchorFinder(root: string): (selector: string) => string[] {
  const files = tsxFiles(join(root, "src")).sort().map((p) => ({ rel: relative(root, p), text: readFileSync(p, "utf8") }));
  return (selector) => {
    const m = /^\[data-(help|testid)="([^"]+)"\]$/.exec(selector);
    if (!m) return [];
    const [, kind, name] = m;
    const attr = `data-${kind}`;
    const hit = (text: string) => {
      if (text.includes(`${attr}="${name}"`)) return true;
      if (kind === "help" && text.includes(` help="${name}"`)) return true;
      if (kind === "testid" && text.includes(` testId="${name}"`)) return true;
      if (new RegExp(`${attr}=\\{[^}\\n]*"${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(text)) return true;
      for (let i = name.indexOf("-"); i >= 0; i = name.indexOf("-", i + 1)) {
        if (new RegExp(`${attr}=\\{[^\\x60\\n]*\\x60${name.slice(0, i + 1)}\\$\\{`).test(text)) return true;
      }
      return false;
    };
    return files.filter((f) => hit(f.text)).map((f) => f.rel);
  };
}

export function helperDocText(root: string): string {
  return buildHelperDoc({
    screens: SCREENS,
    help: SCREEN_HELP,
    moduleLabels: {
      ...Object.fromEntries(MODULE_REGISTRY.map((m) => [m.id, m.title ?? m.label])),
      ...Object.fromEntries(HELP_MODULES.map((m) => [m.id, m.label])),
    },
    anchorFiles: anchorFinder(root),
  });
}
