import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { seedSample } from "./seed-sample.mjs";
import { SAMPLE_SEED_DEV_ENV } from "./sample-seed-gate.mjs";
import { adoptSampleRecord, createOwnerRecord } from "./crok-admin-owner.mjs";
import { readSetupStatus } from "./crok-setup-status.mjs";

async function migrated() {
  const db = new PGlite();
  const dir = join(import.meta.dirname, "..", "migrations");
  const files = (await readdir(dir)).filter((n) => n.endsWith(".sql")).sort();
  for (const name of files) {
    await db.exec(await readFile(join(dir, name), "utf8"));
  }
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  return { q };
}

test("sample seed still needs setup; adopt-sample and create-owner report complete", async () => {
  const { q } = await migrated();
  assert.equal((await seedSample(q, SAMPLE_SEED_DEV_ENV)).loaded, true);
  const sampleOnly = await readSetupStatus(q);
  assert.equal(sampleOnly.complete, false);
  assert.equal(sampleOnly.wizardDone, false);
  assert.match(sampleOnly.ownerEmail, /@sample\.invalid$/);

  await q(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ('staging-owner', 'Pat Owner', 'pat.owner@example.test', false, now(), now())`,
  );
  await q(`insert into shop_owner (email, source) values ('pat.owner@example.test', 'cli')`);
  const seated = await readSetupStatus(q);
  assert.equal(seated.complete, true);
  assert.equal(seated.wizardDone, false);
  assert.equal(seated.ownerEmail, "pat.owner@example.test");

  await q("begin");
  const adopted = await adoptSampleRecord(q, { email: "pat.owner@example.test" }, SAMPLE_SEED_DEV_ENV);
  await q("commit");
  assert.equal(adopted.adopted, true);
  const afterAdopt = await readSetupStatus(q);
  assert.equal(afterAdopt.complete, true);
  assert.equal(afterAdopt.wizardDone, false);
  assert.equal(afterAdopt.ownerEmail, "pat.owner@example.test");
});

test("create-owner reports setup complete without closing the wizard", async () => {
  const { q } = await migrated();
  assert.equal((await seedSample(q, SAMPLE_SEED_DEV_ENV)).loaded, true);
  await q("begin");
  const owner = await createOwnerRecord(q, { email: "pat.owner@example.test", name: "Pat Owner" }, SAMPLE_SEED_DEV_ENV);
  await q("commit");
  assert.equal(owner.adopted, true);
  const status = await readSetupStatus(q);
  assert.equal(status.complete, true);
  assert.equal(status.wizardDone, false);
  assert.equal(status.ownerEmail, "pat.owner@example.test");
});
