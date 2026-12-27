import { createServerFn } from "@tanstack/react-start";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { actorName, atsCtx, loadApp, logEvent } from "@/lib/recruit-ats";
import { canEditJob } from "@/lib/recruit-core";
import {
  MAIL_TEMPLATES,
  PICK_TTL_DAYS,
  canMailCandidates,
  cleanSubject,
  slotLabel,
  templateDefaults,
  validateMail,
  validateSlots,
  type MailTemplate,
} from "@/lib/recruit-mail-core";
import {
  careersBase,
  recruitMailMode,
  recruitTimeZone,
  sendInterviewConfirmed,
  sendRecruitMail,
  tokenHash,
} from "@/lib/recruit-mail.server";
import type { Ctx } from "@/lib/recruit";

/**
 * Recruit, phase 4: email candidates and schedule interviews. Signed in only; only a Recruit
 * Admin or the job's Hiring Manager may send or schedule. Every send and schedule change is
 * written to recruit_message / recruit_event (the candidate's access log).
 */

async function mailReady(c: Ctx): Promise<boolean> {
  const r = await c.sql.query<{ a: string | null; b: string | null }>(
    `select to_regclass('recruit_message')::text as a, to_regclass('recruit_interview')::text as b`,
  );
  return Boolean(r[0]?.a && r[0]?.b);
}

async function mailCtx(userId: string, applicationId: number, write: boolean) {
  const c = await atsCtx(userId, write);
  if (!(await mailReady(c))) throw new Error("Candidate email isn't installed yet (migration 0053).");
  const loaded = await loadApp(c, applicationId);
  const may = canMailCandidates(c.role, canEditJob(c.role, c.employeeId, loaded.job));
  if (write && !may) throw new Error("Only a Recruit Admin or this job's Hiring Manager can email or schedule candidates.");
  return { c, ...loaded, may };
}

async function companyName(c: Ctx): Promise<string> {
  const r = await c.sql.query<{ company_name: string }>(`select company_name from recruit_careers_site where shop_id = $1`, [c.shopId]);
  return r[0]?.company_name || "Our team";
}

async function myEmail(c: Ctx, userId: string): Promise<string> {
  const r = c.employeeId > 0
    ? await c.sql.query<{ email: string }>(`select email from employees where id = $1 and shop_id = $2`, [c.employeeId, c.shopId])
    : await c.sql.query<{ email: string }>(`select email from "user" where id = $1`, [userId]);
  return r[0]?.email ?? "";
}

/* ---------------- Read ---------------- */

export type CandidateMessage = { id: number; template: string; toEmail: string; subject: string; body: string; status: string; error: string; sentBy: string; createdAt: string };
export type CandidateInterview = {
  id: number; status: "proposed" | "scheduled" | "cancelled"; slots: { iso: string; label: string }[]; startsAt: string | null; startsLabel: string;
  durationMin: number; location: string; interviewerIds: number[]; pickOpen: boolean;
};
export type CandidateMailView = {
  canSend: boolean;
  mailMode: "smtp" | "logged" | "off";
  templates: Record<MailTemplate, { subject: string; body: string }>;
  messages: CandidateMessage[];
  interviews: CandidateInterview[];
  interviewers: { id: number; name: string }[];
};

export const getCandidateMail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<CandidateMailView> => {
    const { c, app, job, may } = await mailCtx(context.userId, data.id, false);
    const tz = recruitTimeZone();
    const vars = { candidateName: app.name, jobTitle: job.title, companyName: await companyName(c), senderName: await actorName(c) };
    const templates = Object.fromEntries(MAIL_TEMPLATES.map((t) => [t, templateDefaults(t, vars)])) as CandidateMailView["templates"];
    const [msgs, ivs, people] = await Promise.all([
      may
        ? c.sql.query<{ id: number; template: string; to_email: string; subject: string; body: string; status: string; error: string; sent_by_name: string; created_at: string }>(
            `select id, template, to_email, subject, body, status, error, sent_by_name, created_at::text from recruit_message where application_id = $1 and shop_id = $2 order by created_at desc limit 100`,
            [app.id, c.shopId],
          )
        : Promise.resolve([]),
      c.sql.query<{ id: number; status: CandidateInterview["status"]; slots: string[]; starts_at: string | null; duration_min: number; location: string; interviewer_ids: number[]; token_hash: string | null; token_expires_at: string | null }>(
        `select id, status, slots, starts_at::text, duration_min, location, interviewer_ids, token_hash, token_expires_at::text from recruit_interview where application_id = $1 and shop_id = $2 order by created_at desc`,
        [app.id, c.shopId],
      ),
      c.sql.query<{ id: number; name: string }>(`select id, name from employees where shop_id = $1 and active = true order by name`, [c.shopId]),
    ]);
    // Interviewers only see interviews they're on, and never the email history.
    const visible = may ? ivs : ivs.filter((i) => i.interviewer_ids.includes(c.employeeId));
    return {
      canSend: may,
      mailMode: recruitMailMode(),
      templates,
      messages: msgs.map((m) => ({ id: m.id, template: m.template, toEmail: m.to_email, subject: m.subject, body: m.body, status: m.status, error: m.error, sentBy: m.sent_by_name, createdAt: m.created_at })),
      interviews: visible.map((i) => ({
        id: i.id, status: i.status, slots: i.slots.map((s) => ({ iso: s, label: slotLabel(s, tz) })),
        startsAt: i.starts_at ? new Date(i.starts_at).toISOString() : null,
        startsLabel: i.starts_at ? slotLabel(new Date(i.starts_at).toISOString(), tz) : "",
        durationMin: i.duration_min, location: i.location, interviewerIds: i.interviewer_ids,
        pickOpen: i.status === "proposed" && Boolean(i.token_hash) && (i.token_expires_at ? Date.parse(i.token_expires_at) > Date.now() : false),
      })),
      interviewers: may ? people : [],
    };
  });

