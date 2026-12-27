import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;

/**
 * Production repro: the function's cwd (/var/task) is read-only. Run the logo upload/read
 * path from a read-only cwd with every fs write call trapped; nothing may touch the disk.
 */
describe("logo upload path with a read-only cwd", () => {
  const writes: string[] = [];
  const originals = new Map<string, unknown>();
  const trap = ["mkdir", "writeFile", "appendFile", "rename", "unlink", "rm", "copyFile"] as const;
  let cwd = "";
  let ro = "";
  before(() => {
    cwd = process.cwd();
    ro = mkdtempSync(join(tmpdir(), "crok-ro-"));
    chmodSync(ro, 0o555);
    process.chdir(ro);
    for (const name of trap) {
      for (const [mod, key] of [[fsp, `p.${name}`], [fs, `s.${name}`], [fs, `s.${name}Sync`]] as const) {
        const fn = key.slice(2);
        const target = mod as unknown as Record<string, unknown>;
        if (typeof target[fn] !== "function") continue;
        originals.set(`${key}`, target[fn]);
        target[fn] = (...args: unknown[]) => {
          writes.push(`${fn}(${String(args[0])})`);
          throw Object.assign(new Error(`EROFS: read-only file system, ${fn} '${String(args[0])}'`), { code: "EROFS" });
        };
      }
    }
  });
  after(() => {
    for (const [key, fn] of originals) {
      const mod = (key.startsWith("p.") ? fsp : fs) as unknown as Record<string, unknown>;
      mod[key.slice(2)] = fn;
    }
    process.chdir(cwd);
    chmodSync(ro, 0o755);
    rmSync(ro, { recursive: true, force: true });
  });

  it("stores accreditation and letterhead uploads in Postgres without any fs write", async () => {
    const store = await import("./logo-store.ts");
    const calls: { text: string; params: unknown[] }[] = [];
    const sql = { query: async <T,>(text: string, params: unknown[] = []) => (calls.push({ text, params }), [] as T[]) };
    const buf = Buffer.alloc(3 * 1024 * 1024, 1);
    await store.insertAccredLogo(sql, { shopId: "s", name: "ISO", contentType: "image/png", sortOrder: 0, createdBy: "u", buf });
    await store.insertLetterheadLogo(sql, { userId: "u", name: "Head", contentType: "image/png", buf });
    assert.equal(calls.length, 2);
    assert.match(calls[0].text, /insert into accreditation_logos[\s\S]*data/);
    assert.equal(calls[0].params.at(-1), buf);
    assert.equal(calls[1].params.at(-1), buf);
    assert.deepEqual(writes, []);
  });

  it("reads bytes from the row; a missing legacy file returns null and never writes", async () => {
    const store = await import("./logo-store.ts");
    assert.deepEqual((await store.logoBytes("accreditation", { data: Buffer.from([7]) }))?.toJSON().data, [7]);
    assert.equal(await store.logoBytes("logos", { data: null, storage_key: "123-abc" }), null);
    assert.equal(await store.readLegacyLogo("accreditation", "123-abc"), null);
    assert.equal(await store.readLegacyLogo("logos", "../../etc/passwd"), null);
    assert.deepEqual(writes, []);
  });
});

describe("no logo code path can create folders or write files", () => {
  it("logo modules and routes contain no fs write call", () => {
    const files = [
      "logo-store.ts",
      "accreditation.ts",
      "accreditation-core.ts",
      "logos.ts",
      "image-response.ts",
      join("..", "routes", "api", "accred-logo.ts"),
      join("..", "routes", "api", "letterhead-logo.ts"),
      join("..", "components", "accreditation-panel.tsx"),
    ];
    for (const f of files) {
      const src = readFileSync(join(here, f), "utf8");
      assert.doesNotMatch(src, /\b(mkdir|writeFile|appendFile|createWriteStream|unlink|rmSync|mkdtemp)\b/, f);
    }
  });
  it("attachment copies use the configurable data directory and swallow a read-only filesystem", () => {
    for (const file of ["jobs.ts", "ingest.ts"]) {
      const src = readFileSync(join(here, file), "utf8");
      assert.match(src, /attachmentDir\(/, file);
      assert.match(src, /await mkdir\(/, file);
      assert.doesNotMatch(src, /process\.env\.VERCEL/, file);
      assert.match(src, /catch/, file);
    }
  });
});
