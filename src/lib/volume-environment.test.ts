import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { installVolumeHost, memoryVolumeHost, putModuleFile } from "./module-volume.ts";
import {
  datasetFitsInstall,
  environmentLine,
  prefixDoctorMessage,
  prefixRefusal,
  readVolumeEnvironment,
} from "./volume-environment.ts";

function memorySql(db: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return sql;
}

describe("volume environment", () => {
  it("defaults to production and knox/crok", () => {
    const env = readVolumeEnvironment({});
    assert.equal(env.ok, true);
    assert.equal(env.environment, "prod");
    assert.equal(env.prefix, "knox/crok");
    assert.equal(datasetFitsInstall("knox/crok/jobs-files", env), true);
    assert.equal(datasetFitsInstall("knox/crok-staging/jobs-files", env), false);
    assert.equal(datasetFitsInstall("tank/crok/db-one", env), true);
    assert.equal(prefixDoctorMessage(env, [{ dataset: "knox/crok/jobs-files" }]), null);
  });

  it("staging only accepts knox/crok-staging module files", () => {
    const env = readVolumeEnvironment({ CROK_ENVIRONMENT: "staging" });
    assert.equal(env.prefix, "knox/crok-staging");
    assert.match(environmentLine(env), /Staging/);
    assert.equal(datasetFitsInstall("knox/crok-staging/estimate-files", env), true);
    assert.equal(datasetFitsInstall("knox/crok/estimate-files", env), false);
    assert.equal(datasetFitsInstall("knox/crok-staging/../crok/jobs-files", env), false);
    const doctor = prefixDoctorMessage(env, [{ dataset: "knox/crok/jobs-files" }]);
    assert.match(doctor ?? "", /outside knox\/crok-staging/);
    assert.match(doctor ?? "", /hidden from Assign volume/);
  });

  it("a mismatched prefix fails closed and the doctor does not echo it", () => {
    const secret = "prefix-secret-value";
    const env = readVolumeEnvironment({ CROK_ENVIRONMENT: "staging", CROK_DATASET_PREFIX: secret });
    assert.equal(env.ok, false);
    assert.match(env.detail, /do not match/);
    assert.equal(datasetFitsInstall("knox/crok-staging/jobs-files", env), false);
    assert.doesNotMatch(prefixRefusal("knox/crok/jobs-files", env), new RegExp(secret));
    assert.match(prefixDoctorMessage(env, []) ?? "", /do not match/);
  });

  it("the volumes screen shows the environment and refuses the other prefix", () => {
    const ui = readFileSync(new URL("../components/module-storage.tsx", import.meta.url), "utf8");
    const add = readFileSync(new URL("./storage-volumes.ts", import.meta.url), "utf8");
    assert.match(ui, /data-testid="volume-environment"/);
    assert.match(ui, /data-testid="volume-prefix-doctor"/);
    assert.match(ui, /datasetFitsInstall/);
    assert.match(add, /datasetFitsInstall/);
    assert.match(add, /prefixRefusal/);
  });

  it("staging does not write a prod dataset, and prod does not write a staging dataset", async () => {
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'planned', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
    `);
    const sql = memorySql(db);
    const host = memoryVolumeHost();
    installVolumeHost(host);
    const prevEnv = process.env.CROK_ENVIRONMENT;
    const prevPrefix = process.env.CROK_DATASET_PREFIX;
    try {
      const prod = await db.query<{ id: number }>(
        `insert into storage_volume (name, node, pool, dataset, status) values ('jobs-files', 'node2', 'knox', 'knox/crok/jobs-files', 'ready') returning id`,
      );
      await db.query(`insert into company_module_volume (module_id, volume_id) values ('job', $1)`, [prod.rows[0].id]);
      process.env.CROK_ENVIRONMENT = "staging";
      delete process.env.CROK_DATASET_PREFIX;
      await assert.rejects(
        () => putModuleFile(sql, { moduleId: "job", shopId: "shop-a", bytes: Buffer.from("nope") }),
        /outside knox\/crok-staging/,
      );
      assert.equal(host.store.size, 0);
      process.env.CROK_ENVIRONMENT = "prod";
      process.env.CROK_DATASET_PREFIX = "knox/crok-staging";
      await assert.rejects(
        () => putModuleFile(sql, { moduleId: "job", shopId: "shop-a", bytes: Buffer.from("nope") }),
        /do not match/,
      );
      assert.equal(host.store.size, 0);
    } finally {
      if (prevEnv === undefined) delete process.env.CROK_ENVIRONMENT;
      else process.env.CROK_ENVIRONMENT = prevEnv;
      if (prevPrefix === undefined) delete process.env.CROK_DATASET_PREFIX;
      else process.env.CROK_DATASET_PREFIX = prevPrefix;
      installVolumeHost(null);
    }
  });
});
