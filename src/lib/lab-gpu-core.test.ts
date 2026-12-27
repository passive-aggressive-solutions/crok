import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { STEP_UP_GRANT } from "./auth/mfa-methods-core.ts";
import { claimBidDocument } from "./gpu-bid.ts";
import {
  LAB_GPU_DENIED,
  LAB_GPU_NOTICE,
  canSetLabGpu,
  labGpuPauseFor,
  labGpuPausesPath,
  type LabGpuActor,
} from "./lab-gpu-core.ts";
import { setLabGpu } from "./lab-gpu-set.ts";
import { createAiLimiter } from "./ai-limit.ts";
import { ollamaRequest, setLabGpuReader } from "./ollama.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const OFF = { CROK_AUTH_MODE: "broker" };
const LOCAL = { CROK_AUTH_MODE: "local" };

const owner: LabGpuActor = { signedIn: true, userId: "ada", role: "owner", isOwner: true, installShop: true };
const admin: LabGpuActor = { signedIn: true, userId: "ben", role: "admin", installShop: true };
const foreman: LabGpuActor = { signedIn: true, userId: "cam", role: "foreman", installShop: true };
const otherShop: LabGpuActor = { signedIn: true, userId: "dee", role: "admin", installShop: false };
const developer: LabGpuActor = { signedIn: true, userId: "ev", role: "developer", isOwner: false, installShop: true };

function sqlOf(db: PGlite) {
  return async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params ?? [])).rows;
}

