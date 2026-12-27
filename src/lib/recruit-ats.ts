import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { volumeRequiredMessage } from "@/lib/module-files";
import { requireCleanUpload } from "@/lib/file-scan";
import { putModuleFile, requireSealedStore } from "@/lib/module-volume";
import { seal, unseal } from "@/lib/recruit-file-crypto";
import { RECRUIT_NOT_READY, ctx, readJobs, readStages, writable, ensureStages, type Ctx } from "@/lib/recruit";
import { canEditJob, type RecruitJob, type RecruitStage } from "@/lib/recruit-core";
import {
  CANDIDATE_SOURCES,
  RECOMMENDATIONS,
  canManageCandidates,
  fileOpenBlock,
  canScore,
  canSeeNotes,
  hiddenScorecardCount,
  purgeAfter,
  safeFilename,
  validateCandidate,
  validateMove,
  validateResume,
  validateScorecard,
  visibleScorecards,
  RESUME_TYPES,
  type Recommendation,
  type ScanStatus,
  type Scorecard,
} from "@/lib/recruit-ats-core";

/**
 * Recruit, phase 2 (internal only): applicant tracking. Every call is signed in, scoped to the
 * caller's shop and to jobs their Recruit role can see (readJobs filters). Every look at a
 * candidate is written to recruit_event (the access log). Resumes are encrypted before they are
 * stored and never served without a signed-in, allowed user.
 */

async function atsReady(c: Ctx): Promise<boolean> {
  const r = await c.sql.query<{ a: string | null; b: string | null }>(
    `select to_regclass('recruit_application')::text as a, to_regclass('recruit_event')::text as b`,
  );
  return Boolean(r[0]?.a && r[0]?.b);
}

export async function atsCtx(userId: string, write = false): Promise<Ctx> {
  const c = write ? await writable(userId) : await ctx(userId);
  if (!c.ready || !(await atsReady(c))) throw new Error(RECRUIT_NOT_READY);
  return c;
}

export async function actorName(c: Ctx): Promise<string> {
  if (c.employeeId <= 0) return "Owner";
  const r = await c.sql.query<{ name: string }>(`select name from employees where id = $1 and shop_id = $2`, [c.employeeId, c.shopId]);
  return r[0]?.name ?? "Someone";
}

export async function logEvent(c: Ctx, userId: string, a: { applicationId?: number | null; candidateId?: number | null; action: string; detail?: string }) {
  await c.sql.query(
    `insert into recruit_event (shop_id, application_id, candidate_id, actor_user_id, actor_name, action, detail) values ($1,$2,$3,$4,$5,$6,$7)`,
    [c.shopId, a.applicationId ?? null, a.candidateId ?? null, userId, await actorName(c), a.action, a.detail ?? ""],
  );
}

async function visibleJob(c: Ctx, jobId: number): Promise<RecruitJob> {
  const [job] = await readJobs(c, jobId);
  if (!job) throw new Error("That job isn't one you can see.");
  return job;
}

export type AppRow = { id: number; job_id: number; candidate_id: number; stage_id: number | null; rejected_reason: string; created_at: string; name: string; email: string; phone: string; source: string; is_demo: boolean };

export async function loadApp(c: Ctx, id: number): Promise<{ app: AppRow; job: RecruitJob; manage: boolean }> {
  const r = await c.sql.query<AppRow>(
    `select a.id, a.job_id, a.candidate_id, a.stage_id, a.rejected_reason, a.created_at::text,
            k.name, k.email, k.phone, k.source, k.is_demo
       from recruit_application a join recruit_candidate k on k.id = a.candidate_id
      where a.id = $1 and a.shop_id = $2`,
    [id, c.shopId],
  );
  const app = r[0];
  if (!app) throw new Error("That candidate isn't one you can see.");
  const job = await visibleJob(c, app.job_id);
  return { app, job, manage: canManageCandidates(c.role, canEditJob(c.role, c.employeeId, job)) };
}

async function readCards(c: Ctx, applicationIds: number[]): Promise<(Scorecard & { applicationId: number })[]> {
  if (applicationIds.length === 0) return [];
  const rows = await c.sql.query<{ id: number; application_id: number; employee_id: number; author_name: string; rating: number | null; recommendation: string; notes: string; submitted_at: string | null }>(
    `select id, application_id, employee_id, author_name, rating, recommendation, notes, submitted_at::text
       from recruit_scorecard where application_id = any($1::int[]) order by submitted_at nulls last, id`,
    [applicationIds],
  );
  return rows.map((r) => ({
    id: r.id, applicationId: r.application_id, employeeId: r.employee_id, authorName: r.author_name, rating: r.rating,
    recommendation: r.recommendation as Recommendation, notes: r.notes, submittedAt: r.submitted_at,
  }));
}