/* ---------------- Email ---------------- */

export const sendCandidateEmail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), template: z.enum(MAIL_TEMPLATES), subject: z.string().max(400), body: z.string().max(12_000) }))
  .handler(async ({ context, data }) => {
    const { c, app } = await mailCtx(context.userId, data.id, true);
    if (app.is_demo) throw new Error("Sample candidates can't be emailed.");
    const subject = cleanSubject(data.subject);
    const err = validateMail({ subject, body: data.body, to: app.email });
    if (err) throw new Error(err);
    const who = await actorName(c);
    const replyTo = await myEmail(c, context.userId);
    let status: "sent" | "logged" | "queued" | "failed" = "failed";
    let error = "";
    const inserted = await c.sql.query<{ id: number }>(
      `insert into recruit_message (shop_id, application_id, template, to_email, subject, body, status, error, sent_by_user_id, sent_by_name) values ($1,$2,$3,$4,$5,$6,'queued','',$7,$8) returning id`,
      [c.shopId, app.id, data.template, app.email, subject, data.body, context.userId, who],
    );
    const messageId = inserted[0]!.id;
    try {
      status = await sendRecruitMail({ to: app.email, subject, text: data.body, replyTo, shopId: c.shopId, messageId });
    } catch (e) {
      error = (e as Error).message.slice(0, 300);
      status = "failed";
    }
    if (status !== "queued") {
      await c.sql.query(`update recruit_message set status = $2, error = $3 where id = $1 and shop_id = $4`, [messageId, status, error, c.shopId]);
    }
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: status === "failed" ? "email_failed" : "emailed", detail: data.template });
    if (status === "failed") throw new Error(error || "The email couldn't be sent.");
    return { status };
  });

/* ---------------- Interviews ---------------- */

const slotsInput = z.object({
  id: z.number().int().positive(),
  slots: z.array(z.string().max(40)).max(5),
  durationMin: z.number().int(),
  location: z.string().max(300),
  interviewerIds: z.array(z.number().int().positive()).max(10),
});

async function checkInterviewers(c: Ctx, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const r = await c.sql.query<{ id: number }>(`select id from employees where shop_id = $1 and id = any($2::int[])`, [c.shopId, ids]);
  if (r.length !== new Set(ids).size) throw new Error("One of those interviewers isn't in this company.");
  return r.map((x) => x.id);
}

