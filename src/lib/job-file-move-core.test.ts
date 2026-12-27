import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  HOST_MAX_BODY,
  cleanHostId,
  dropHost,
  moveBatch,
  moveStatus,
  newHostId,
  sha256,
  type FileHost,
  type Q,
} from "./job-file-move-core.ts";

let pg: PGlite;
const sql: Q = {
  async query<T>(text: string, params?: unknown[]) {
    return (await pg.query<T>(text, params as unknown[])).rows as T[];
  },
};

function memHost(): FileHost & { store: Map<string, Buffer> } {
  const store = new Map<string, Buffer>();
  return {
    store,
    async put(id, bytes) {
      store.set(id, Buffer.from(bytes));
    },
    async get(id) {
      return store.get(id) ?? null;
    },
  };
}

async function seed() {
  await pg.exec(`
    drop table if exists job_file_move_log;
    drop table if exists field_files;
    drop table if exists shop_files;
    create table shop_files (
      id serial primary key,
      user_id text not null default 'u1',
      filename text not null,
      content_type text not null default 'application/octet-stream',
      size int not null default 0,
      data bytea,
      host_id text,
      sha256 text,
      moved_at timestamptz
    );
    create table field_files (
      id serial primary key,
      job_id int not null default 1,
      folder_id int not null default 1,
      filename text not null,
      body text not null default '',
      size int not null default 0,
      data bytea,
      sha256 text,
      moved_at timestamptz
    );
    create table job_file_move_log (
      id serial primary key,
      source text not null check (source in ('shop_files', 'field_files')),
      row_id int not null,
      host_id text not null default '',
      bytes bigint not null default 0,
      sha256 text not null default '',
      ok boolean not null default false,
      error text not null default '',
      moved_by text not null default '',
      created_at timestamptz not null default now()
    );
  `);
}

before(async () => {
  pg = new PGlite();
});
beforeEach(async () => {
  await seed();
});
after(async () => {
  await pg.close();
});

