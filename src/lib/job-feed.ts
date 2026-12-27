/**
 * Owner/Admin controls for the public job feed. Every function requires a
 * signed-in install Owner or Admin. The public careers pages do not use this file.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { enqueueJob } from "@/lib/job-queue";
import { FEED_MAX_PAGE, FEED_SOURCES, parseBoardCsv, parsePriorityStates, validateBoard, type FeedSource } from "@/lib/job-feed-core";
import { US_STATE_CODES } from "@/lib/recruit-core";
import { JOB_FEED_SEED } from "@/lib/job-feed-seed";
import { feedTableReady, readActiveJobCounts, readBoardJobs, readFeedStateCounts, readPriorityStates, type BoardJobsPage } from "@/lib/job-feed-sync";

const DENIED = "Only an Owner or Admin can manage the job feed.";

async function adminSql(userId: string) {
  const me = await shopAccessFor(userId);
  if (!me.installOps) throw new Error(DENIED);
  const sql = await getSql();
  if (!(await feedTableReady(sql))) throw new Error("The job feed turns on when this change reaches production.");
  return sql;
}

export type FeedBoardRow = {
  id: number;
  source: string;
  token: string;
  employer: string;
  enabled: boolean;
  lastFetchAt: string | null;
  lastStatus: string;
  lastError: string;
  lastFetched: number;
  lastUpserted: number;
  lastExpired: number;
  lastTooOld: number;
  lastExpiredMissing: number;
  lastExpiredAge: number;
  lastReason: string;
  lastDurationMs: number;
  activeCount: number;
};

export type FeedAdminView = {
  ready: boolean;
  boards: FeedBoardRow[];
  priorityStates: string[];
  stateCounts: { state: string; n: number }[];
};

export const getJobFeedAdmin = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<FeedAdminView> => {
    const me = await shopAccessFor(context.userId);
    if (!me.installOps) throw new Error(DENIED);
    const sql = await getSql();
    if (!(await feedTableReady(sql))) return { ready: false, boards: [], priorityStates: ["KY", "TN"], stateCounts: [] };
    const rows = await sql.query<{
      id: number; source: string; board_token: string; employer_name: string; enabled: boolean;
      last_fetch_at: string | null; last_status: string; last_error: string;
      last_fetched: number; last_upserted: number; last_expired: number; last_duration_ms: number;
      last_too_old: number; last_expired_missing: number; last_expired_age: number; last_reason: string;
    }>(
      `select id, source, board_token, employer_name, enabled, last_fetch_at::text, last_status, last_error,
              last_fetched, last_upserted, last_expired, last_duration_ms,
              last_too_old, last_expired_missing, last_expired_age, last_reason
         from recruit_feed_board order by employer_name, source, id`,
    );
    const [priorityStates, stateCounts, activeCounts] = await Promise.all([
      readPriorityStates(sql),
      readFeedStateCounts(sql),
      readActiveJobCounts(sql),
    ]);
    return {
      ready: true,
      priorityStates,
      stateCounts,
      boards: rows.map((r) => ({
        id: r.id,
        source: r.source,
        token: r.board_token,
        employer: r.employer_name,
        enabled: r.enabled,
        lastFetchAt: r.last_fetch_at,
        lastStatus: r.last_status,
        lastError: r.last_error,
        lastFetched: r.last_fetched,
        lastUpserted: r.last_upserted,
        lastExpired: r.last_expired,
        lastTooOld: r.last_too_old,
        lastExpiredMissing: r.last_expired_missing,
        lastExpiredAge: r.last_expired_age,
        lastReason: r.last_reason,
        lastDurationMs: r.last_duration_ms,
        activeCount: activeCounts.get(r.id) ?? 0,
      })),
    };
  });

export const getJobFeedBoardJobs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .inputValidator(z.object({
    boardId: z.number().int().positive(),
    q: z.string().max(80).optional(),
    page: z.number().int().positive().max(FEED_MAX_PAGE).optional(),
  }))
  .handler(async ({ context, data }): Promise<BoardJobsPage> => {
    const sql = await adminSql(context.userId);
    const page = await readBoardJobs(sql, { boardId: data.boardId, q: data.q, page: data.page });
    if (!page) throw new Error("That board is not on the list.");
    return page;
  });

const BoardInput = z.object({
  source: z.enum(FEED_SOURCES),
  token: z.string().max(400).default(""),
  employer: z.string().max(160),
  enabled: z.boolean().default(true),
});

export const saveJobFeedBoard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(BoardInput)
  .handler(async ({ context, data }) => {
    const problem = validateBoard(data);
    if (problem) throw new Error(problem);
    const sql = await adminSql(context.userId);
    await sql.query(
      `insert into recruit_feed_board (source, board_token, employer_name, enabled)
       values ($1, $2, $3, $4)
       on conflict (source, board_token) do update set employer_name = excluded.employer_name, enabled = excluded.enabled, updated_at = now()`,
      [data.source, data.token.trim(), data.employer.trim(), data.enabled],
    );
    return { ok: true };
  });

export const setJobFeedBoardEnabled = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const sql = await adminSql(context.userId);
    const rows = await sql.query<{ id: number }>(
      `update recruit_feed_board set enabled = $2, updated_at = now() where id = $1 returning id`,
      [data.id, data.enabled],
    );
    if (!rows[0]) throw new Error("That board is not on the list.");
    return { ok: true };
  });

export const importJobFeedCsv = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ csv: z.string().max(100_000) }))
  .handler(async ({ context, data }) => {
    const parsed = parseBoardCsv(data.csv);
    if (parsed.errors.length && parsed.rows.length === 0) throw new Error(parsed.errors[0] ?? "Nothing to import.");
    const sql = await adminSql(context.userId);
    let saved = 0;
    for (const row of parsed.rows) {
      await upsertBoard(sql, row.source, row.token, row.employer, row.enabled);
      saved += 1;
    }
    return { saved, errors: parsed.errors.slice(0, 20) };
  });

export const importJobFeedSeed = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await adminSql(context.userId);
    for (const row of JOB_FEED_SEED) await upsertBoard(sql, row.source, row.token, row.employer, true);
    return { saved: JOB_FEED_SEED.length };
  });

export const saveJobFeedPriority = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ states: z.array(z.string().max(2)).max(US_STATE_CODES.length) }))
  .handler(async ({ context, data }) => {
    const states = data.states.map((code) => code.toUpperCase()).filter((code) => (US_STATE_CODES as readonly string[]).includes(code));
    const unique = [...new Set(states)];
    if (!unique.length) throw new Error("Pick at least one state.");
    const sql = await adminSql(context.userId);
    const ready = await sql.query<{ a: string | null }>(`select to_regclass('recruit_feed_settings')::text as a`);
    if (!ready[0]?.a) throw new Error("The job feed turns on when this change reaches production.");
    await sql.query(
      `insert into recruit_feed_settings (id, priority_states) values (1, $1)
       on conflict (id) do update set priority_states = excluded.priority_states`,
      [unique.join(",")],
    );
    return { states: parsePriorityStates(unique.join(",")) };
  });

export const queueJobFeed = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await adminSql(context.userId);
    try {
      const queued = await enqueueJob("fetch_job_feed", { force: true }, { maxAttempts: 2, jobKey: "fetch_job_feed_now" });
      if (!queued) throw new Error("Background jobs are not set up yet.");
    } catch (err) {
      if ((err as { code?: string }).code !== "23505") throw err;
    }
    return { queued: true };
  });

async function upsertBoard(
  sql: Awaited<ReturnType<typeof getSql>>,
  source: FeedSource,
  token: string,
  employer: string,
  enabled: boolean,
) {
  await sql.query(
    `insert into recruit_feed_board (source, board_token, employer_name, enabled)
     values ($1, $2, $3, $4)
     on conflict (source, board_token) do update set employer_name = excluded.employer_name, enabled = excluded.enabled, updated_at = now()`,
    [source, token.trim(), employer.trim(), enabled],
  );
}