/** Offer times; the candidate picks one through a single-use link on the careers site. */
export const proposeInterview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(slotsInput)
  .handler(async ({ context, data }) => {
    const { c, app, job } = await mailCtx(context.userId, data.id, true);
    if (app.is_demo) throw new Error("Sample candidates can't be emailed.");
    const v = validateSlots({ slots: data.slots, durationMin: data.durationMin, location: data.location });
    if ("error" in v) throw new Error(v.error);
    const interviewers = await checkInterviewers(c, data.interviewerIds);
    const token = randomBytes(32).toString("base64url");
    const who = await actorName(c);
    const r = await c.sql.query<{ id: number }>(
      `insert into recruit_interview (shop_id, application_id, status, slots, duration_min, location, interviewer_ids, token_hash, token_expires_at, ics_uid, created_by)
       values ($1,$2,'proposed',$3::jsonb,$4,$5,$6,$7, now() + ($8 || ' days')::interval, $9, $10) returning id`,
      [c.shopId, app.id, JSON.stringify(v.slots), data.durationMin, data.location.trim(), interviewers, tokenHash(token), String(PICK_TTL_DAYS), `${randomUUID()}@crok.us.com`, context.userId],
    );
    const tz = recruitTimeZone();
    const link = `${careersBase()}/interview?t=${token}`;
    const company = await companyName(c);
    const subject = `Pick an interview time: ${job.title}`;
    const body =
      `Hi ${app.name.split(/\s+/)[0] || "there"},\n\nWe'd like to interview you for ${job.title} at ${company}. These times work for us:\n\n` +
      v.slots.map((s) => `  - ${slotLabel(s, tz)}`).join("\n") +
      `\n\nPlease choose one here:\n${link}\n\nThe link works once and expires in ${PICK_TTL_DAYS} days. If none of these work, just reply to this email.\n\n${who}\n${company}`;
    let status: "sent" | "logged" | "queued" | "failed" = "failed";
    let error = "";
    // The stored copy never contains the live link.
    const storedBody = body.replace(link, `${careersBase()}/interview?t=[private link]`);
    const inserted = await c.sql.query<{ id: number }>(
      `insert into recruit_message (shop_id, application_id, template, to_email, subject, body, status, error, sent_by_user_id, sent_by_name) values ($1,$2,'invite',$3,$4,$5,'queued','',$6,$7) returning id`,
      [c.shopId, app.id, app.email, subject, storedBody, context.userId, who],
    );
    const messageId = inserted[0]!.id;
    try {
      status = await sendRecruitMail({ to: app.email, subject, text: body, replyTo: await myEmail(c, context.userId), shopId: c.shopId, messageId });
    } catch (e) {
      error = (e as Error).message.slice(0, 300);
      status = "failed";
    }
    if (status !== "queued") {
      await c.sql.query(`update recruit_message set status = $2, error = $3 where id = $1 and shop_id = $4`, [messageId, status, error, c.shopId]);
    }
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "interview_proposed", detail: `${v.slots.length} times` });
    if (status === "failed") {
      await c.sql.query(`update recruit_interview set status = 'cancelled', token_hash = null where id = $1`, [r[0]!.id]);
      throw new Error(error || "The email couldn't be sent.");
    }
    return { id: r[0]!.id, status };
  });

/** Staff record an agreed time directly (e.g. set by phone). Sends the invite right away. */
export const recordInterview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(slotsInput.extend({ interviewId: z.number().int().positive().optional() }))
  .handler(async ({ context, data }) => {
    const { c, app } = await mailCtx(context.userId, data.id, true);
    const v = validateSlots({ slots: data.slots.slice(0, 1), durationMin: data.durationMin, location: data.location });
    if ("error" in v) throw new Error(v.error);
    if (data.slots.length !== 1) throw new Error("Pick exactly one time.");
    const interviewers = await checkInterviewers(c, data.interviewerIds);
    let id = data.interviewId;
    if (id) {
      const u = await c.sql.query<{ id: number }>(
        `update recruit_interview set status = 'scheduled', starts_at = $3, duration_min = $4, location = $5, interviewer_ids = $6,
                token_hash = null, ics_sequence = ics_sequence + 1, updated_at = now()
          where id = $1 and application_id = $2 and status <> 'cancelled' returning id`,
        [id, app.id, v.slots[0], data.durationMin, data.location.trim(), interviewers],
      );
      if (!u[0]) throw new Error("That interview can't be changed any more.");
    } else {
      const r = await c.sql.query<{ id: number }>(
        `insert into recruit_interview (shop_id, application_id, status, slots, starts_at, duration_min, location, interviewer_ids, ics_uid, created_by)
         values ($1,$2,'scheduled',$3::jsonb,$4,$5,$6,$7,$8,$9) returning id`,
        [c.shopId, app.id, JSON.stringify(v.slots), v.slots[0], data.durationMin, data.location.trim(), interviewers, `${randomUUID()}@crok.us.com`, context.userId],
      );
      id = r[0]!.id;
    }
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "interview_scheduled", detail: v.slots[0] });
    if (!app.is_demo) await sendInterviewConfirmed(c.sql, id, { actorUserId: context.userId, actorName: await actorName(c) });
    return { id };
  });

export const cancelInterview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), interviewId: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const { c, app } = await mailCtx(context.userId, data.id, true);
    const r = await c.sql.query<{ id: number; was: string }>(
      `update recruit_interview i set status = 'cancelled', token_hash = null, ics_sequence = i.ics_sequence + 1, updated_at = now()
         from recruit_interview old
        where i.id = $1 and i.application_id = $2 and i.status <> 'cancelled' and old.id = i.id
        returning i.id, old.status as was`,
      [data.interviewId, app.id],
    );
    if (!r[0]) throw new Error("That interview is already cancelled.");
    await logEvent(c, context.userId, { applicationId: app.id, candidateId: app.candidate_id, action: "interview_cancelled" });
    if (r[0].was === "scheduled" && !app.is_demo) await sendInterviewConfirmed(c.sql, r[0].id, { actorUserId: context.userId, actorName: await actorName(c), cancelled: true });
    return { ok: true };
  });
