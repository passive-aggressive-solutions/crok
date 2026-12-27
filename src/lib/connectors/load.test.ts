/**
 * The production server bundle tree-shakes modules when package.json says
 * "sideEffects": false. Registration has to survive that, not only a source import.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";

const HOSTS = [
  "quickbooks.api.intuit.com",
  "api.xero.com",
  "rest.tsheets.com",
  "api.procore.com",
  "app.jobnimbus.com",
];

const IDS = ["qbo", "xero", "qbtime", "procore", "jobnimbus"];

describe("built connector registry", () => {
  it("keeps all five connectors when every module is side-effect free", async () => {
    const pkg = JSON.parse(await readFile(join(import.meta.dirname, "../../../package.json"), "utf8")) as { sideEffects?: unknown };
    assert.equal(pkg.sideEffects, false);

    const loadPath = join(import.meta.dirname, "load.ts");
    const bundle = await rolldown({
      input: "\0entry",
      treeshake: { moduleSideEffects: false },
      plugins: [
        {
          name: "connector-entry",
          resolveId(source) {
            if (source === "\0entry") return source;
            if (source.includes("import-connect-core") || source.includes("shared-import-meta")) return "\0stub";
            return null;
          },
          load(id) {
            if (id === "\0stub") {
              return [
                "export class ImportError extends Error {}",
                "export const asList = (v) => v;",
                "export const asRecord = (v) => v;",
                "export const needCred = () => '';",
                "export const publicFetch = async () => ({});",
                "export const refreshAccessToken = async () => '';",
                "export const toCsv = () => '';",
              ].join("\n");
            }
            if (id !== "\0entry") return null;
            return [
              `import { ensureConnectors } from ${JSON.stringify(loadPath)};`,
              "export function builtRegistry() {",
              "  return ensureConnectors().map((adapter) => ({",
              "    id: adapter.id,",
              "    hosts: adapter.allow.hosts.slice(),",
              "    hasPull: typeof adapter.pull === 'function',",
              "  }));",
              "}",
            ].join("\n");
          },
        },
      ],
    });
    const generated = await bundle.generate({ format: "esm" });
    const chunk = generated.output.find((item) => item.type === "chunk" && item.code.includes("builtRegistry"));
    assert.ok(chunk && chunk.type === "chunk", "bundle produced no registry chunk");
    for (const host of HOSTS) assert.match(chunk.code, new RegExp(host.replace(/\./g, "\\.")), host);
    for (const id of IDS) assert.match(chunk.code, new RegExp(`["']${id}["']`), id);

    const dir = await mkdtemp(join(tmpdir(), "crok-connectors-"));
    const file = join(dir, "registry.mjs");
    try {
      await writeFile(file, chunk.code);
      const mod = (await import(pathToFileURL(file).href)) as {
        builtRegistry: () => { id: string; hosts: string[]; hasPull: boolean }[];
      };
      const registry = mod.builtRegistry();
      assert.deepEqual(
        registry.map((row) => row.id),
        IDS,
      );
      for (const row of registry) {
        assert.equal(row.hasPull, true, row.id);
        assert.ok(row.hosts.length > 0, row.id);
      }
      const hosts = registry.flatMap((row) => row.hosts);
      for (const host of HOSTS) assert.ok(hosts.includes(host), host);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    await bundle.close();
  });
});
