#!/usr/bin/env node
/**
 * Builds the two demo sites shown at /lab/sites (owner-only, hidden).
 *
 *   node scripts/lab-sites.mjs sample <astro-dist>   rebase an Astro build into lab-sites/sample
 *   node scripts/lab-sites.mjs preview                  lab-sites/sample + lab-sites/preview-replacements.json -> lab-sites/preview
 *   node scripts/lab-sites.mjs check                 fail if lab-sites/preview is not what the map produces
 *   node scripts/lab-sites.mjs v2 <astro-dist>       rebase the v2 concept build into lab-sites/concept (photos as .b64 text)
 *   node scripts/lab-sites.mjs v2-unpack <dir>       decode lab-sites/concept/img/*.b64 into <dir> to rebuild the source
 *
 * The Northline preview is plain find-and-replace: every text file of the sample site goes through the
 * list in lab-sites/preview-replacements.json, top to bottom. No Northline photos or logo files are used.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const LAB_DIR = resolve(here, "..", "lab-sites");

/** Files treated as text. Anything else is refused so no binary can slip into a variant. */
export const TEXT_FILE = /\.(html|css|svg|txt|xml|json|webmanifest)$/i;

/** Photos (img/) and favicon files (icons/) allowed in the v2 concept site. Stored as base64 text ("hero-1280.webp.b64") so the bundle stays text only. */
export const IMAGE_FILE = /\.(webp|jpg|png|ico)$/i;

/** Where a variant is served from. Root-absolute links are rewritten to this prefix. */
export function variantBase(id) {
  return "/lab/sites/" + id + "/";
}

/**
 * href="/x", src="/x" and action="/x" become href="<base>x". Protocol-relative (//) links are left alone, and so are
 * links already under /lab/sites/ (the lab switch between the current site and v2). srcset entries are rebased too.
 */
export function rebase(text, base) {
  return text
    .replace(/\b(href|src|action)="\/(?!\/|lab\/sites\/)/g, "$1=\"" + base)
    .replace(/\bsrcset="([^"]*)"/g, (_m, list) => 'srcset="' + list.replace(/(^|,\s*)\/(?!\/|lab\/sites\/)/g, "$1" + base) + '"');
}

export function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(dir, p).split("\\").join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

/** Apply the map to one text. Plain string replace, in order. Returns the text and which rules fired. */
export function applyReplacements(text, map, hits = new Set()) {
  let out = text;
  if (map.rebase) {
    if (out.includes(map.rebase.from)) hits.add("rebase");
    out = out.split(map.rebase.from).join(map.rebase.to);
  }
  map.replacements.forEach((rule, i) => {
    if (!rule.find) throw new Error("replacement " + i + " has an empty find");
    if (!out.includes(rule.find)) return;
    hits.add(i);
    out = out.split(rule.find).join(rule.replace);
  });
  return out;
}

/** Derive the variant from the sample files ({ "index.html": "<html>…" }). Every rule must fire at least once. */
export function deriveVariant(sampleFiles, map) {
  const hits = new Set();
  const out = {};
  for (const [name, text] of Object.entries(sampleFiles)) out[name] = applyReplacements(text, map, hits);
  map.replacements.forEach((rule, i) => {
    if (!hits.has(i)) throw new Error("replacement never matched (the sample changed?): " + JSON.stringify(rule.find.slice(0, 60)));
  });
  return out;
}

export function readTextFiles(dir) {
  const files = {};
  for (const name of listFiles(dir)) {
    if (!TEXT_FILE.test(name)) throw new Error("not a text file: " + name);
    files[name] = readFileSync(join(dir, name), "utf8");
  }
  return files;
}

