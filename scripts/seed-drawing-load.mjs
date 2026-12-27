#!/usr/bin/env node
/**
 * Load-test drawings for a staging vault.
 *
 *   node --experimental-strip-types scripts/seed-drawing-load.mjs --shop SHOP --user USER
 *   node --experimental-strip-types scripts/seed-drawing-load.mjs --shop SHOP --user USER --cleanup
 *
 * Refuses CROK_ENVIRONMENT=prod and a missing staging dataset prefix.
 * Files go through storeDrawing, so the database row, the volume object, and
 * the revision stay together. Cleanup removes only LOADTEST- rows whose
 * discipline is loadtest. A CLI run logs the delete. The desk button spends
 * a step-up grant.
 *
 * Flags: --count 2000 --cap-gb 15 --jobs 4 --real 20 --seed 1 --manifest path
 */
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

function flag(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  return process.argv[index + 1] ?? "";
}

function numberFlag(name, fallback) {
  const raw = flag(name);
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

async function main() {
  const { loadSeedDecision, planLoad, fakeDwg, LOADTEST_DISCIPLINE, LOAD_REVISION_BYTES } = await import(
    "../src/lib/engineering/load-seed.ts"
  );
  const gate = loadSeedDecision(process.env);
  if (!gate.ok) fail(gate.message, 2);

  const shopId = flag("--shop").trim();
  const userId = flag("--user").trim();
  if (!shopId || !userId) fail("Pass --shop and --user.");
  const cleanup = process.argv.includes("--cleanup");
  const url = databaseUrlForClient(process.env);
  if (!url) fail("Database is not configured.");
  const client = new pg.Client(pgClientOptions(url));
  await client.connect();
  const sql = {
    query: async (text, params = []) => (await client.query(text, params)).rows,
  };
  try {
    await sql.query(`select set_config('crok.shop_id', $1, false), set_config('crok.user_id', $2, false)`, [shopId, userId]);
    const user = await sql.query(`select id from "user" where id = $1`, [userId]);
    if (!user[0]) fail("That user was not found.");
    if (cleanup) {
      const { cleanupLoadtestDrawings } = await import("../src/lib/engineering/load-cleanup.ts");
      const { deleteModuleFile } = await import("../src/lib/module-volume.ts");
      const result = await cleanupLoadtestDrawings(sql, {
        shopId,
        userId,
        via: "cli",
        env: process.env,
        log: (line) => console.error(line),
        removeVolume: (volumeId, key) =>
          deleteModuleFile(sql, { moduleId: "engineering", volumeId, shopId, callerShopId: shopId, id: key }),
      });
      if (!result.ok) fail(result.message, 2);
      console.log(`removed ${result.drawings} drawings`);
      return;
    }
    const module = await sql.query(`select status from company_module where module_id = 'engineering'`);
    const status = String(module[0]?.status ?? "");
    if (status !== "live" && status !== "beta") fail("Turn Engineering to live or beta before loading drawings.");
    const count = Math.max(0, Math.floor(numberFlag("--count", 2000)));
    const capBytes = Math.floor(numberFlag("--cap-gb", 15) * 1024 * 1024 * 1024);
    const jobs = Math.max(1, Math.floor(numberFlag("--jobs", 4)));
    const real = Math.floor(numberFlag("--real", 20));
    const seed = Math.floor(numberFlag("--seed", 1)) || 1;
    const plan = planLoad({ count, capBytes, jobs, real, seed });
    const largest = plan.items.reduce((max, item) => Math.max(max, item.bytes), 0);
    const { DRAWING_MAX_BYTES_CAP } = await import("../src/lib/engineering/settings.ts");
    const cap = Math.min(DRAWING_MAX_BYTES_CAP, Math.max(largest, 100 * 1024 * 1024));
    await sql.query(
      `insert into drawing_vault_settings (shop_id, max_bytes)
       values ($1, $2)
       on conflict (shop_id) do update
         set max_bytes = greatest(coalesce(drawing_vault_settings.max_bytes, 0), excluded.max_bytes),
             updated_at = now()`,
      [shopId, cap],
    );
    console.error(`vault size cap is at least ${cap} bytes for this load`);
    const year = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric" }).format(new Date()));
    const jobIds = [];
    for (let i = 0; i < jobs; i += 1) {
      const number = `LT${String(i + 1).padStart(4, "0")}-${year}`;
      const name = `LOADTEST bay ${i + 1}`;
      const existing = await sql.query(`select id from field_jobs where shop_id = $1 and number = $2 limit 1`, [shopId, number]);
      if (existing[0]) {
        jobIds.push(Number(existing[0].id));
        continue;
      }
      const created = await sql.query(
        `insert into field_jobs (user_id, number, name, client, shop_id, year)
         values ($1, $2, $3, 'Load test', $4, $5)
         returning id`,
        [userId, number, name, shopId, year],
      );
      jobIds.push(Number(created[0].id));
    }
    const { storeDrawing, checkoutDrawing, checkInDrawing } = await import("../src/lib/engineering/store.ts");
    const actor = { userId, shopId, role: "owner", isOwner: true, access: { engineering: "admin" } };
    let stored = 0;
    let failed = 0;
    for (let index = 0; index < plan.items.length; index += 1) {
      const item = plan.items[index];
      const bytes = item.sample ? item.sample.bytes : fakeDwg(item.bytes, item.salt);
      try {
        const saved = await storeDrawing(sql, actor, {
          fieldJobId: jobIds[item.jobSlot] ?? jobIds[0],
          file: { filename: item.filename, bytes },
          title: item.title,
          drawingNumber: item.drawingNumber,
          discipline: LOADTEST_DISCIPLINE,
          comment: "loadtest",
        });
        if (!saved || !("drawingId" in saved)) {
          failed += 1;
          continue;
        }
        stored += 1;
        if (item.revision) {
          await checkoutDrawing(sql, actor, saved.drawingId);
          await checkInDrawing(sql, actor, {
            drawingId: saved.drawingId,
            file: { filename: item.filename, bytes: fakeDwg(LOAD_REVISION_BYTES, item.salt + 9000) },
            comment: "loadtest revision",
          });
        } else if (item.checkout) {
          await checkoutDrawing(sql, actor, saved.drawingId);
        }
      } catch (err) {
        failed += 1;
        console.error(err instanceof Error ? err.message : "A drawing was not stored.");
      }
      if ((index + 1) % 100 === 0) console.error(`stored ${index + 1}/${plan.items.length}`);
    }
    const manifestPath = flag("--manifest");
    if (manifestPath) {
      await writeFile(
        manifestPath,
        JSON.stringify(
          {
            shopId,
            count: stored,
            samples: plan.samples.map((sample) => ({
              filename: sample.filename,
              source: sample.source,
              license: sample.license,
              kind: sample.kind,
            })),
          },
          null,
          2,
        ),
      );
    }
    console.log(`stored ${stored} failed ${failed} bytes ${plan.bytes}`);
    if (!stored && failed) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (isMain) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : "Load test failed.";
    console.error(/postgres:\/\//i.test(message) ? "Load test failed." : message);
    process.exit(1);
  });
}