/* ---------------- Board ---------------- */

export type BoardCard = {
  id: number;
  candidateId: number;
  name: string;
  email: string;
  source: string;
  stageId: number | null;
  rejectedReason: string;
  appliedAt: string;
  files: number;
  scorecards: number;
  myScorecard: "none" | "draft" | "submitted";
  isDemo: boolean;
};
export type JobBoard = { job: RecruitJob; stages: RecruitStage[]; cards: BoardCard[]; canManage: boolean; role: Ctx["role"] };

export const getJobBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ jobId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<JobBoard> => {
    const c = await atsCtx(context.userId);
    await ensureStages(c);
    const job = await visibleJob(c, data.jobId);
    const [stages, rows] = await Promise.all([
      readStages(c),
      c.sql.query<AppRow & { files: number }>(
        `select a.id, a.job_id, a.candidate_id, a.stage_id, a.rejected_reason, a.created_at::text,
                k.name, k.email, k.phone, k.source, k.is_demo,
                (select count(*)::int from recruit_file f where f.application_id = a.id) as files
           from recruit_application a join recruit_candidate k on k.id = a.candidate_id
          where a.shop_id = $1 and a.job_id = $2 order by a.created_at`,
        [c.shopId, job.id],
      ),
    ]);
    const cards = await readCards(c, rows.map((r) => r.id));
    const first = stages.find((s) => s.kind === "active")?.id ?? stages[0]?.id ?? null;
    const known = new Set(stages.map((s) => s.id));
    await logEvent(c, context.userId, { action: "viewed_board", detail: `${job.title} (${rows.length} candidates)` });
    return {
      job,
      stages,
      role: c.role,
      canManage: canManageCandidates(c.role, canEditJob(c.role, c.employeeId, job)),
      cards: rows.map((r) => {
        const mine = cards.find((k) => k.applicationId === r.id && k.employeeId === c.employeeId && c.employeeId > 0);
        return {
          id: r.id, candidateId: r.candidate_id, name: r.name, email: c.role === "interviewer" ? "" : r.email, source: r.source,
          stageId: r.stage_id != null && known.has(r.stage_id) ? r.stage_id : first,
          rejectedReason: c.role === "interviewer" ? "" : r.rejected_reason, appliedAt: r.created_at, files: r.files,
          scorecards: cards.filter((k) => k.applicationId === r.id && k.submittedAt).length,
          myScorecard: mine ? (mine.submittedAt ? "submitted" : "draft") : "none",
          isDemo: r.is_demo,
        };
      }),
    };
  });

