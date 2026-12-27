import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  GPU_BID_HOLDER,
  GPU_RECEIPT_HOLDER,
  readGpuLease,
  reclaimStaleGpuWork,
  releaseGpuLease,
  tryAcquireGpuLease,
  type Query,
} from "./gpu-lease.ts";

async function fresh(): Promise<Query> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table gpu_lease (
      id smallint primary key,
      holder text not null default '',
      purpose text not null default '',
      job_ref text not null default '',
      acquired_at timestamptz,
      expires_at timestamptz
    );
    insert into gpu_lease (id) values (1);
    create table documents (
      id serial primary key,
      user_id text not null default 'ada',
      shop_id text not null default 'shop-a',
      kind text,
      status text not null default 'queued',
      filename text not null default 'packet.pdf',
      facts text not null default '{}',
      ocr_text text not null default '',
      read_errors int not null default 0,
      updated_at timestamptz not null default now()
    );
  `);
  return async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
}

describe("gpu lease", () => {

  it("two jobs never hold the lease at once", async () => {
    const q = await fresh();
    const first = await tryAcquireGpuLease(q, {
      holder: GPU_BID_HOLDER,
      purpose: "bid scoring: North Glass",
      jobRef: "bid:1",
    });
    const second = await tryAcquireGpuLease(q, {
      holder: GPU_RECEIPT_HOLDER,
      purpose: "receipt OCR",
      jobRef: "receipt:2",
    });
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.busyWith, "bid scoring: North Glass");
    const view = await readGpuLease(q);
    assert.equal(view.busy, true);
    assert.equal(view.holder, GPU_BID_HOLDER);
    assert.equal(view.jobRef, "bid:1");
    await releaseGpuLease(q, GPU_BID_HOLDER);
    const after = await readGpuLease(q);
    assert.equal(after.busy, false);
  });

  it("reclaims a stale lease and lets the next job take it", async () => {
    const q = await fresh();
    const held = await tryAcquireGpuLease(q, {
      holder: GPU_BID_HOLDER,
      purpose: "bid scoring",
      jobRef: "bid:9",
      now: new Date("2020-01-01T00:00:00.000Z"),
      ttlSec: 60,
    });
    assert.equal(held.ok, true);
    const next = await tryAcquireGpuLease(q, {
      holder: GPU_RECEIPT_HOLDER,
      purpose: "receipt OCR",
      jobRef: "receipt:3",
      now: new Date("2020-01-01T00:02:00.000Z"),
    });
    assert.equal(next.ok, true);
    const view = await readGpuLease(q, new Date("2020-01-01T00:02:00.000Z"));
    assert.equal(view.holder, GPU_RECEIPT_HOLDER);
    assert.equal(view.purpose, "receipt OCR");
    await releaseGpuLease(q, GPU_RECEIPT_HOLDER);
  });

  it("marks a failed bid failed instead of leaving it in ocr", async () => {
    const q = await fresh();
    const stuck = await q<{ id: number }>(
      `insert into documents (kind, status, filename, read_errors, updated_at)
       values ('bid', 'ocr', 'stuck.pdf', 2, now() - interval '30 minutes')
       returning id`,
    );
    const id = stuck[0]!.id;
    await reclaimStaleGpuWork(q);
    const row = await q<{ status: string; ocr_text: string; read_errors: number }>(
      `select status, ocr_text, read_errors from documents where id = $1`,
      [id],
    );
    assert.equal(row[0]?.status, "rejected");
    assert.match(row[0]?.ocr_text || "", /GPU timed out/);
    assert.equal(Number(row[0]?.read_errors), 3);
  });

  it("leaves a bid alone while its lease is still live", async () => {
    const q = await fresh();
    const live = await q<{ id: number }>(
      `insert into documents (kind, status, filename, read_errors, updated_at)
       values ('bid', 'ocr', 'live.pdf', 0, now() - interval '30 minutes')
       returning id`,
    );
    const id = live[0]!.id;
    const got = await tryAcquireGpuLease(q, {
      holder: GPU_BID_HOLDER,
      purpose: "bid scoring: live",
      jobRef: `bid:${id}`,
    });
    assert.equal(got.ok, true);
    await reclaimStaleGpuWork(q);
    const row = await q<{ status: string }>(`select status from documents where id = $1`, [id]);
    assert.equal(row[0]?.status, "ocr");
    await releaseGpuLease(q, GPU_BID_HOLDER);
  });
});
