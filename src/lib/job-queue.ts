/**
 * Enqueue a graphile-worker job. The schema is created by `crok migrate`
 * (and again, harmlessly, when crok-worker starts). When the schema is not
 * there yet (preview, PGLite, a database that has not been migrated), enqueue
 * returns false and the caller does the work itself.
 *
 * Payloads carry shopId. The worker reads that shop's mail settings only.
 * This file is not the shop jobs module (src/lib/jobs.ts).
 */
import { getSql } from "@/lib/db";
import { parseMailJob, parseOllamaJob, shopQueue, type MailJob, type OllamaJob } from "@/lib/jobs-core";

function missingQueue(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  return code === "42P01" || code === "42883" || code === "3F000";
}

export async function enqueueJob(
  task: string,
  payload: unknown,
  opts: { queueName?: string; maxAttempts?: number; jobKey?: string | null } = {},
): Promise<boolean> {
  const sql = await getSql();
  try {
    await sql.query(
      `select (graphile_worker.add_job(
          identifier => $1,
          payload => $2::json,
          queue_name => $3,
          max_attempts => $4,
          job_key => $5
        )).id`,
      [task, JSON.stringify(payload), opts.queueName ?? null, opts.maxAttempts ?? 8, opts.jobKey ?? null],
    );
    return true;
  } catch (err) {
    if (missingQueue(err)) return false;
    throw err;
  }
}

export async function enqueueMail(job: MailJob): Promise<boolean> {
  const parsed = parseMailJob(job);
  return enqueueJob("send_mail", parsed, { queueName: shopQueue(parsed.shopId), maxAttempts: 8 });
}

/**
 * AI work that does not need an answer in this request. crok-worker runs it
 * through the same Ollama limiter as a live call. Receipt and bid inference
 * on the 4090 stay in their own workers; they are not this process.
 */
export async function deferOllama(job: OllamaJob): Promise<"queued"> {
  const parsed = parseOllamaJob(job);
  const ok = await enqueueJob("ollama", parsed, { queueName: shopQueue(parsed.shopId), maxAttempts: 5 });
  if (!ok) throw new Error("Background jobs are not set up yet.");
  return "queued";
}
