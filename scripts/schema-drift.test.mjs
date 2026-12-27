/**
 * Fresh Postgres (PGLite) + every migration, then the device writers.
 * A column the code inserts that migrations never create fails this test:
 * the write throws (and is logged), or a request-time ensure* adds the column
 * and the schema diff is not empty. This is the mem_used_mb / print_logo_id class.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { createServer } from "vite";
import { assertAcceptedEstimateBackfill } from "./frozen-estimate-backfill.mjs";

const savedDatabaseUrl = process.env.DATABASE_URL;
delete process.env.DATABASE_URL;
delete process.env.CROK_HOSTED_TENANT;

describe("schema drift", { concurrency: false }, () => {
  /** @type {import("vite").ViteDevServer | undefined} */
  let vite;

  after(async () => {
    if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDatabaseUrl;
    delete process.env.CROK_HOSTED_TENANT;
    await vite?.close();
  });

  it("fresh migrations accept ingest, gpu, ups, sentinel, storage, volume agent and rack ping writes", async () => {
    vite = await createServer({
      configFile: false,
      root: new URL("..", import.meta.url).pathname,
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
      resolve: { tsconfigPaths: true },
      logLevel: "error",
    });

    const db = await vite.ssrLoadModule("/src/lib/db.ts");
    const ingest = await vite.ssrLoadModule("/src/lib/ingest.ts");
    const ups = await vite.ssrLoadModule("/src/lib/ups.ts");
    const pings = await vite.ssrLoadModule("/src/lib/pings.ts");
    const usage = await vite.ssrLoadModule("/src/lib/storage-usage.ts");
    const jobs = await vite.ssrLoadModule("/src/lib/storage-volume-jobs.ts");
    const snaps = await vite.ssrLoadModule("/src/lib/storage-volume-snapshots.ts");
    const repl = await vite.ssrLoadModule("/src/lib/storage-volume-replication.ts");
    const tenant = await vite.ssrLoadModule("/src/lib/storage-tenant.ts");
    const core = await vite.ssrLoadModule("/src/lib/storage-volume-jobs-core.ts");

    const sql = await db.getSql();
    const before = await columns(sql);

    const logged = [];
    const orig = console.error;
    console.error = (...args) => {
      logged.push(args.map((part) => (part instanceof Error ? part.message : String(part))).join(" "));
      orig(...args);
    };

    try {
      const sentinel = {
        powerW: 42.5,
        utilPct: 12,
        memUsedMb: 1024,
        tempC: 48,
        sentinelJson: JSON.stringify({
          power: { current: 42.5, average: 40, peak: 55, profile: "balanced" },
          metrics: [
            { key: "board_temp", unit: "C", group: "board", label: "Board" },
            { key: "mla_temp", unit: "C", group: "mla", label: "MLA" },
          ],
          latest: { values: { board_temp: 47.2, mla_temp: 51.4 } },
        }),
      };
      await ingest.applyWorkerIngest({ kind: "sentinel", device: "edgekit", stats: sentinel });
      await ingest.applyGpuHeartbeat({
        powerW: 180,
        utilPct: 30,
        memUsedMb: 4096,
        tempC: 62,
        name: "NVIDIA GeForce RTX 4090",
      });
      await ups.saveUpsReading({ chargePct: 100, loadPct: 12, inputVac: 240, outputVac: 240, outputWatts: 400 });
      await pings.applyRackPings([{ id: "edgekit", name: "Modalix", ip: ["192", "168", "15", "82"].join("."), ms: 1, ok: true }]);

      const vol = await sql.query(
        `insert into storage_volume (name, node, pool, dataset, quota_bytes, purpose, status, created_by)
         values ('jobs', 'node2', 'tank', 'tank/crok/jobs', 10737418240, 'data', 'ready', 'schema-drift') returning id`,
      );
      const volumeId = Number(vol[0].id);
      const saved = await usage.saveUsageReport({
        node: "node2",
        pools: [{ node: "node2", pool: "tank", sizeBytes: 1e12, allocBytes: 1e11, freeBytes: 9e11, health: "ONLINE" }],
        datasets: [{ node: "node2", dataset: "tank/crok/jobs", usedBytes: 1000, availBytes: 2000, quotaBytes: 3000 }],
      });
      assert.equal(saved.volumesMatched, 1);

      await sql.query(
        `insert into storage_volume_job (volume_id, kind, node, pool, dataset, quota_bytes, status, requested_by)
         values ($1, 'resize', 'node2', 'tank', 'tank/crok/jobs', 21474836480, 'approved', 'owner')`,
        [volumeId],
      );
      const claimed = await jobs.claimJobs("node2");
      assert.equal(claimed.length, 1);
      const finished = await jobs.finishJob("node2", {
        id: Number(claimed[0].id),
        ok: true,
        quotaBytes: 21474836480,
        usedBytes: 1000,
        availBytes: 2000,
        message: "ok",
      });
      assert.equal(finished.updated, true);

      const snap = await snaps.saveSnapshotReport(
        "node2",
        core.parseSnapshotReport({
          snapshots: [{ dataset: "tank/crok/jobs", name: "auto-1", creation: 1_700_000_000, used: 10 }],
        }),
        core.parsePrunedReport({ pruned: [] }),
      );
      assert.equal(snap.saved, 1);

      const copied = await repl.saveReplicationReport(
        "node2",
        core.parseReplicationReport({
          replications: [{ dataset: "tank/crok/jobs", ok: true, snapshot: "crok-repl-202610191200", message: "", used: 10, avail: 20 }],
        }),
      );
      assert.equal(copied.saved, 1);

      process.env.CROK_HOSTED_TENANT = "acme";
      await sql.query(
        `insert into storage_tenant_parent (node, pool, tenant, dataset, want_quota_bytes, job_status, status)
         values ('node2', 'tank', 'acme', 'tank/tenants/acme', 107374182400, 'approved', 'planned')
         on conflict (node, pool) do update set tenant = excluded.tenant, dataset = excluded.dataset,
           want_quota_bytes = excluded.want_quota_bytes, job_status = 'approved'`,
      );
      const tenantJobs = await tenant.claimTenantJobs("node2");
      assert.equal(tenantJobs.length, 1);
      const tenantDone = await tenant.finishTenantJob(
        "node2",
        core.parseTenantResult({
          tenant: { pool: "tank", dataset: "tank/tenants/acme", ok: true, quota: 107374182400, used: 1, avail: 2, message: "set" },
        }),
      );
      assert.equal(tenantDone.updated, true);

      const coder = await vite.ssrLoadModule("/src/lib/coder-desk-store.ts");
      const coderQ = (text, params) => sql.query(text, params);
      const coderOwner = { signedIn: true, installOps: true, userId: "schema-drift" };
      await assert.rejects(
        () => coder.submitJob(coderQ, { signedIn: true, installOps: false, userId: "nope" }, { task: "no", skills: [] }),
        (err) => err?.status === 403,
      );
      const cred = await coder.createCredential(coderQ, coderOwner, { label: "drift" });
      const queued = await coder.submitJob(coderQ, coderOwner, { task: "Add a comment in the coder desk.", skills: [] });
      const coderClaim = await coder.claimNext(coderQ, cred.id, { model: "qwen3-coder:30b", version: "1.19.5", host: "coder-host" });
      assert.equal(coderClaim.job?.id, queued.id);
      assert.equal(coderClaim.job?.fresh, true);
      const marker = `crok_coder_${"a".repeat(24)}`;
      await coder.appendLog(coderQ, cred.id, queued.id, `Bearer ${marker}`);
      const storedLog = await sql.query(`select log_text from coder_jobs where id = $1`, [queued.id]);
      assert.match(storedLog[0].log_text, /redacted/);
      assert.doesNotMatch(storedLog[0].log_text, new RegExp("a".repeat(24)));
      await coder.finishJob(coderQ, cred.id, {
        id: queued.id,
        ok: true,
        branch: queued.branch,
        prUrl: "",
        checks: [{ name: "opencode", status: "pass" }],
        summary: "done",
        error: "",
        log: "",
      });
      const coderDone = await sql.query(`select status from coder_jobs where id = $1`, [queued.id]);
      assert.equal(coderDone[0].status, "succeeded");
    } finally {
      console.error = orig;
    }

    const noise = logged.filter((line) => /\[(ingest|changelog)\]/.test(line));
    assert.deepEqual(noise, [], `writer logged an error:\n${noise.join("\n")}`);

    const after = await columns(sql);
    const added = [...after].filter((name) => !before.has(name));
    assert.deepEqual(added, [], `writers added columns migrations do not create:\n${added.join("\n")}`);

    const samples = await sql.query(
      `select device_id, mem_used_mb, power_w from ingest_samples order by device_id`,
    );
    const byDevice = Object.fromEntries(samples.map((row) => [row.device_id, row]));
    assert.equal(Number(byDevice.edgekit?.power_w), 42.5);
    assert.equal(Number(byDevice.edgekit?.mem_used_mb), 1024);
    assert.equal(Number(byDevice.gpu?.power_w), 180);
    assert.equal(Number(byDevice.gpu?.mem_used_mb), 4096);

    const devices = await ingest.listDevices();
    const series = Object.fromEntries(devices.map((d) => [d.id, d.series]));
    assert.ok(series.edgekit?.length >= 1, "Modalix power series");
    assert.ok(series.gpu?.length >= 1, "4090 power series");

    const sentinelN = await sql.query(`select count(*)::int as n from sentinel_samples`);
    assert.ok(Number(sentinelN[0].n) >= 1, "sentinel samples");
    const rollup = await sql.query(
      `select count(*)::int as n from ingest_samples_1m where metric_key = 'power_w'`,
    );
    assert.ok(Number(rollup[0].n) >= 1, "power rollup");

    const upsN = await sql.query(`select count(*)::int as n from ups_readings`);
    assert.equal(Number(upsN[0].n), 1);
    const pools = await sql.query(`select count(*)::int as n from storage_pool_usage`);
    assert.equal(Number(pools[0].n), 1);
    const used = await sql.query(`select used_bytes from storage_volume where dataset = 'tank/crok/jobs'`);
    assert.equal(Number(used[0].used_bytes), 1000);
    const job = await sql.query(`select status from storage_volume_job`);
    assert.equal(job[0].status, "done");
    const shot = await sql.query(`select count(*)::int as n from storage_volume_snapshot`);
    assert.equal(Number(shot[0].n), 1);
    const policy = await sql.query(`select last_snapshot from storage_volume_replication_policy`);
    assert.equal(policy[0].last_snapshot, "crok-repl-202610191200");
    const ping = await sql.query(`select payload from ingest_devices where id = 'pings'`);
    assert.match(ping[0].payload, /Modalix/);
      const parent = await sql.query(`select job_status, quota_bytes from storage_tenant_parent where tenant = 'acme'`);
    assert.equal(parent[0].job_status, "done");
    assert.equal(Number(parent[0].quota_bytes), 107374182400);
    const coderJob = await sql.query(`select status from coder_jobs`);
    assert.equal(coderJob[0].status, "succeeded");
    const changes = await sql.query(`select count(*)::int as n from shop_changes`);
    assert.ok(Number(changes[0].n) >= 1, "volume agent audit line");
  });

  it("seeds an accepted estimate before 0265 and the company fill still applies", async () => {
    await assertAcceptedEstimateBackfill(assert);
  });
});

/** @param {{ query: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]> }} sql */
async function columns(sql) {
  const rows = await sql.query(
    `select c.table_name, c.column_name
       from information_schema.columns c
       join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'`,
  );
  return new Set(rows.map((row) => `${row.table_name}.${row.column_name}`));
}
