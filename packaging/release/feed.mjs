// Installer phase 7: rebuild releases/index.json (the release feed) from releases/<version>/.
// Usage: CROK_SITE=/path/to/site node feed.mjs <latest-version> [suite]
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export function buildFeed(site, latest, suite = "stable", now = new Date()) {
  const rel = join(site, "releases");
  const old = existsSync(join(rel, "index.json")) ? JSON.parse(readFileSync(join(rel, "index.json"), "utf8")) : { releases: [] };
  const dates = Object.fromEntries((old.releases ?? []).map((r) => [r.version, r.published]));
  const releases = readdirSync(rel)
    .filter((v) => v !== "latest" && statSync(join(rel, v)).isDirectory())
    .map((version) => {
      const dir = join(rel, version);
      const files = readdirSync(dir).filter((f) => /^crok_.+_(amd64|arm64)\.deb$/.test(f)).sort().map((f) => ({
        arch: f.match(/_(amd64|arm64)\.deb$/)[1],
        url: `releases/${encodeURIComponent(version)}/${f}`,
        size: statSync(join(dir, f)).size,
        sha256: readFileSync(join(dir, `${f}.sha256`), "utf8").split(/\s+/)[0],
        minisig: existsSync(join(dir, `${f}.minisig`)),
      }));
      return { version, published: dates[version] ?? now.toISOString(), files };
    })
    .filter((r) => r.files.length)
    .sort((a, b) => (a.published < b.published ? 1 : a.published > b.published ? -1 : 0));
  return { name: "crok", suite, latest, apt: { url: "apt", suite, component: "main", keyring: "crok-archive-keyring.gpg" }, releases };
}

if (process.argv[1] === import.meta.filename) {
  const site = process.env.CROK_SITE;
  const [latest, suite] = process.argv.slice(2);
  if (!site || !latest) { console.error("usage: CROK_SITE=DIR node feed.mjs VERSION [suite]"); process.exit(2); }
  writeFileSync(join(site, "releases", "index.json"), JSON.stringify(buildFeed(site, latest, suite), null, 2) + "\n");
}