describe("lab GPU pause", () => {
  it("refuses chat and OCR when the switch is on and allows them when it is off", async () => {
    const db = new PGlite();
    const q = sqlOf(db);
    try {
      await db.exec(`
        create table lab_gpu_mode (
          id integer primary key,
          enabled boolean not null default false,
          updated_by text not null default '',
          updated_at timestamptz not null default now()
        );
        insert into lab_gpu_mode (id, enabled) values (1, false);
      `);
      assert.equal(await labGpuPauseFor(q, "chat"), null);
      assert.equal(await labGpuPauseFor(q, "ocr"), null);
      await q(`update lab_gpu_mode set enabled = true where id = 1`);
      assert.equal(await labGpuPauseFor(q, "chat"), LAB_GPU_NOTICE);
      assert.equal(await labGpuPauseFor(q, "ocr"), LAB_GPU_NOTICE);
      assert.equal(labGpuPausesPath("/api/chat"), true);
      assert.equal(labGpuPausesPath("/api/generate"), true);
      assert.equal(labGpuPausesPath("/v1/chat/completions"), true);
      assert.equal(labGpuPausesPath("/api/embed"), false);
      assert.equal(labGpuPausesPath("/api/embeddings"), false);
      const chat = read("src/lib/ollama.ts");
      const receipt = read("src/lib/ingest.ts");
      const bid = read("src/lib/gpu-bid.ts");
      assert.match(chat, /setLabGpuReader/);
      assert.match(chat, /labGpuPausesPath/);
      assert.doesNotMatch(chat, /from\s+["']\.\/db\.ts["']/);
      assert.match(read("src/lib/ai-chat.ts"), /armLabGpuPause/);
      assert.match(read("src/lib/ai-docs.ts"), /armLabGpuPause/);
      assert.match(read("src/lib/helper-brain.ts"), /armLabGpuPause/);
      assert.match(read("scripts/job-tasks.mjs"), /setLabGpuReader/);
      assert.match(read("packaging/build-deb.sh"), /lab-gpu-core\.ts/);
      assert.match(receipt, /labGpuPauseFor\(q, "ocr"\)/);
      assert.match(bid, /labGpuPauseFor\(q, "ocr"\)/);
    } finally {
      await db.close();
    }
  });

  it("stops a chat call before fetch when on, and still embeds", async () => {
    const limiter = createAiLimiter({ maxConcurrent: 1, maxQueue: 2, timeoutMs: 5_000 });
    let fetches = 0;
    const fetchImpl = async () => {
      fetches += 1;
      return new Response(JSON.stringify({ embeddings: [[1]] }), { status: 200 });
    };
    setLabGpuReader(async () => LAB_GPU_NOTICE);
    try {
      await assert.rejects(
        ollamaRequest("/api/chat", { model: "m", messages: [] }, { env: { OLLAMA_URL: "http://gpu.local" }, limiter, fetchImpl }),
        (err: unknown) => err instanceof Error && err.message === LAB_GPU_NOTICE,
      );
      assert.equal(fetches, 0);
      await ollamaRequest("/api/embed", { model: "my-embedder", input: "note" }, {
        env: { OLLAMA_URL: "http://gpu.local" },
        limiter,
        fetchImpl,
      });
      assert.equal(fetches, 1);
    } finally {
      setLabGpuReader(null);
    }
    fetches = 0;
    await ollamaRequest("/api/chat", { model: "m", messages: [] }, {
      env: { OLLAMA_URL: "http://gpu.local" },
      limiter,
      fetchImpl: async () => {
        fetches += 1;
        return new Response(JSON.stringify({ message: { content: "ok" } }), { status: 200 });
      },
    });
    assert.equal(fetches, 1);
  });

  it("refuses a bid claim while the switch is on and does not take the lease", async () => {
    const db = new PGlite();
    const q = sqlOf(db);
    try {
      await db.exec(`
        create table lab_gpu_mode (
          id integer primary key,
          enabled boolean not null default false,
          updated_by text not null default '',
          updated_at timestamptz not null default now()
        );
        insert into lab_gpu_mode (id, enabled) values (1, true);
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
          user_id text not null,
          shop_id text not null default 'shop-a',
          kind text,
          status text not null default 'queued',
          filename text not null,
          facts text not null default '{}',
          updated_at timestamptz not null default now()
        );
        insert into documents (user_id, filename, kind, status) values ('ada', 'packet.txt', 'bid', 'queued');
      `);
      const claimed = await claimBidDocument(q);
      assert.equal(claimed.empty, true);
      if (!claimed.empty) return;
      assert.equal(claimed.busyWith, LAB_GPU_NOTICE);
      const still = await q<{ status: string }>(`select status from documents`);
      assert.equal(still[0]?.status, "queued");
      const lease = await q<{ holder: string }>(`select holder from gpu_lease where id = 1`);
      assert.equal(lease[0]?.holder, "");
    } finally {
      await db.close();
    }
  });
});

describe("who can flip Lab GPU mode", () => {
  let db: PGlite;
  let q: ReturnType<typeof sqlOf>;

  after(async () => {
    await db?.close();
  });

  it("lets an owner or admin change it, writes an audit row, and refuses everyone else", async () => {
    db = new PGlite();
    q = sqlOf(db);
    await db.exec(`
      create table lab_gpu_mode (
        id integer primary key,
        enabled boolean not null default false,
        updated_by text not null default '',
        updated_at timestamptz not null default now()
      );
      insert into lab_gpu_mode (id) values (1);
      create table lab_gpu_audit (
        id bigserial primary key,
        at timestamptz not null default now(),
        actor_id text not null default '',
        enabled boolean not null
      );
    `);
    assert.equal(canSetLabGpu(owner), true);
    assert.equal(canSetLabGpu(admin), true);
    assert.equal(canSetLabGpu(foreman), false);
    assert.equal(canSetLabGpu(otherShop), false);
    assert.equal(canSetLabGpu(developer), false);
    assert.equal(canSetLabGpu({ signedIn: false, userId: "ada", role: "owner", isOwner: true }), false);
    await assert.rejects(() => setLabGpu(q, foreman, true, { env: OFF, grantId: "" }), new RegExp(LAB_GPU_DENIED));
    await assert.rejects(() => setLabGpu(q, otherShop, true, { env: OFF, grantId: "" }), new RegExp(LAB_GPU_DENIED));
    await assert.rejects(() => setLabGpu(q, developer, true, { env: OFF, grantId: "" }), new RegExp(LAB_GPU_DENIED));
    const none = await q<{ n: number }>(`select count(*)::int as n from lab_gpu_audit`);
    assert.equal(Number(none[0]?.n), 0);

    await assert.rejects(
      () => setLabGpu(q, owner, true, { env: LOCAL, grantId: "" }),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    const stillOff = await q<{ enabled: boolean }>(`select enabled from lab_gpu_mode where id = 1`);
    assert.equal(stillOff[0]?.enabled, false);

    const on = await setLabGpu(q, admin, true, { env: OFF, grantId: "" });
    assert.equal(on.enabled, true);
    const off = await setLabGpu(q, owner, false, { env: LOCAL, grantId: "" });
    assert.equal(off.enabled, false);
    const rows = await q<{ actor_id: string; enabled: boolean }>(`select actor_id, enabled from lab_gpu_audit order by id`);
    assert.deepEqual(rows, [
      { actor_id: "ben", enabled: true },
      { actor_id: "ada", enabled: false },
    ]);
    const same = await setLabGpu(q, owner, false, { env: OFF, grantId: "" });
    assert.equal(same.enabled, false);
    const after = await q<{ n: number }>(`select count(*)::int as n from lab_gpu_audit`);
    assert.equal(Number(after[0]?.n), 2);

    const server = read("src/lib/lab-gpu.ts");
    assert.match(server, /authMiddleware/);
    assert.equal((server.match(/createServerFn\(/g) ?? []).length, (server.match(/\.middleware\(\[authMiddleware\]\)/g) ?? []).length);
    assert.match(read("src/lib/auth/mfa-methods-core.ts"), /"ai.lab-gpu"/);
  });
});
