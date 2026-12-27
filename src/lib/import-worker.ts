import { createRequire } from "node:module";
import type { Query } from "./accounting-core.ts";
import {
  WORKER_PULSE_NAME,
  WORKER_QUEUES,
  type WorkbookCommitJob,
  workerPulseFresh,
} from "./import-worker-core.ts";

const require = createRequire(import.meta.url);

type Queue = {
  start(): Promise<unknown>;
  createQueue(name: string): Promise<void>;
  send(name: string, data: object, options?: { singletonKey?: string }): Promise<string | null>;
  work(name: string, handler: (jobs: { data: WorkbookCommitJob }[]) => Promise<void>): Promise<string>;
  on(event: string, handler: (err: unknown) => void): void;
};

let queue: Queue | null = null;

function connectionString(settings: NodeJS.ProcessEnv): string {
  const url = settings.DATABASE_URL;
  if (!url || !url.trim()) throw new Error("The shop database is unset.");
  return url;
}

async function openQueue(settings: NodeJS.ProcessEnv): Promise<Queue> {
  if (queue) return queue;
  const QueueClient = require("pg-boss") as new (url: string) => Queue;
  const next = new QueueClient(connectionString(settings));
  next.on("error", () => {
    console.error("workbook queue error");
  });
  await next.start();
  await next.createQueue(WORKER_QUEUES.workbookCommit);
  queue = next;
  return next;
}

export async function workerPulseSeen(q: Query, now = Date.now()): Promise<boolean> {
  const rows = await q<{ seen_at: string | Date | null }>(
    `select seen_at from crok_worker_pulse where name = $1`,
    [WORKER_PULSE_NAME],
  );
  return workerPulseFresh(rows[0]?.seen_at ?? null, now);
}

export async function noteWorkerPulse(q: Query): Promise<void> {
  await q(
    `insert into crok_worker_pulse (name, seen_at) values ($1, now())
     on conflict (name) do update set seen_at = now()`,
    [WORKER_PULSE_NAME],
  );
}

export async function enqueueWorkbookCommit(settings: NodeJS.ProcessEnv, job: WorkbookCommitJob): Promise<void> {
  const q = await openQueue(settings);
  await q.send(WORKER_QUEUES.workbookCommit, job, { singletonKey: `batch:${job.batchId}` });
}

export async function workbookCommitStatus(
  q: Query,
  shopId: string,
  batchId: number,
): Promise<{ done: boolean; phase: string; assemblies: number; status: string }> {
  const rows = await q<{ status: string; assemblies: number | null; phase: string | null }>(
    `select status,
            (summary->'counts'->>'assemblies')::int as assemblies,
            options#>>'{commit,phase}' as phase
       from shop_import_batches
      where id = $1 and shop_id = $2 and kind = 'estimating_workbook'`,
    [batchId, shopId],
  );
  const row = rows[0];
  if (!row) return { done: false, phase: "missing", assemblies: 0, status: "missing" };
  const assemblies = Number(row.assemblies) || 0;
  if (row.status === "committed") return { done: true, phase: "finish", assemblies, status: "committed" };
  return { done: false, phase: row.phase || "queued", assemblies, status: row.status || "committing" };
}

export async function runWorkbookQueue(settings: NodeJS.ProcessEnv, run: (job: WorkbookCommitJob) => Promise<void>): Promise<void> {
  const q = await openQueue(settings);
  await q.work(WORKER_QUEUES.workbookCommit, async (jobs) => {
    for (const job of jobs) await run(job.data);
  });
}