function writeFiles(dir, files) {
  rmSync(dir, { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
}

export function readMap() {
  return JSON.parse(readFileSync(join(LAB_DIR, "preview-replacements.json"), "utf8"));
}

/** The preview files: every sample file through the map, plus a copy of the map itself so the gallery can show it. */
export function buildNorthline() {
  const map = readMap();
  const files = deriveVariant(readTextFiles(join(LAB_DIR, "sample")), map);
  files["replacements.json"] = JSON.stringify(map, null, 2) + "\n";
  return files;
}

/**
 * The v2 concept site from an Astro build: text files rebased to /lab/sites/concept/, photos (img/ only) as base64
 * text with a .b64 suffix. Anything else is refused.
 */
export function buildV2(dist) {
  const base = variantBase("concept");
  const files = {};
  for (const name of listFiles(dist)) {
    const p = join(dist, name);
    if (TEXT_FILE.test(name)) files[name] = rebase(readFileSync(p, "utf8"), base);
    else if (/\.svg$/i.test(name) && name.startsWith("icons/")) files[name] = readFileSync(p, "utf8");
    else if (IMAGE_FILE.test(name) && (name.startsWith("img/") || name.startsWith("icons/"))) files[name + ".b64"] = readFileSync(p).toString("base64") + "\n";
    else throw new Error("not a text or photo file: " + name);
  }
  return files;
}

function main(argv) {
  const [cmd, arg] = argv;
  if (cmd === "sample") {
    if (!arg) throw new Error("usage: lab-sites.mjs sample <astro-dist>");
    const src = readTextFiles(resolve(arg));
    const files = {};
    for (const [name, text] of Object.entries(src)) files[name] = rebase(text, variantBase("sample"));
    writeFiles(join(LAB_DIR, "sample"), files);
    console.log("sample: " + Object.keys(files).length + " files");
  } else if (cmd === "preview") {
    const files = buildNorthline();
    writeFiles(join(LAB_DIR, "preview"), files);
    console.log("preview: " + Object.keys(files).length + " files");
  } else if (cmd === "v2") {
    if (!arg) throw new Error("usage: lab-sites.mjs v2 <astro-dist>");
    const files = buildV2(resolve(arg));
    writeFiles(join(LAB_DIR, "concept"), files);
    console.log("concept: " + Object.keys(files).length + " files");
  } else if (cmd === "v2-unpack") {
    if (!arg) throw new Error("usage: lab-sites.mjs v2-unpack <dir>");
    const dir = join(LAB_DIR, "concept", "img");
    mkdirSync(resolve(arg), { recursive: true });
    for (const name of listFiles(dir).filter((n) => n.endsWith(".b64"))) {
      writeFileSync(join(resolve(arg), name.slice(0, -4)), Buffer.from(readFileSync(join(dir, name), "utf8"), "base64"));
    }
    // favicon set: base64 files decode, plain (svg) files copy, into the sibling public/icons
    const icons = join(LAB_DIR, "concept", "icons");
    const iconOut = join(resolve(arg), "..", "icons");
    mkdirSync(iconOut, { recursive: true });
    for (const name of listFiles(icons)) {
      if (name.endsWith(".b64")) writeFileSync(join(iconOut, name.slice(0, -4)), Buffer.from(readFileSync(join(icons, name), "utf8"), "base64"));
      else writeFileSync(join(iconOut, name), readFileSync(join(icons, name)));
    }
    console.log("unpacked into " + resolve(arg));
  } else if (cmd === "check") {
    const want = buildNorthline();
    const have = readTextFiles(join(LAB_DIR, "preview"));
    const a = Object.keys(want).sort().join("\n");
    const b = Object.keys(have).sort().join("\n");
    if (a !== b) throw new Error("lab-sites/preview has different files than the map produces; run: node scripts/lab-sites.mjs preview");
    for (const name of Object.keys(want)) {
      if (want[name] !== have[name]) throw new Error("lab-sites/preview/" + name + " is out of date; run: node scripts/lab-sites.mjs preview");
    }
    console.log("lab-sites/preview matches the replacement map");
  } else {
    throw new Error("usage: lab-sites.mjs sample <astro-dist> | preview | check | v2 <astro-dist> | v2-unpack <dir>");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
