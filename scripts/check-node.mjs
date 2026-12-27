/**
 * Stop before Vite loads its config when this Node is older than
 * package.json `engines.node`. The shop build host is Node 22.14.
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function parseNodeVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text).trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Only `>=MAJOR.MINOR.PATCH`. A different range is a script bug. */
export function minimumFromEngines(range) {
  const match = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(String(range).trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function nodeIsOlder(actual, minimum) {
  for (let i = 0; i < 3; i++) {
    if (actual[i] !== minimum[i]) return actual[i] < minimum[i];
  }
  return false;
}

export function nodeCheck(versionText, enginesRange) {
  const minimum = minimumFromEngines(enginesRange);
  const actual = parseNodeVersion(versionText);
  if (!minimum || !actual) {
    return {
      ok: false,
      message: `crok build: cannot read the Node version (process ${versionText}, engines ${enginesRange}).`,
    };
  }
  if (nodeIsOlder(actual, minimum)) {
    const need = enginesRange.slice(2);
    return {
      ok: false,
      message: `crok build: Node ${versionText} is older than ${need}. This package build needs Node ${enginesRange}.`,
    };
  }
  return { ok: true, message: "" };
}

function readEnginesNode() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return pkg.engines?.node;
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const result = nodeCheck(process.version, readEnginesNode());
  if (!result.ok) {
    console.error(result.message);
    process.exit(1);
  }
}
