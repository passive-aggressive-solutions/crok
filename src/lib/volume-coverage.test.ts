import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import {
  FILE_MODULES,
  KNOX_DROP_FEATURE,
  SANDBOX_FEATURE,
  VAULT_FEATURE,
  moduleLabel,
  volumeNotReadyMessage,
  volumeRequiredMessage,
} from "./module-files.ts";
import { installVolumeHost, memoryVolumeHost, requireModuleVolume } from "./module-volume.ts";
import { FILE_VOLUME_MODULES, missingFileVolumes, volumeCoverageWarning } from "../../scripts/volume-coverage-core.mjs";
import { volumeCoverageReport } from "../../scripts/volume-coverage.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function memorySql(db: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return sql;
}

describe("file volume coverage", () => {
  it("names Knox drops, Vault, and Sandbox, and the Sandbox volume to map", () => {
    const knox = volumeRequiredMessage("storage", KNOX_DROP_FEATURE);
    assert.match(knox, /Knox drops cannot save a file/);
    assert.match(knox, /Sandbox module has no volume assigned/);
    assert.match(knox, /maps Sandbox to knox\/crok\/storage-files/);
    assert.match(knox, /Company Modules → Volumes/);
    assert.doesNotMatch(knox, /^Sandbox saves files/);
    const vault = volumeRequiredMessage("storage", VAULT_FEATURE);
    assert.match(vault, /Vault cannot save a file/);
    assert.match(vault, /Sandbox/);
    const sandbox = volumeRequiredMessage("storage", SANDBOX_FEATURE);
    assert.match(sandbox, /^Sandbox cannot save a file/);
    assert.match(sandbox, /knox\/crok\/storage-files/);
    const planned = volumeNotReadyMessage("storage", "knox/crok/storage-files", "planned", KNOX_DROP_FEATURE);
    assert.match(planned, /Knox drops cannot save a file/);
    assert.match(planned, /which is planned/);
    assert.match(planned, /Company Modules → Volumes/);
  });

  it("the coverage list is the file-module registry", () => {
    assert.deepEqual(
      FILE_VOLUME_MODULES.map((m: { moduleId: string }) => m.moduleId),
      FILE_MODULES.map((m) => m.moduleId),
    );
    assert.deepEqual(
      FILE_VOLUME_MODULES.map((m: { datasetName: string }) => m.datasetName),
      FILE_MODULES.map((m) => m.datasetName),
    );
    assert.deepEqual(
      FILE_VOLUME_MODULES.map((m: { label: string }) => m.label),
      FILE_MODULES.map((m) => moduleLabel(m.moduleId)),
    );
    const storage = FILE_VOLUME_MODULES.find((m: { moduleId: string }) => m.moduleId === "storage");
    assert.ok(storage);
    assert.deepEqual(storage.features, [KNOX_DROP_FEATURE, VAULT_FEATURE]);
  });

  it("a ready but unmapped storage volume is still a warning, and a mapped ready volume is not", () => {
    const rows = [
      { moduleId: "job", status: "ready" },
      { moduleId: "estimate", status: "adopted" },
      { moduleId: "expense", status: "planned" },
      { moduleId: "local-ai", status: "retired" },
    ];
    const missing = missingFileVolumes(rows);
    assert.deepEqual(
      missing.map((m: { moduleId: string }) => m.moduleId),
      ["expense", "local-ai", "recruit", "storage", "software", "chat", "engineering"],
    );
    const text = volumeCoverageWarning(missing);
    assert.match(text, /^WARN  These file modules have no adopted or ready volume/);
    assert.match(text, /Company Modules → Volumes/);
    assert.match(text, /Sandbox \(Knox drops, Vault\)  knox\/crok\/storage-files/);
    assert.doesNotMatch(text, /Job  knox/);
    assert.equal(volumeCoverageWarning(missingFileVolumes(FILE_MODULES.map((m) => ({ moduleId: m.moduleId, status: "ready" })))), "");
    assert.match(volumeCoverageWarning(missingFileVolumes([], { CROK_ENVIRONMENT: "staging" })), /knox\/crok-staging\/jobs-files/);
    const stagingMissing = missingFileVolumes(
      [
        { moduleId: "job", status: "ready", dataset: "knox/crok/jobs-files" },
        { moduleId: "storage", status: "ready", dataset: "knox/crok-staging/storage-files" },
      ],
      { CROK_ENVIRONMENT: "staging" },
    );
    assert.ok(stagingMissing.some((m: { moduleId: string }) => m.moduleId === "job"));
    assert.equal(
      stagingMissing.some((m: { moduleId: string }) => m.moduleId === "storage"),
      false,
    );
    const stagingText = volumeCoverageWarning(stagingMissing);
    assert.match(stagingText, /Job  knox\/crok-staging\/jobs-files/);
    assert.doesNotMatch(stagingText, /Sandbox/);
  });

  it("doctor and update print the warning, and only --strict-volumes fails the run", async () => {
    const doctor = read("scripts/crok-doctor.mjs");
    const update = read("packaging/lib/update.sh");
    const ui = read("src/components/module-storage.tsx");
    assert.match(doctor, /--strict-volumes/);
    assert.match(doctor, /volumeCoverageReport/);
    assert.match(update, /scripts\/volume-coverage\.mjs/);
    assert.match(read("packaging/build-deb.sh"), /volume-coverage\.mjs,volume-coverage-core\.mjs/);
    assert.match(ui, /data-testid="volume-coverage-banner"/);
    assert.match(ui, /volumeCoverageWarning/);
    assert.match(read("src/lib/knox-drop.ts"), /KNOX_DROP_FEATURE/);
    assert.match(read("src/lib/vault.ts"), /VAULT_FEATURE/);
    assert.equal(existsSync(join(root, "src/lib/sandbox.ts")), false);
    assert.equal(
      FILE_MODULES.find((m) => m.moduleId === "storage")?.writers.map((w) => `${w.file}#${w.symbol}`).join(","),
      "src/lib/knox-drop.ts#putKnoxDrop,src/lib/vault.ts#uploadVault",
    );
    const secret = "coverage-secret-value";
    const unread = await volumeCoverageReport(
      { DATABASE_URL: `postgres://crok:${secret}@127.0.0.1:1/none` },
      { strict: false },
    );
    assert.match(unread.warning, /Could not read volume assignments/);
    assert.equal(unread.fail, false);
    assert.doesNotMatch(unread.warning, new RegExp(secret));
    const strict = await volumeCoverageReport(
      { DATABASE_URL: `postgres://crok:${secret}@127.0.0.1:1/none` },
      { strict: true },
    );
    assert.equal(strict.fail, true);
    assert.doesNotMatch(strict.warning, new RegExp(secret));
    const skipped = await volumeCoverageReport({});
    assert.equal(skipped.warning, "");
    assert.equal(skipped.fail, false);
  });

  it("Knox drops refuse with the Knox message when Sandbox has no volume", async () => {
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, mount_path text not null default '', status text not null default 'planned'
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
    `);
    const sql = memorySql(db);
    installVolumeHost(memoryVolumeHost());
    try {
      await db.query(
        `insert into storage_volume (name, node, pool, dataset, status) values ('storage-files', 'node2', 'knox', 'knox/crok/storage-files', 'ready')`,
      );
      await assert.rejects(() => requireModuleVolume(sql, "storage", KNOX_DROP_FEATURE), /Knox drops cannot save a file/);
      await assert.rejects(() => requireModuleVolume(sql, "storage", VAULT_FEATURE), /Vault cannot save a file/);
      await assert.rejects(() => requireModuleVolume(sql, "storage", SANDBOX_FEATURE), /Sandbox cannot save a file/);
    } finally {
      installVolumeHost(null);
    }
  });
});

describe("crok doctor volume flag", () => {
  it("rejects an unknown flag and accepts --strict-volumes without a database", () => {
    const bad = spawnSync(process.execPath, [join(root, "scripts/crok-doctor.mjs"), "--values"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--strict-volumes/);
    const ok = spawnSync(process.execPath, [join(root, "scripts/crok-doctor.mjs"), "--strict-volumes"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, CROK_INSTALL: "1" },
    });
    assert.notEqual(ok.status, 2);
    assert.doesNotMatch(ok.stdout, /WARN  These file modules/);
  });
});
