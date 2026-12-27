import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { installFileScan } from "../file-scan.ts";
import { installVolumeHost, memoryVolumeHost } from "../module-volume.ts";
import { browseDrawings, browseQuery } from "./browse.ts";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dwgBinary, dwgSpawnPlan, probeDwg2dxf, runBounded } from "./dwg-convert.ts";
import { ENGINEERING_NOT_FOUND } from "./gate.ts";
import { sampleDrawings } from "./load-seed.ts";
import { compareDrawings, PREVIEW_MESSAGE, previewCacheToken, previewDrawing } from "./preview.ts";
import type { VaultActor } from "./store.ts";
import { addDrawingRevision, storeDrawing } from "./store.ts";

const migration239 = readFileSync(new URL("../../../migrations/0239_drawing_vault.sql", import.meta.url), "utf8");
const migration240 = readFileSync(new URL("../../../migrations/0240_drawing_vault_upload.sql", import.meta.url), "utf8");
const migration252 = readFileSync(new URL("../../../migrations/0252_vault_blocked_extensions.sql", import.meta.url), "utf8");
const migration241 = readFileSync(new URL("../../../migrations/0241_drawing_vault_workflow.sql", import.meta.url), "utf8");
const migration242 = readFileSync(new URL("../../../migrations/0242_drawing_preview_cache.sql", import.meta.url), "utf8");

const ada: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: {} };
const look: VaultActor = { userId: "cam", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
const none: VaultActor = { userId: "cam", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "none" } };
const DWG = Buffer.from("AC1032plan");

