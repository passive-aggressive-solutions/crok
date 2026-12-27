// scripts/*.mjs entries are copied into the .deb with an explicit list.
// A new relative import that is not on that list crash-loops the installed
// command (ERR_MODULE_NOT_FOUND). This walks the static graph of every
// packaged scripts/*.mjs entry, requires each import to be in the staged
// tree, and then loads the staged worker the same way the unit does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..");
const workerEntry = "scripts/crok-worker.mjs";

/** Drop comments. Strings stay so specifiers inside them are still visible. */
function stripComments(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    if (src.startsWith("/*", i)) {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      out += " ";
      continue;
    }
    if (src.startsWith("//", i)) {
      const end = src.indexOf("\n", i);
      i = end === -1 ? src.length : end;
      continue;
    }
    const quote = src[i];
    if (quote === '"' || quote === "'" || quote === "`") {
      out += quote;
      i++;
      while (i < src.length) {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += src[i];
        if (src[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += src[i];
    i++;
  }
  return out;
}

/** Static relative and absolute module specifiers. Bare packages are ignored by the walker. */
function specifiers(src) {
  const text = stripComments(src);
  const found = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?[\s\S]*?\sfrom\s+["']([^"']+)["']/g,
    /\bimport\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) found.push(match[1]);
  }
  return found;
}

function resolveRelative(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec);
  const candidates = [base];
  if (!/\.(?:mjs|cjs|js|ts|tsx|mts|cts)$/.test(spec)) {
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, join(base, "index.ts"), join(base, "index.mjs"));
  }
  for (const candidate of candidates) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      // try the next extension
    }
  }
  throw new Error(`unresolved ${spec} from ${relative(root, fromFile)}`);
}

/** Repo-relative paths build-deb.sh copies into /opt/crok/app for scripts and src/lib. */
function packagedRelPaths(sh) {
  const out = new Set();
  const braced = /cp\s+"\$repo"(?:\/([A-Za-z0-9_./-]+))?\/\{([^}]+)\}(\.[A-Za-z0-9.]+)?/g;
  for (const match of sh.matchAll(braced)) {
    const dir = match[1] ?? "";
    const suffix = match[3] ?? "";
    for (const name of match[2].split(",")) {
      const trimmed = name.trim();
      if (!trimmed) continue;
      out.add(`${dir}/${trimmed}${suffix}`.replace(/^\//, ""));
    }
  }
  const single = /cp\s+"\$repo\/(scripts\/[^"]+|src\/lib\/[^"]+)"/g;
  for (const match of sh.matchAll(single)) out.add(match[1]);
  return out;
}

/** Static relative-import closure of repo-relative entries. */
function importGraph(startRels) {
  const seen = new Set();
  const queue = startRels.map((rel) => join(root, rel));
  while (queue.length > 0) {
    const file = queue.pop();
    const rel = relative(root, file).split("\\").join("/");
    if (seen.has(rel)) continue;
    seen.add(rel);
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      const resolved = resolveRelative(file, spec);
      if (resolved) queue.push(resolved);
    }
  }
  return seen;
}

test("packaged scripts/*.mjs relative imports are in the staged tree and the worker loads", () => {
  const sh = readFileSync(join(root, "packaging/build-deb.sh"), "utf8");
  const packaged = packagedRelPaths(sh);
  const scriptEntries = [...packaged].filter((rel) => /^scripts\/[^/]+\.mjs$/.test(rel)).sort();
  assert.ok(scriptEntries.includes(workerEntry), "worker entry is copied");
  assert.ok(packaged.has("src/lib/ai-chat-core.ts"), "ai-chat-core.ts is on the worker copy list");
  assert.ok(packaged.has("src/lib/ai-speed.ts"), "ai-speed.ts is on the worker copy list");
  assert.ok(packaged.has("scripts/sample-offices.mjs"), "sample-offices.mjs is on the seed-sample copy list");

  const graphs = scriptEntries.map((rel) => [rel, importGraph([rel])]);
  const workerGraph = graphs.find(([rel]) => rel === workerEntry)?.[1];
  assert.ok(workerGraph?.has("src/lib/ollama.ts"));
  assert.ok(workerGraph?.has("src/lib/ai-chat-core.ts"));

  const stage = mkdtempSync(join(tmpdir(), "crok-worker-stage-"));
  try {
    for (const rel of packaged) {
      const dest = join(stage, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(root, rel), dest);
    }
    const missing = [];
    for (const [entryRel, graph] of graphs) {
      for (const rel of graph) {
        if (!existsSync(join(stage, rel))) missing.push(`${entryRel} -> ${rel}`);
      }
    }
    missing.sort();
    assert.deepEqual(missing, [], `imports missing from the staged package tree: ${missing.join(", ")}`);

    symlinkSync(join(root, "node_modules"), join(stage, "node_modules"));
    const env = { ...process.env };
    delete env.DATABASE_URL;
    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", workerEntry],
      { cwd: stage, env, encoding: "utf8", timeout: 20000 },
    );
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    assert.equal(result.error, undefined, output);
    assert.doesNotMatch(output, /ERR_MODULE_NOT_FOUND/);
    assert.match(output, /\[crok-worker\] DATABASE_URL is not set\. Background jobs are off\./);
    assert.equal(result.status, 1);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});
