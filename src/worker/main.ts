import { commitMajorStep } from "../lib/auth/mfa-methods-core.ts";
import { getSql, withTransaction } from "../lib/db.ts";
import type { Query } from "../lib/accounting-core.ts";
import { noteWorkerPulse, runWorkbookQueue } from "../lib/import-worker.ts";
import type { WorkbookCommitJob } from "../lib/import-worker-core.ts";
import type { ImportActor } from "../lib/shared-import-meta.ts";

type Sql = Awaited<ReturnType<typeof getSql>>;

function qOf(sql: Sql): Query {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
}

async function chunkTx<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  return withTransaction((sql) => fn(qOf(sql)));
}

async function runCommit(job: WorkbookCommitJob): Promise<void> {
  const { commitEstimating } = await import("../lib/estimating-workbook-run.ts");
  const { estimatingSecret } = await import("../lib/estimating-workbook-seal.ts");
  const actor: ImportActor = {
    userId: job.userId,
    shopId: job.shopId,
    role: job.role,
    isOwner: job.isOwner,
  };
  const sql = await getSql();
  let spent = false;
  const tx: typeof chunkTx = (fn) =>
    withTransaction(async (db) => {
      const q = qOf(db);
      if (spent) return fn(q);
      const { value } = await commitMajorStep(
        q,
        job.userId,
        "workbook.import",
        job.grantId ?? "",
        process.env,
        String(job.batchId),
        () => fn(q),
      );
      spent = true;
      return value;
    });
  for (let step = 0; step < 200; step += 1) {
    const result = await commitEstimating(qOf(sql), tx, actor, job.batchId, estimatingSecret());
    if (result.done) return;
  }
  throw new Error("Workbook commit stopped before it finished.");
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL?.trim()) {
    console.error("The shop database is unset. The worker is not starting.");
    process.exit(1);
  }
  const sql = await getSql();
  const beat = async () => {
    await noteWorkerPulse(qOf(sql)).catch(() => {
      console.error("workbook worker heartbeat failed");
    });
  };
  await beat();
  const timer = setInterval(beat, 10_000);
  timer.unref?.();
  await runWorkbookQueue(process.env, runCommit);
  console.error("workbook worker is listening");
}

main().catch(() => {
  console.error("workbook worker stopped");
  process.exit(1);
});