function queued(db: { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> }): Sql {
  let chain = Promise.resolve();
  const sql = (async () => []) as unknown as Sql;
  sql.query = (<T>(text: string, params?: unknown[]) => {
    const run = chain.then(async () => (await db.query<T>(text, params ?? [])).rows);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }) as Sql["query"];
  return sql;
}

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table field_jobs (
      id serial primary key,
      shop_id text,
      user_id text not null default '',
      number text not null default '',
      name text not null default ''
    );
    create table employees (
      id serial primary key,
      shop_id text,
      user_id text,
      email text,
      name text,
      active boolean not null default true
    );
    create table job_cost_codes (id serial primary key);
    create table company_module (
      module_id text primary key,
      status text,
      installed boolean not null default false,
      ready boolean not null default false
    );
    create table storage_volume (
      id serial primary key,
      name text not null unique,
      node text not null,
      pool text not null,
      dataset text not null,
      quota_bytes bigint not null default 0,
      mount_path text not null default '',
      purpose text not null default '',
      status text not null default 'planned',
      created_by text not null default ''
    );
    create table company_module_volume (
      module_id text not null,
      volume_id int not null unique,
      primary key (module_id, volume_id)
    );
  `);
  await db.exec(migration239);
  await db.exec(migration240);
  await db.exec(migration252);
  await db.exec(migration241);
  await db.exec(migration242);
  await db.exec(`
    insert into company_module (module_id, status, installed, ready) values ('engineering', 'live', true, true);
    insert into storage_volume (name, node, pool, dataset, mount_path, status, created_by)
    values ('engineering-files', 'node2', 'knox', 'knox/crok/engineering-files', '/srv/crok/engineering-files', 'ready', 'ada');
    insert into company_module_volume (module_id, volume_id)
    select 'engineering', id from storage_volume where dataset = 'knox/crok/engineering-files';
    insert into field_jobs (shop_id, user_id, number, name) values ('shop-a', 'ada', '000100-2026', 'Panel');
    insert into drawing_vault_settings (shop_id, checkout_expiry_seconds, max_bytes) values ('shop-a', 3600, 104857600);
  `);
  return { db, sql: queued(db) };
}

describe("drawing preview and compare", () => {
  const host = memoryVolumeHost();
  installVolumeHost(host);
  installFileScan(async () => "clean");
  after(() => {
    installVolumeHost(null);
    installFileScan(null);
  });

  it("keeps the converter off the shell and out of the shop environment", () => {
    const plan = dwgSpawnPlan("dwg2dxf", "/tmp/in.dwg", "/tmp/out.dxf", "/tmp/crok-dwg");
    assert.equal(plan.shell, false);
    assert.deepEqual(Object.keys(plan.env).sort(), ["LANG", "PATH", "TMPDIR"]);
    assert.equal(plan.args[0], "-o");
    assert.throws(() => dwgBinary("dwg2dxf;rm"), /not allowed/);
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    assert.match(api, /previewDrawingFile[\s\S]*authMiddleware/);
    assert.match(api, /compareDrawingFiles[\s\S]*authMiddleware/);
    for (const name of ["vault-compare-tab.tsx", "drawing-preview.tsx", "drawing-compare.tsx"]) {
      const text = readFileSync(new URL(`../../components/${name}`, import.meta.url), "utf8");
      assert.equal(text.includes("overflow-auto"), false, name);
      assert.equal(text.includes("overflow-y-auto"), false, name);
    }
  });

  it("stops a converter that runs too long", async () => {
    const started = Date.now();
    const ran = await runBounded(
      { command: "/bin/sleep", args: ["3"], env: { PATH: "/usr/bin:/bin", LANG: "C", TMPDIR: "/tmp" }, cwd: "/tmp", shell: false },
      200,
    );
    assert.equal(ran.timedOut, true);
    assert.ok(Date.now() - started < 1500);
  });

  it("refuses preview and compare without Engineering access, and skips a file over the cap", async () => {
    const { db, sql } = await openDb();
    const sample = sampleDrawings(10).find((row) => row.kind === "dxf");
    assert.ok(sample);
    const stored = await storeDrawing(sql, ada, {
      fieldJobId: 1,
      file: { filename: sample.filename, bytes: sample.bytes },
      drawingNumber: sample.drawingNumber,
      title: sample.title,
    });
    assert.ok(stored && "drawingId" in stored);
    let called = false;
    const convert = async () => {
      called = true;
      return { ok: false as const, timedOut: true, missing: false, detail: "timeout" };
    };
    assert.deepEqual(await previewDrawing(sql, none, { drawingId: stored.drawingId }, { convert }), ENGINEERING_NOT_FOUND);
    assert.equal(called, false);
    const seen = await previewDrawing(sql, look, { drawingId: stored.drawingId }, { convert });
    assert.ok(seen && "available" in seen && seen.available);
    assert.match(Buffer.from(seen.bodyBase64 ?? "", "base64").toString("utf8"), /SECTION/);
    await db.exec(`update drawing_revisions set size_bytes = 40000000 where id = ${stored.revisionId}`);
    called = false;
    const large = await previewDrawing(sql, look, { drawingId: stored.drawingId }, { convert });
    assert.ok(large && "available" in large);
    assert.equal(large.available, false);
    assert.equal(large.message, PREVIEW_MESSAGE.too_large);
    assert.equal(called, false);
    const dwg = await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "plan.dwg", bytes: DWG } });
    assert.ok(dwg && "drawingId" in dwg);
    const timed = await previewDrawing(sql, look, { drawingId: dwg.drawingId }, { convert });
    assert.ok(timed && "message" in timed);
    assert.equal(timed.message, PREVIEW_MESSAGE.convert_timeout);
    assert.equal(called, true);
  });

  it("compares two drawings for a viewer and hides them from someone with no access", async () => {
    const { sql } = await openDb();
    const sample = sampleDrawings(12).find((row) => row.kind === "dxf");
    assert.ok(sample);
    const first = await storeDrawing(sql, ada, {
      fieldJobId: 1,
      file: { filename: "LOADTEST-SAMPLE-01.dxf", bytes: sample.bytes },
      drawingNumber: "LOADTEST-SAMPLE-01",
    });
    const second = await storeDrawing(sql, ada, {
      fieldJobId: 1,
      file: { filename: "LOADTEST-SAMPLE-02.dxf", bytes: sample.bytes },
      drawingNumber: "LOADTEST-SAMPLE-02",
    });
    assert.ok(first && "drawingId" in first && second && "drawingId" in second);
    const convert = async () => {
      throw new Error("DXF does not convert");
    };
    assert.deepEqual(
      await compareDrawings(sql, none, { leftDrawingId: first.drawingId, rightDrawingId: second.drawingId }, { convert }),
      ENGINEERING_NOT_FOUND,
    );
    const same = await compareDrawings(
      sql,
      look,
      { leftDrawingId: first.drawingId, rightDrawingId: second.drawingId },
      { convert },
    );
    assert.ok(same && "available" in same && same.available);
    assert.equal(same.changes.length, 0);
    assert.ok(same.unchanged > 0);
    const moved = Buffer.from(sample.bytes.toString("utf8").replace("CIRCLE", "CIRCLE").replace("40\n4", "40\n9"), "utf8");
    const third = await storeDrawing(sql, ada, {
      fieldJobId: 1,
      file: { filename: "LOADTEST-SAMPLE-03.dxf", bytes: moved },
      drawingNumber: "LOADTEST-SAMPLE-03",
    });
    assert.ok(third && "drawingId" in third);
    const diff = await compareDrawings(sql, look, { leftDrawingId: first.drawingId, rightDrawingId: third.drawingId }, { convert });
    assert.ok(diff && "changes" in diff && diff.available);
    assert.ok(diff.changes.some((row) => row.kind === "changed" || row.kind === "added" || row.kind === "removed"));
  });

  it("does not put a sort string into the statement", () => {
    const query = browseQuery("shop-a", { sort: "name; delete from drawings", q: "100%" });
    assert.equal(query.text.includes("delete from drawings"), false);
    assert.match(query.text, /left join field_jobs j on j.id = d\.field_job_id and j\.shop_id = d\.shop_id/);
    assert.match(readFileSync(new URL("./preview.ts", import.meta.url), "utf8"), /left join field_jobs j on j.id = d\.field_job_id and j\.shop_id = d\.shop_id/);
    assert.match(query.text, /order by d\.drawing_number/);
    assert.equal(query.params.includes("%100%%"), false);
    assert.ok(query.params.includes("%100%"));
  });

  it("lists and previews a drawing that has no job", async () => {
    const { db, sql } = await openDb();
    await db.exec(`alter table drawings alter column field_job_id drop not null`);
    const stored = await storeDrawing(sql, ada, {
      fieldJobId: null,
      file: { filename: "plan.dwg", bytes: DWG },
      drawingNumber: "NO-JOB",
      title: "Loose sheet",
    });
    assert.ok(stored && "drawingId" in stored);
    const page = await browseDrawings(sql, look, { q: "NO-JOB" });
    assert.ok(page && "rows" in page);
    assert.equal(page.rows.length, 1);
    assert.equal(page.rows[0]!.jobNumber, "");
    assert.equal(page.rows[0]!.fieldJobId, null);
    const seen = await previewDrawing(sql, look, { drawingId: stored.drawingId }, {
      convert: async () => ({ ok: false, timedOut: false, missing: false, detail: "" }),
    });
    assert.ok(seen && "drawingId" in seen);
    assert.equal(seen.drawingNumber, "NO-JOB");
    assert.equal(seen.jobNumber, "");
  });

  it("names each preview failure and does not log the file", async () => {
    const { db, sql } = await openDb();
    const logs: string[] = [];
    const orig = console.error;
    console.error = (line?: unknown) => {
      logs.push(String(line));
    };
    try {
      const stored = await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "plan.dwg", bytes: DWG } });
      assert.ok(stored && "revisionId" in stored);
      const rev = await db.query<{ volume_key: string; sha256: string }>(
        `select volume_key, sha256 from drawing_revisions where id = $1`,
        [stored.revisionId],
      );
      const volumeKey = rev.rows[0]!.volume_key;
      const prefix = [...host.store.keys()].find((item) => item.endsWith(`\0${volumeKey}`));
      assert.ok(prefix);
      const root = prefix.slice(0, prefix.lastIndexOf("\0") + 1);
      const put = (key: string, bytes: Buffer) => host.store.set(`${root}${key}`, Buffer.from(bytes));

      put(volumeKey, Buffer.from("%PDF-1.7 not a dwg"));
      const invalid = await previewDrawing(sql, look, { drawingId: stored.drawingId }, { convert: async () => { throw new Error("convert"); } });
      assert.ok(invalid && "message" in invalid);
      assert.equal(invalid.message, PREVIEW_MESSAGE.invalid_dwg);

      put(volumeKey, Buffer.from("AC1035newer"));
      const unsupported = await previewDrawing(sql, look, { drawingId: stored.drawingId }, { convert: async () => { throw new Error("convert"); } });
      assert.ok(unsupported && "message" in unsupported);
      assert.equal(unsupported.message, PREVIEW_MESSAGE.unsupported_version);

      put(volumeKey, DWG);
      const missingConverter = await previewDrawing(sql, look, { drawingId: stored.drawingId }, {
        convert: async () => ({ ok: false, timedOut: false, missing: true, detail: "missing" }),
      });
      assert.ok(missingConverter && "message" in missingConverter);
      assert.equal(missingConverter.message, PREVIEW_MESSAGE.converter_missing);

      const timed = await previewDrawing(sql, look, { drawingId: stored.drawingId }, {
        convert: async () => ({ ok: false, timedOut: true, missing: false, detail: "timeout" }),
      });
      assert.ok(timed && "message" in timed);
      assert.equal(timed.message, PREVIEW_MESSAGE.convert_timeout);

      const rejected = await previewDrawing(sql, look, { drawingId: stored.drawingId }, {
        convert: async () => ({ ok: false, timedOut: false, missing: false, detail: "failed" }),
      });
      assert.ok(rejected && "message" in rejected);
      assert.equal(rejected.message, PREVIEW_MESSAGE.invalid_dwg);

      await db.exec(`update drawing_revisions set volume_key = 'gone-key' where id = '${stored.revisionId}'`);
      const missing = await previewDrawing(sql, look, { drawingId: stored.drawingId }, { convert: async () => { throw new Error("convert"); } });
      assert.ok(missing && "message" in missing);
      assert.equal(missing.message, PREVIEW_MESSAGE.missing_file);

      await db.exec(`update drawing_revisions set volume_id = null where id = '${stored.revisionId}'`);
      const noVolume = await previewDrawing(sql, look, { drawingId: stored.drawingId }, { convert: async () => { throw new Error("convert"); } });
      assert.ok(noVolume && "message" in noVolume);
      assert.equal(noVolume.message, PREVIEW_MESSAGE.missing_file);

      await db.exec(
        `update drawing_revisions set volume_id = (select id from storage_volume limit 1), volume_key = '${volumeKey}', preview_volume_id = (select id from storage_volume limit 1), preview_volume_key = 'stale-preview', preview_sha256 = '${rev.rows[0]!.sha256}' where id = '${stored.revisionId}'`,
      );
      put(volumeKey, DWG);
      put("stale-preview", Buffer.from("this cache is not a dxf"));
      let converted = false;
      const fresh = Buffer.from("999\nLibreDWG 0.13.4\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n0\nENDSEC\n0\nEOF\n");
      const recovered = await previewDrawing(sql, look, { drawingId: stored.drawingId }, {
        convert: async () => {
          converted = true;
          return { ok: true, dxf: fresh };
        },
      });
      assert.equal(converted, true);
      assert.ok(recovered && "available" in recovered && recovered.available);
      assert.match(Buffer.from(recovered.bodyBase64 ?? "", "base64").toString("utf8"), /LINE/);
    } finally {
      console.error = orig;
    }
    assert.deepEqual(
      logs.filter((line) => line.startsWith("[drawing-preview]")).sort(),
      [
        "[drawing-preview] reason=converter_missing",
        "[drawing-preview] reason=convert_timeout",
        "[drawing-preview] reason=invalid_dwg",
        "[drawing-preview] reason=invalid_dwg",
        "[drawing-preview] reason=missing_file",
        "[drawing-preview] reason=missing_file",
        "[drawing-preview] reason=unsupported_version",
      ].sort(),
    );
    assert.equal(logs.some((line) => /plan\.dwg|NOTADWG|\/tmp|AC1032/.test(line)), false);
  });

  it("treats the newer revision as B when comparing a drawing with the one before it", async () => {
    const { sql } = await openDb();
    const older = Buffer.from("0\nSECTION\n2\nENTITIES\n0\nLINE\n5\n1A\n8\n0\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDSEC\n0\nEOF\n");
    const newer = Buffer.from("0\nSECTION\n2\nENTITIES\n0\nLINE\n5\n1A\n8\n0\n10\n0\n20\n0\n11\n1\n21\n0\n0\nLINE\n5\n1B\n8\n0\n10\n2\n20\n0\n11\n3\n21\n0\n0\nENDSEC\n0\nEOF\n");
    const stored = await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "sheet.dxf", bytes: older }, drawingNumber: "SHEET" });
    assert.ok(stored && "drawingId" in stored);
    const added = await addDrawingRevision(sql, ada, { drawingId: stored.drawingId, file: { filename: "sheet.dxf", bytes: newer } });
    assert.ok(added && "revisionId" in added);
    const diff = await compareDrawings(sql, look, { leftDrawingId: stored.drawingId }, { convert: async () => { throw new Error("dxf"); } });
    assert.ok(diff && "changes" in diff && diff.available);
    assert.ok(diff.changes.some((row) => row.kind === "added" && row.handle === "1B"));
    assert.equal(diff.changes.some((row) => row.kind === "removed"), false);
  });

  it("keeps X.dwg and X.dxf on separate preview caches", async () => {
    const { db, sql } = await openDb();
    const dxfBody = Buffer.from("999\nfrom-dxf\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n5\n20\n5\n11\n9\n21\n9\n0\nENDSEC\n0\nEOF\n");
    const dwgPreview = Buffer.from("999\nfrom-dwg\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n0\nENDSEC\n0\nEOF\n");
    const dwg = await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "X.dwg", bytes: DWG }, drawingNumber: "X" });
    const dxf = await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "X.dxf", bytes: dxfBody }, drawingNumber: "X" });
    assert.ok(dwg && "revisionId" in dwg && dxf && "revisionId" in dxf);
    let calls = 0;
    const seenDwg = await previewDrawing(sql, look, { drawingId: dwg.drawingId }, {
      convert: async () => {
        calls += 1;
        return { ok: true, dxf: dwgPreview };
      },
    });
    const seenDxf = await previewDrawing(sql, look, { drawingId: dxf.drawingId }, { convert: async () => { throw new Error("dxf"); } });
    assert.ok(seenDwg && "bodyBase64" in seenDwg && seenDxf && "bodyBase64" in seenDxf);
    assert.match(Buffer.from(seenDwg.bodyBase64 ?? "", "base64").toString("utf8"), /from-dwg/);
    assert.match(Buffer.from(seenDxf.bodyBase64 ?? "", "base64").toString("utf8"), /from-dxf/);
    const row = await db.query<{ sha256: string; preview_sha256: string; filename: string }>(
      `select sha256, preview_sha256, original_filename as filename from drawing_revisions where id = $1`,
      [dwg.revisionId],
    );
    assert.equal(row.rows[0]!.preview_sha256, previewCacheToken(dwg.revisionId, "X.dwg", row.rows[0]!.sha256));
    assert.notEqual(row.rows[0]!.preview_sha256, row.rows[0]!.sha256);
    await previewDrawing(sql, look, { drawingId: dwg.drawingId }, { convert: async () => { calls += 1; return { ok: true, dxf: dwgPreview }; } });
    assert.equal(calls, 1);
  });

  it("reports LibreDWG from a binary that runs, not from a path that only exists in config", async () => {
    assert.equal(await probeDwg2dxf(2000, "/tmp/crok-no-such-dwg2dxf"), "off");
    const dir = await mkdtemp(join(tmpdir(), "crok-dwg-probe-"));
    const bin = join(dir, "dwg2dxf");
    await writeFile(bin, "#!/bin/sh\nexit 1\n", { mode: 0o644 });
    assert.equal(await probeDwg2dxf(2000, bin), "off");
    await chmod(bin, 0o755);
    assert.equal(await probeDwg2dxf(2000, bin), "down");
    await writeFile(bin, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo dwg2dxf 0.13; exit 0; fi\nexit 1\n", { mode: 0o755 });
    assert.equal(await probeDwg2dxf(2000, bin), "up");
  });
});