describe("job-file-move-core", () => {
  it("sha256 and host ids are stable shapes", () => {
    const b = Buffer.from("hello");
    assert.equal(sha256(b), createHash("sha256").update(b).digest("hex"));
    assert.match(newHostId("shop_files", 12), /^sf12x[0-9a-f]+$/);
    assert.match(newHostId("field_files", 7), /^ff7x[0-9a-f]+$/);
    assert.equal(cleanHostId("ab-cd_12!!xyz"), "abcd12xyz");
    assert.throws(() => cleanHostId("short"), /Bad file host id/);
  });

  it("status reports zero when nothing is inline", async () => {
    const s = await moveStatus(sql);
    assert.deepEqual(
      s.map((r) => [r.source, r.inlineFiles, r.inlineBytes, r.movedFiles]),
      [
        ["field_files", 0, 0, 0],
        ["shop_files", 0, 0, 0],
      ],
    );
  });

  it("moves field_files and shop_files, clears bytea, and leaves a host pointer", async () => {
    const a = Buffer.from("job-drawing-bytes");
    const b = Buffer.from("shelf-record-bytes");
    await sql.query(`insert into field_files (filename, size, data) values ('a.pdf', $1, $2)`, [a.length, a]);
    await sql.query(`insert into shop_files (filename, size, data) values ('b.pdf', $1, $2)`, [b.length, b]);
    const host = memHost();
    const r = await moveBatch(sql, host, "owner-1");
    assert.equal(r.moved, 2);
    assert.equal(r.failed, 0);
    assert.equal(r.remaining, 0);
    assert.equal(r.bytes, a.length + b.length);

    const ff = await sql.query<{ body: string; data: Buffer | null; sha256: string; moved_at: string }>(
      `select body, data, sha256, moved_at::text from field_files where id = 1`,
    );
    assert.equal(ff[0].data, null);
    assert.match(ff[0].body, /^host:[a-z0-9]+$/i);
    assert.equal(ff[0].sha256, sha256(a));
    assert.ok(ff[0].moved_at);
    const hostId = ff[0].body.slice(5);
    assert.deepEqual(host.store.get(hostId), a);

    const sf = await sql.query<{ host_id: string; data: Buffer | null; sha256: string }>(
      `select host_id, data, sha256 from shop_files where id = 1`,
    );
    assert.equal(sf[0].data, null);
    assert.ok(sf[0].host_id);
    assert.equal(sf[0].sha256, sha256(b));
    assert.deepEqual(host.store.get(sf[0].host_id), b);

    const log = await sql.query<{ ok: boolean }>(`select ok from job_file_move_log order by id`);
    assert.equal(log.length, 2);
    assert.ok(log.every((row) => row.ok));
  });

  it("leaves the row alone when read-back does not match", async () => {
    const bytes = Buffer.from("keep-me");
    await sql.query(`insert into field_files (filename, size, data) values ('bad.bin', $1, $2)`, [bytes.length, bytes]);
    const host: FileHost = {
      async put() {},
      async get() {
        return Buffer.from("tampered");
      },
    };
    const r = await moveBatch(sql, host, "owner-1");
    assert.equal(r.moved, 0);
    assert.equal(r.failed, 1);
    assert.equal(r.remaining, 1);
    const row = await sql.query<{ data: Buffer | null; body: string }>(`select data, body from field_files where id = 1`);
    assert.ok(row[0].data);
    assert.equal(row[0].body, "");
    const log = await sql.query<{ ok: boolean; error: string }>(`select ok, error from job_file_move_log`);
    assert.equal(log[0].ok, false);
    assert.match(log[0].error, /Read-back/);
  });

  it("is idempotent: a second run finds nothing left", async () => {
    const bytes = Buffer.from("once");
    await sql.query(`insert into shop_files (filename, size, data) values ('once.txt', $1, $2)`, [bytes.length, bytes]);
    const host = memHost();
    const first = await moveBatch(sql, host, "owner-1");
    assert.equal(first.moved, 1);
    const second = await moveBatch(sql, host, "owner-1");
    assert.equal(second.moved, 0);
    assert.equal(second.remaining, 0);
  });

  it("dropHost puts slices and gets the whole file", async () => {
    const calls: { method: string; offset?: string; body?: number }[] = [];
    const store = new Map<string, Buffer>();
    const fake = (async (url: string, init?: RequestInit) => {
      const id = String(url).split("/").pop()!;
      if ((init?.method || "GET") === "PUT") {
        const offset = Number((init?.headers as Record<string, string>)?.["x-drop-offset"] ?? 0);
        const body = Buffer.from(init?.body as Uint8Array);
        calls.push({ method: "PUT", offset: String(offset), body: body.length });
        const prev = store.get(id) ?? Buffer.alloc(0);
        const next = Buffer.alloc(Math.max(prev.length, offset + body.length));
        prev.copy(next);
        body.copy(next, offset);
        store.set(id, next);
        return new Response(null, { status: 200 });
      }
      calls.push({ method: "GET" });
      const b = store.get(id);
      return b ? new Response(new Uint8Array(b), { status: 200 }) : new Response(null, { status: 404 });
    }) as typeof fetch;
    const host = dropHost("https://files.example", "tok", fake);
    const payload = Buffer.alloc(5 * 1024 * 1024 + 10, 7);
    await host.put("abc12345zzzz", payload);
    const got = await host.get("abc12345zzzz");
    assert.ok(got);
    assert.equal(got.length, payload.length);
    assert.equal(sha256(got), sha256(payload));
    assert.ok(calls.filter((c) => c.method === "PUT").length >= 2);
    for (const c of calls.filter((c) => c.method === "PUT")) assert.ok((c.body ?? 0) <= HOST_MAX_BODY, "slice over host limit");
  });

  it("one refused file does not block the rest and names the file", async () => {
    const a = Buffer.from("small-a");
    const big = Buffer.alloc(3_000_000, 1);
    const b = Buffer.from("small-b");
    for (const [n, buf] of [["a", a], ["big", big], ["b", b]] as const) {
      await sql.query(`insert into shop_files (filename, size, data) values ($1, $2, $3)`, [n, buf.length, buf]);
    }
    const mem = memHost();
    const host: FileHost = {
      async put(id, bytes) {
        if (bytes.length > 1_000_000) throw new Error("File host refused the copy (413)");
        return mem.put(id, bytes);
      },
      get: (id) => mem.get(id),
    };
    const r = await moveBatch(sql, host, "owner-1");
    assert.equal(r.moved, 2);
    assert.equal(r.failed, 1);
    assert.match(r.errors[0], /shop_files #2 \(big, 3\.0 MB\): File host refused the copy \(413\)/);
  });
});