export const addCandidate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({
    jobId: z.number().int().positive(),
    name: z.string().max(160),
    email: z.string().max(200).default(""),
    phone: z.string().max(40).default(""),
    source: z.enum(CANDIDATE_SOURCES).default("manual"),
  }))
  .handler(async ({ context, data }): Promise<{ id: number }> => {
    const c = await atsCtx(context.userId, true);
    const job = await visibleJob(c, data.jobId);
    if (!canManageCandidates(c.role, canEditJob(c.role, c.employeeId, job))) throw new Error("Only the hiring team for this job can add candidates.");
    const bad = validateCandidate(data);
    if (bad) throw new Error(bad);
    await ensureStages(c);
    const stages = await readStages(c);
    const first = stages.find((s) => s.kind === "active") ?? stages[0];
    const email = data.email.trim().toLowerCase();
    // Same person applying to a second job keeps one candidate record.
    let candidateId: number | undefined;
    if (email) {
      const ex = await c.sql.query<{ id: number }>(`select id from recruit_candidate where shop_id = $1 and lower(email) = $2 order by id limit 1`, [c.shopId, email]);
      candidateId = ex[0]?.id;
    }
    if (!candidateId) {
      const r = await c.sql.query<{ id: number }>(
        `insert into recruit_candidate (shop_id, name, email, phone, source, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
        [c.shopId, data.name.trim(), email, data.phone.trim(), data.source, context.userId],
      );
      candidateId = r[0]!.id;
    }
    const ins = await c.sql.query<{ id: number }>(
      `insert into recruit_application (shop_id, job_id, candidate_id, stage_id) values ($1,$2,$3,$4)
       on conflict (job_id, candidate_id) do nothing returning id`,
      [c.shopId, job.id, candidateId, first?.id ?? null],
    );
    if (!ins[0]) throw new Error("That person is already on this job.");
    await logEvent(c, context.userId, { applicationId: ins[0].id, candidateId, action: "added", detail: `to ${job.title}` });
    await noteChange(context.userId, "recruit", `{who} added a candidate to ${job.title}.`);
    return { id: ins[0].id };
  });

export const moveCandidate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), stageId: z.number().int().positive(), reason: z.string().max(500).default("") }))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const c = await atsCtx(context.userId, true);
    const { app, manage } = await loadApp(c, data.id);
    if (!manage) throw new Error("Only the hiring team for this job can move candidates.");
    const stages = await readStages(c);
    const to = stages.find((s) => s.id === data.stageId);
    const bad = validateMove(to?.kind, data.reason);
    if (bad) throw new Error(bad);
    const rejected = to!.kind === "rejected";
    await c.sql.query(
      `update recruit_application set stage_id = $3, rejected_reason = $4, updated_at = now() where id = $1 and shop_id = $2`,
      [app.id, c.shopId, to!.id, rejected ? data.reason.trim() : ""],
    );
    // Retention: rejected candidates are purged 2 years after rejection (purge job lands with the careers site).
    await c.sql.query(`update recruit_candidate set purge_after = $3 where id = $1 and shop_id = $2`, [app.candidate_id, c.shopId, rejected ? purgeAfter(new Date()) : null]);
    const from = stages.find((s) => s.id === app.stage_id)?.name ?? "—";
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "moved", detail: `${from} → ${to!.name}${rejected ? `: ${data.reason.trim()}` : ""}` });
    return { ok: true };
  });

/* ---------------- One candidate ---------------- */

export type CandidateFile = { id: number; filename: string; mime: string; size: number; scanStatus: ScanStatus; createdAt: string };
export type CandidateNote = { id: number; authorName: string; body: string; createdAt: string };
export type CandidateEvent = { id: number; actorName: string; action: string; detail: string; createdAt: string };
export type CandidateView = {
  id: number;
  jobId: number;
  jobTitle: string;
  name: string;
  email: string;
  phone: string;
  source: string;
  stageId: number | null;
  rejectedReason: string;
  canManage: boolean;
  canScore: boolean;
  notes: CandidateNote[] | null;
  scorecards: Scorecard[];
  hiddenScorecards: number;
  myScorecard: Scorecard | null;
  files: CandidateFile[];
  events: CandidateEvent[] | null;
};

export const getCandidate = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<CandidateView> => {
    const c = await atsCtx(context.userId);
    const { app, job, manage } = await loadApp(c, data.id);
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "viewed" });
    const [cards, files, notes, events] = await Promise.all([
      readCards(c, [app.id]),
      c.sql.query<{ id: number; filename: string; mime: string; size: number; scan_status: ScanStatus; created_at: string }>(
        `select id, filename, mime, size, scan_status, created_at::text from recruit_file where application_id = $1 and shop_id = $2 order by id desc`,
        [app.id, c.shopId],
      ),
      canSeeNotes(c.role)
        ? c.sql.query<{ id: number; author_name: string; body: string; created_at: string }>(
            `select id, author_name, body, created_at::text from recruit_note where application_id = $1 order by created_at desc`, [app.id])
        : Promise.resolve(null),
      manage
        ? c.sql.query<{ id: number; actor_name: string; action: string; detail: string; created_at: string }>(
            `select id, actor_name, action, detail, created_at::text from recruit_event where shop_id = $1 and application_id = $2 order by created_at desc limit 100`,
            [c.shopId, app.id])
        : Promise.resolve(null),
    ]);
    const mine = cards.find((k) => k.employeeId === c.employeeId && c.employeeId > 0) ?? null;
    const interviewer = c.role === "interviewer";
    return {
      id: app.id, jobId: job.id, jobTitle: job.title, name: app.name,
      email: interviewer ? "" : app.email, phone: interviewer ? "" : app.phone, source: app.source,
      stageId: app.stage_id, rejectedReason: interviewer ? "" : app.rejected_reason, canManage: manage,
      canScore: canScore(c.role, c.employeeId, mine ?? undefined) === null,
      notes: notes ? notes.map((n) => ({ id: n.id, authorName: n.author_name, body: n.body, createdAt: n.created_at })) : null,
      scorecards: visibleScorecards(c.role, c.employeeId, cards),
      hiddenScorecards: hiddenScorecardCount(c.role, c.employeeId, cards),
      myScorecard: mine,
      files: files.map((f) => ({ id: f.id, filename: f.filename, mime: f.mime, size: f.size, scanStatus: f.scan_status, createdAt: f.created_at })),
      events: events ? events.map((e) => ({ id: e.id, actorName: e.actor_name, action: e.action, detail: e.detail, createdAt: e.created_at })) : null,
    };
  });

export const addCandidateNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), body: z.string().max(10000) }))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const c = await atsCtx(context.userId, true);
    const { app, manage } = await loadApp(c, data.id);
    if (!manage) throw new Error("Only the hiring team for this job can add notes.");
    if (!data.body.trim()) throw new Error("Write something first.");
    await c.sql.query(
      `insert into recruit_note (application_id, author_employee_id, author_name, body) values ($1,$2,$3,$4)`,
      [app.id, c.employeeId > 0 ? c.employeeId : null, await actorName(c), data.body.trim()],
    );
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "noted" });
    return { ok: true };
  });

export const saveScorecard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({
    id: z.number().int().positive(),
    rating: z.number().int().nullable().default(null),
    recommendation: z.enum(RECOMMENDATIONS).default(""),
    notes: z.string().max(10000).default(""),
    submit: z.boolean().default(false),
  }))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const c = await atsCtx(context.userId, true);
    const { app } = await loadApp(c, data.id); // interviewers reach this only for jobs they're assigned to
    const [mine] = (await readCards(c, [app.id])).filter((k) => k.employeeId === c.employeeId);
    const no = canScore(c.role, c.employeeId, mine) ?? validateScorecard(data);
    if (no) throw new Error(no);
    // `submitted_at is null` guard: a submitted card can never be overwritten, even by a racing request.
    await c.sql.query(
      `insert into recruit_scorecard (application_id, employee_id, author_name, rating, recommendation, notes, submitted_at)
       values ($1,$2,$3,$4,$5,$6, case when $7 then now() end)
       on conflict (application_id, employee_id) do update
         set rating = excluded.rating, recommendation = excluded.recommendation, notes = excluded.notes,
             submitted_at = excluded.submitted_at, updated_at = now()
         where recruit_scorecard.submitted_at is null`,
      [app.id, c.employeeId, await actorName(c), data.rating, data.recommendation, data.notes, data.submit],
    );
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: data.submit ? "submitted_scorecard" : "saved_scorecard_draft" });
    return { ok: true };
  });

/* ---------------- Resumes ---------------- */

export const uploadResume = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), filename: z.string().max(200), base64: z.string().max(4_300_000) }))
  .handler(async ({ context, data }): Promise<{ id: number }> => {
    const c = await atsCtx(context.userId, true);
    const { app, manage } = await loadApp(c, data.id);
    if (!manage) throw new Error("Only the hiring team for this job can upload resumes.");
    const bytes = Buffer.from(data.base64, "base64");
    const ok = validateResume(data.filename, bytes.length, bytes.subarray(0, 8));
    if ("error" in ok) throw new Error(ok.error);
    await requireCleanUpload(bytes);
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(bytes).digest("hex");
    const sealed = await seal(bytes);
    const put = await putModuleFile(c.sql, { moduleId: "recruit", shopId: c.shopId, bytes: Buffer.from(sealed, "utf8"), scan: false });
    const r = await c.sql.query<{ id: number }>(
      `insert into recruit_file (shop_id, application_id, filename, mime, size, sha256, scan_status, storage, data_enc, volume_key, uploaded_by)
       values ($1,$2,$3,$4,$5,$6,'clean','volume',null,$7,$8) returning id`,
      [c.shopId, app.id, safeFilename(data.filename), RESUME_TYPES[ok.kind], bytes.length, sha, put.id, context.userId],
    );
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "uploaded_resume", detail: safeFilename(data.filename) });
    return { id: r[0]!.id };
  });

export const openResume = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ fileId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<{ filename: string; mime: string; base64: string; scanStatus: ScanStatus }> => {
    const c = await atsCtx(context.userId);
    const r = await c.sql.query<{ application_id: number; filename: string; mime: string; scan_status: ScanStatus; data_enc: string | null; volume_key: string | null }>(
      `select application_id, filename, mime, scan_status, data_enc, volume_key from recruit_file where id = $1 and shop_id = $2`,
      [data.fileId, c.shopId],
    );
    const f = r[0];
    if (!f) throw new Error("File not found.");
    const { app } = await loadApp(c, f.application_id); // same visibility as the candidate
    const blocked = fileOpenBlock(f.scan_status);
    if (blocked) throw new Error(blocked);
    let cipher = f.data_enc;
    if (!cipher && f.volume_key) {
      const store = await requireSealedStore(c.sql, "recruit", c.shopId);
      cipher = await store.get(f.volume_key);
    }
    if (!cipher) throw new Error(volumeRequiredMessage("recruit"));
    const bytes = await unseal(cipher);
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "opened_resume", detail: f.filename });
    return { filename: f.filename, mime: f.mime, base64: bytes.toString("base64"), scanStatus: f.scan_status };
  });
