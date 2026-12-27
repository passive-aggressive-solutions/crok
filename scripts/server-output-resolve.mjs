/**
 * Resolve every static import in the Nitro server output. A traced package
 * whose package.json has no usable entry fails later, at process start.
 * This runs from the Vite build and from the deb build.
 *
 * Lookup is createRequire from the importing file. Node 22.14 does not
 * export registerHooks (that landed in 22.15). The shop build host is
 * 22.14, and a missing named export aborts Vite while it is still loading
 * vite.config.ts.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as acorn from "acorn";

const SKIP_DIRS = new Set(["node_modules", ".nf3"]);
const SOURCE = new Set([".mjs", ".js", ".cjs"]);

function resolveImport(specifier, parentHref) {
  createRequire(fileURLToPath(parentHref)).resolve(specifier);
}

function walk(node, specs) {
  if (!node || typeof node !== "object") return;
  if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration") {
    if (typeof node.source?.value === "string") specs.add(node.source.value);
  } else if (node.type === "ExportNamedDeclaration" && typeof node.source?.value === "string") {
    specs.add(node.source.value);
  } else if (node.type === "ImportExpression" && node.source?.type === "Literal" && typeof node.source.value === "string") {
    specs.add(node.source.value);
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, specs);
    } else if (value && typeof value === "object" && typeof value.type === "string") {
      walk(value, specs);
    }
  }
}

function regexSpecifiers(code) {
  const specs = new Set();
  const re = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']/g;
  for (const match of code.matchAll(re)) specs.add(match[1]);
  return specs;
}

export function specifiersIn(code) {
  const specs = new Set();
  try {
    const ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });
    walk(ast, specs);
    return [...specs];
  } catch {
    return [...regexSpecifiers(code)];
  }
}

function sourceFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (!entry.isFile()) continue;
    const dot = entry.name.lastIndexOf(".");
    if (dot < 0 || !SOURCE.has(entry.name.slice(dot))) continue;
    out.push(path);
  }
  return out;
}

export async function missingServerImports(serverDir) {
  if (!statSync(serverDir, { throwIfNoEntry: false })?.isDirectory()) {
    return [{ file: serverDir, specifier: "", message: "server output directory is missing" }];
  }
  const missing = [];
  for (const file of sourceFiles(serverDir)) {
    const code = readFileSync(file, "utf8");
    const parent = pathToFileURL(file).href;
    for (const specifier of specifiersIn(code)) {
      if (specifier.startsWith("data:") || specifier.startsWith("http:") || specifier.startsWith("https:")) continue;
      try {
        resolveImport(specifier, parent);
      } catch (err) {
        const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
        missing.push({
          file: relative(serverDir, file).split(sep).join("/"),
          specifier,
          message,
        });
      }
    }
  }
  return missing;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const serverDir = process.argv[2] || join(process.cwd(), ".output/server");
  const missing = await missingServerImports(serverDir);
  if (missing.length > 0) {
    console.error(`server output has imports that do not resolve (${missing.length})`);
    for (const item of missing.slice(0, 20)) {
      console.error(`${item.file}: ${item.specifier}`);
      if (item.message) console.error(`  ${item.message}`);
    }
    process.exit(1);
  }
}
