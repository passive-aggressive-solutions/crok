import { createHash } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { ctx, type Ctx } from "@/lib/recruit";
import { canTalentSearch } from "@/lib/talent-core";
import {
  canDecide,
  checkContactDraft,
  checkMessage,
  companyLabel,
  contactLimitReason,
  expiresAt,
  newRelayToken,
  payLabel,
  type ContactCounts,
  type PayPeriod,
} from "@/lib/talent-contact-core";

/**
 * Careers resume bank, step 4: contact request + relay from /recruit Talent.
 * Until migration 0075 (and talent search) exist this answers "not ready".
 */

const NOT_READY = "Contact requests turn on when this change reaches production.";
const FINDABLE = `p.visibility <> 'hidden' and coalesce(u."twoFactorEnabled", false) and u."emailVerified" and p.expires_at > now()`;

function shopRef(shopId: string, seekerId: string): string {
  return createHash("md5").update(`${shopId}:${seekerId}`).digest("hex").slice(0, 8).toUpperCase();
}

async function ready(c: Ctx): Promise<boolean> {
  const r = await c.sql.query<{ a: string | null; b: string | null }>(
    `select to_regclass('talent_contact_request')::text as a, to_regclass('talent_audit')::text as b`,
  );
  return Boolean(r[0]?.a && r[0]?.b);
}

async function granted(c: Ctx): Promise<boolean> {
  const r = await c.sql.query<{ n: number }>(
    `select count(*)::int as n from talent_search_grant where shop_id = $1 and employee_id = $2`,
    [c.shopId, c.employeeId],
  );
  return (r[0]?.n ?? 0) > 0;
}

async function mustContact(userId: string): Promise<Ctx> {
  const c = await ctx(userId);
  if (!(await ready(c))) throw new Error(NOT_READY);
  if (!canTalentSearch(c.role, await granted(c))) {
    throw new Error("You don't have talent search. A Recruit Admin can turn it on for you.");
  }
  return c;
}

async function audit(c: Ctx, action: string, seekerId: string | null, query: unknown): Promise<number> {
  const r = await c.sql.query<{ id: number }>(
    `insert into talent_audit (shop_id, employee_id, action, seeker_id, query) values ($1, $2, $3, $4, $5::jsonb) returning id`,
    [c.shopId, c.employeeId, action, seekerId, JSON.stringify(query ?? {})],
  );
  return Number(r[0]?.id ?? 0);
}

async function counts(c: Ctx): Promise<ContactCounts> {
  const r = await c.sql.query<{ rd: number; sd: number; mh: number }>(
    `select
       (select count(*)::int from talent_contact_request where shop_id = $1 and employee_id = $2 and created_at > now() - interval '1 day') as rd,
       (select count(*)::int from talent_contact_request where shop_id = $1 and created_at > now() - interval '1 day') as sd,
       (select count(*)::int from talent_message m join talent_thread t on t.id = m.thread_id
         where t.shop_id = $1 and m.from_side = 'employer' and m.author_employee_id = $2 and m.created_at > now() - interval '1 hour') as mh`,
    [c.shopId, c.employeeId],
  );
  return { requestsDay: r[0]?.rd ?? 0, shopRequestsDay: r[0]?.sd ?? 0, messagesHour: r[0]?.mh ?? 0 };
}

async function companyName(c: Ctx): Promise<string | null> {
  const r = await c.sql
    .query<{ company_name: string }>(`select company_name from recruit_careers_site where shop_id = $1`, [c.shopId])
    .catch(() => []);
  return r[0]?.company_name ?? null;
}

async function resolveSeekerByRef(c: Ctx, ref: string): Promise<{ seeker_id: string; name: string; email: string } | null> {
  const rows = await c.sql.query<{ seeker_id: string; name: string; email: string }>(
    `select p.seeker_id, u.name, u.email
       from seeker_profile p join seeker_user u on u.id = p.seeker_id
      where ${FINDABLE}
        and upper(left(md5($1::text || ':' || p.seeker_id), 8)) = $2
        and not exists (select 1 from talent_block b where b.seeker_id = p.seeker_id and b.shop_id = $1)
      limit 1`,
    [c.shopId, ref],
  );
  return rows[0] ?? null;
}

/** Mark past-due pending requests expired. Safe to call often (idempotent). */
export async function expireContactRequests(sql?: Awaited<ReturnType<typeof getSql>>): Promise<number> {
  const db = sql ?? (await getSql());
  const r = await db.query<{ id: number }>(
    `update talent_contact_request set status = 'expired', decided_at = now()
      where status = 'pending' and expires_at <= now()
      returning id`,
  );
  return r.length;
}

export type OpenJobOpt = { id: number; title: string; location: string; payMin: number | null; payMax: number | null };

export const listOpenJobsForContact = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<OpenJobOpt[]> => {
    const c = await mustContact(context.userId);
    const rows = await c.sql.query<{ id: number; title: string; location: string; pay_min: string | null; pay_max: string | null }>(
      `select id, title, location, pay_min::text, pay_max::text from recruit_job
        where shop_id = $1 and status = 'open' order by title limit 100`,
      [c.shopId],
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      location: r.location,
      payMin: r.pay_min == null ? null : Number(r.pay_min),
      payMax: r.pay_max == null ? null : Number(r.pay_max),
    }));
  });

export const requestContact = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      ref: z.string().regex(/^[0-9A-F]{8}$/),
      roleTitle: z.string().max(120),
      location: z.string().max(160).default(""),
      payMin: z.number(),
      payMax: z.number(),
      payPeriod: z.enum(["year", "hour"]).default("year"),
      message: z.string().max(4000),
      jobId: z.number().int().positive().nullable().optional(),
    }),
  )
  .handler(async ({ context, data }): Promise<{ id: number }> => {
    const c = await mustContact(context.userId);
    const draft = checkContactDraft(data);
    if (!draft.ok) throw new Error(draft.error);
    const why = contactLimitReason("request", await counts(c));
    if (why) {
      await audit(c, "denied", null, { kind: "contact_request", ref: data.ref });
      throw new Error(why);
    }
    const seeker = await resolveSeekerByRef(c, data.ref);
    if (!seeker) throw new Error("That profile isn't available any more (or they blocked your company).");
    if (draft.value.jobId) {
      const job = await c.sql.query<{ id: number }>(
        `select id from recruit_job where shop_id = $1 and id = $2 and status = 'open'`,
        [c.shopId, draft.value.jobId],
      );
      if (!job[0]) throw new Error("That job isn't open any more.");
    }
    const pending = await c.sql.query<{ n: number }>(
      `select count(*)::int as n from talent_contact_request
        where shop_id = $1 and seeker_id = $2 and status = 'pending' and expires_at > now()`,
      [c.shopId, seeker.seeker_id],
    );
    if ((pending[0]?.n ?? 0) > 0) throw new Error("You already have an open request with this candidate.");
    const exp = expiresAt();
    const ins = await c.sql.query<{ id: number }>(
      `insert into talent_contact_request
         (shop_id, employee_id, seeker_id, job_id, role_title, location, pay_min, pay_max, pay_period, message, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [
        c.shopId,
        c.employeeId,
        seeker.seeker_id,
        draft.value.jobId,
        draft.value.roleTitle,
        draft.value.location,
        draft.value.payMin,
        draft.value.payMax,
        draft.value.payPeriod,
        draft.value.message,
        exp.toISOString(),
      ],
    );
    const id = Number(ins[0]!.id);
    await audit(c, "contact_request", seeker.seeker_id, { ref: data.ref, requestId: id, role: draft.value.roleTitle });
    const co = await companyName(c);
    const { notifySeekerContactRequest } = await import("@/lib/talent-contact-mail.server");
    await notifySeekerContactRequest({
      seekerEmail: seeker.email,
      seekerName: seeker.name,
      companyName: co,
      roleTitle: draft.value.roleTitle,
      location: draft.value.location,
      payMin: draft.value.payMin,
      payMax: draft.value.payMax,
      payPeriod: draft.value.payPeriod,
      message: draft.value.message,
      requestId: id,
    }).catch((e) => console.error("[crok-careers] contact request mail failed:", (e as Error).message));
    await noteChange(context.userId, "recruit", `{who} sent a talent contact request for ${draft.value.roleTitle}.`);
    return { id };
  });

export type EmployerRequest = {
  id: number;
  ref: string;
  status: string;
  roleTitle: string;
  location: string;
  payLabel: string;
  message: string;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  threadId: number | null;
  shareName: boolean;
  shareEmail: boolean;
  contactName: string | null;
  contactEmail: string | null;
  candidateId: number | null;
};

export const listMyContactRequests = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<EmployerRequest[]> => {
    const c = await mustContact(context.userId);
    await expireContactRequests(c.sql);
    const rows = await c.sql.query<{
      id: number;
      seeker_id: string;
      status: string;
      role_title: string;
      location: string;
      pay_min: string;
      pay_max: string;
      pay_period: string;
      message: string;
      created_at: string;
      expires_at: string;
      decided_at: string | null;
      thread_id: number | null;
      share_name: boolean;
      share_email: boolean;
      name: string;
      email: string;
      candidate_id: number | null;
    }>(
      `select r.id, r.seeker_id, r.status, r.role_title, r.location, r.pay_min::text, r.pay_max::text, r.pay_period,
              r.message, r.created_at::text, r.expires_at::text, r.decided_at::text, r.thread_id,
              r.share_name, r.share_email, u.name, u.email, t.candidate_id
         from talent_contact_request r
         join seeker_user u on u.id = r.seeker_id
         left join talent_thread t on t.id = r.thread_id
        where r.shop_id = $1
        order by r.created_at desc
        limit 100`,
      [c.shopId],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      ref: shopRef(c.shopId, r.seeker_id),
      status: r.status,
      roleTitle: r.role_title,
      location: r.location,
      payLabel: payLabel(Number(r.pay_min), Number(r.pay_max), r.pay_period as PayPeriod),
      message: r.message,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      decidedAt: r.decided_at,
      threadId: r.thread_id == null ? null : Number(r.thread_id),
      shareName: r.share_name,
      shareEmail: r.share_email,
      contactName: r.status === "accepted" && r.share_name ? r.name : null,
      contactEmail: r.status === "accepted" && r.share_email ? r.email : null,
      candidateId: r.candidate_id == null ? null : Number(r.candidate_id),
    }));
  });

export type ThreadMessage = { id: number; fromSide: "employer" | "seeker"; body: string; createdAt: string };
export type ThreadView = {
  threadId: number;
  requestId: number;
  status: string;
  roleTitle: string;
  contactName: string | null;
  contactEmail: string | null;
  candidateId: number | null;
  messages: ThreadMessage[];
};

export const getContactThread = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ threadId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<ThreadView> => {
    const c = await mustContact(context.userId);
    const rows = await c.sql.query<{
      id: number;
      request_id: number;
      status: string;
      role_title: string;
      share_name: boolean;
      share_email: boolean;
      name: string;
      email: string;
      candidate_id: number | null;
    }>(
      `select t.id, t.request_id, t.status, r.role_title, r.share_name, r.share_email, u.name, u.email, t.candidate_id
         from talent_thread t
         join talent_contact_request r on r.id = t.request_id
         join seeker_user u on u.id = t.seeker_id
        where t.id = $1 and t.shop_id = $2`,
      [data.threadId, c.shopId],
    );
    const t = rows[0];
    if (!t) throw new Error("That conversation isn't available.");
    const msgs = await c.sql.query<{ id: number; from_side: "employer" | "seeker"; body: string; created_at: string }>(
      `select id, from_side, body, created_at::text from talent_message where thread_id = $1 order by created_at, id`,
      [t.id],
    );
    return {
      threadId: Number(t.id),
      requestId: Number(t.request_id),
      status: t.status,
      roleTitle: t.role_title,
      contactName: t.share_name ? t.name : null,
      contactEmail: t.share_email ? t.email : null,
      candidateId: t.candidate_id == null ? null : Number(t.candidate_id),
      messages: msgs.map((m) => ({
        id: Number(m.id),
        fromSide: m.from_side,
        body: m.body,
        createdAt: m.created_at,
      })),
    };
  });

export const sendContactMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ threadId: z.number().int().positive(), body: z.string().max(4000) }))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const c = await mustContact(context.userId);
    const chk = checkMessage(data.body);
    if (!chk.ok) throw new Error(chk.error);
    const why = contactLimitReason("message", await counts(c));
    if (why) throw new Error(why);
    const rows = await c.sql.query<{
      id: number;
      seeker_id: string;
      relay_token: string;
      status: string;
      role_title: string;
      email: string;
      name: string;
      request_id: number;
    }>(
      `select t.id, t.seeker_id, t.relay_token, t.status, r.role_title, u.email, u.name, r.id as request_id
         from talent_thread t
         join talent_contact_request r on r.id = t.request_id
         join seeker_user u on u.id = t.seeker_id
        where t.id = $1 and t.shop_id = $2`,
      [data.threadId, c.shopId],
    );
    const t = rows[0];
    if (!t || t.status !== "open") throw new Error("That conversation is closed.");
    await c.sql.query(
      `insert into talent_message (thread_id, from_side, author_employee_id, body) values ($1,'employer',$2,$3)`,
      [t.id, c.employeeId, chk.body],
    );
    await c.sql.query(`update talent_thread set updated_at = now() where id = $1`, [t.id]);
    await audit(c, "contact_message", t.seeker_id, { threadId: t.id, requestId: t.request_id });
    const co = await companyName(c);
    const { notifyRelayMessage } = await import("@/lib/talent-contact-mail.server");
    const { careersBase } = await import("@/lib/recruit-mail.server");
    await notifyRelayMessage({
      toEmail: t.email,
      toName: t.name,
      companyName: co,
      roleTitle: t.role_title,
      preview: chk.body,
      inboxUrl: `${careersBase()}/account/inbox/${t.request_id}`,
      relayToken: t.relay_token,
    }).catch((e) => console.error("[crok-careers] relay mail failed:", (e as Error).message));
    return { ok: true };
  });

export const convertContactToCandidate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ threadId: z.number().int().positive(), jobId: z.number().int().positive().optional() }))
  .handler(async ({ context, data }): Promise<{ candidateId: number; applicationId: number }> => {
    const c = await mustContact(context.userId);
    const rows = await c.sql.query<{
      id: number;
      seeker_id: string;
      candidate_id: number | null;
      share_name: boolean;
      share_email: boolean;
      name: string;
      email: string;
      job_id: number | null;
      role_title: string;
    }>(
      `select t.id, t.seeker_id, t.candidate_id, r.share_name, r.share_email, u.name, u.email, r.job_id, r.role_title
         from talent_thread t
         join talent_contact_request r on r.id = t.request_id
         join seeker_user u on u.id = t.seeker_id
        where t.id = $1 and t.shop_id = $2 and r.status = 'accepted'`,
      [data.threadId, c.shopId],
    );
    const t = rows[0];
    if (!t) throw new Error("Only an accepted conversation can move into Recruit.");
    if (!t.share_name || !t.share_email) throw new Error("The candidate hasn't shared their name and email yet.");
    if (t.candidate_id) return { candidateId: Number(t.candidate_id), applicationId: 0 };
    const jobId = data.jobId ?? t.job_id;
    if (!jobId) throw new Error("Pick a job to put this candidate on.");
    const job = await c.sql.query<{ id: number; title: string }>(
      `select id, title from recruit_job where shop_id = $1 and id = $2`,
      [c.shopId, jobId],
    );
    if (!job[0]) throw new Error("That job isn't in your company.");
    const { ensureStages, readStages } = await import("@/lib/recruit");
    await ensureStages(c);
    const stages = await readStages(c);
    const first = stages.find((s) => s.kind === "active") ?? stages[0];
    const email = t.email.trim().toLowerCase();
    let candidateId: number | undefined;
    const ex = await c.sql.query<{ id: number }>(
      `select id from recruit_candidate where shop_id = $1 and lower(email) = $2 order by id limit 1`,
      [c.shopId, email],
    );
    candidateId = ex[0]?.id;
    if (!candidateId) {
      const ins = await c.sql.query<{ id: number }>(
        `insert into recruit_candidate (shop_id, name, email, phone, source, created_by) values ($1,$2,$3,'','careers',$4) returning id`,
        [c.shopId, t.name.trim(), email, context.userId],
      );
      candidateId = ins[0]!.id;
    }
    const app = await c.sql.query<{ id: number }>(
      `insert into recruit_application (shop_id, job_id, candidate_id, stage_id) values ($1,$2,$3,$4)
       on conflict (job_id, candidate_id) do nothing returning id`,
      [c.shopId, jobId, candidateId, first?.id ?? null],
    );
    await c.sql.query(`update talent_thread set candidate_id = $2, updated_at = now() where id = $1`, [t.id, candidateId]);
    await audit(c, "contact_convert", t.seeker_id, { threadId: t.id, candidateId, jobId });
    await noteChange(context.userId, "recruit", `{who} moved a talent contact into ${job[0].title}.`);
    return { candidateId: Number(candidateId), applicationId: Number(app[0]?.id ?? 0) };
  });

/** Used by the seeker careers host (no employee session). */
export type SeekerInboxItem = {
  id: number;
  status: string;
  company: string;
  roleTitle: string;
  location: string;
  payLabel: string;
  message: string;
  createdAt: string;
  expiresAt: string;
  threadId: number | null;
  canDecide: boolean;
};

export async function listSeekerInbox(sql: Awaited<ReturnType<typeof getSql>>, seekerId: string): Promise<SeekerInboxItem[]> {
  await expireContactRequests(sql);
  const rows = await sql.query<{
    id: number;
    shop_id: string;
    status: string;
    role_title: string;
    location: string;
    pay_min: string;
    pay_max: string;
    pay_period: string;
    message: string;
    created_at: string;
    expires_at: string;
    thread_id: number | null;
    company_name: string | null;
  }>(
    `select r.id, r.shop_id, r.status, r.role_title, r.location, r.pay_min::text, r.pay_max::text, r.pay_period,
            r.message, r.created_at::text, r.expires_at::text, r.thread_id, s.company_name
       from talent_contact_request r
       left join recruit_careers_site s on s.shop_id = r.shop_id
      where r.seeker_id = $1
      order by r.created_at desc
      limit 100`,
    [seekerId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    status: r.status,
    company: companyLabel(r.company_name),
    roleTitle: r.role_title,
    location: r.location,
    payLabel: payLabel(Number(r.pay_min), Number(r.pay_max), r.pay_period as PayPeriod),
    message: r.message,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    threadId: r.thread_id == null ? null : Number(r.thread_id),
    canDecide: canDecide(r.status, r.expires_at),
  }));
}

export type SeekerRequestDetail = SeekerInboxItem & {
  messages: ThreadMessage[];
  shareName: boolean;
  shareEmail: boolean;
};

export async function getSeekerRequest(
  sql: Awaited<ReturnType<typeof getSql>>,
  seekerId: string,
  requestId: number,
): Promise<SeekerRequestDetail | null> {
  await expireContactRequests(sql);
  const rows = await sql.query<{
    id: number;
    shop_id: string;
    status: string;
    role_title: string;
    location: string;
    pay_min: string;
    pay_max: string;
    pay_period: string;
    message: string;
    created_at: string;
    expires_at: string;
    thread_id: number | null;
    company_name: string | null;
    share_name: boolean;
    share_email: boolean;
  }>(
    `select r.id, r.shop_id, r.status, r.role_title, r.location, r.pay_min::text, r.pay_max::text, r.pay_period,
            r.message, r.created_at::text, r.expires_at::text, r.thread_id, s.company_name, r.share_name, r.share_email
       from talent_contact_request r
       left join recruit_careers_site s on s.shop_id = r.shop_id
      where r.id = $1 and r.seeker_id = $2`,
    [requestId, seekerId],
  );
  const r = rows[0];
  if (!r) return null;
  const msgs = r.thread_id
    ? await sql.query<{ id: number; from_side: "employer" | "seeker"; body: string; created_at: string }>(
        `select id, from_side, body, created_at::text from talent_message where thread_id = $1 order by created_at, id`,
        [r.thread_id],
      )
    : [];
  return {
    id: Number(r.id),
    status: r.status,
    company: companyLabel(r.company_name),
    roleTitle: r.role_title,
    location: r.location,
    payLabel: payLabel(Number(r.pay_min), Number(r.pay_max), r.pay_period as PayPeriod),
    message: r.message,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    threadId: r.thread_id == null ? null : Number(r.thread_id),
    canDecide: canDecide(r.status, r.expires_at),
    shareName: r.share_name,
    shareEmail: r.share_email,
    messages: msgs.map((m) => ({
      id: Number(m.id),
      fromSide: m.from_side,
      body: m.body,
      createdAt: m.created_at,
    })),
  };
}

export async function decideSeekerRequest(
  sql: Awaited<ReturnType<typeof getSql>>,
  seekerId: string,
  requestId: number,
  decision: "accept" | "decline",
  share: { name: boolean; email: boolean },
): Promise<{ ok: true } | { ok: false; error: string }> {
  await expireContactRequests(sql);
  const rows = await sql.query<{
    id: number;
    shop_id: string;
    employee_id: number;
    status: string;
    expires_at: string;
    role_title: string;
    thread_id: number | null;
  }>(
    `select id, shop_id, employee_id, status, expires_at::text, role_title, thread_id
       from talent_contact_request where id = $1 and seeker_id = $2`,
    [requestId, seekerId],
  );
  const r = rows[0];
  if (!r) return { ok: false, error: "That request isn't here." };
  if (!canDecide(r.status, r.expires_at)) return { ok: false, error: "That request is no longer open." };

  if (decision === "decline") {
    await sql.query(
      `update talent_contact_request set status = 'declined', decided_at = now() where id = $1 and status = 'pending'`,
      [r.id],
    );
    await sql.query(
      `insert into talent_audit (shop_id, employee_id, action, seeker_id, query)
       values ($1, $2, 'contact_decline', $3, $4::jsonb)`,
      [r.shop_id, r.employee_id, seekerId, JSON.stringify({ requestId: r.id, by: "seeker" })],
    );
    await notifyEmployer(sql, r.shop_id, r.employee_id, r.role_title, false, Number(r.id));
    return { ok: true };
  }

  if (!share.name || !share.email) {
    return { ok: false, error: "To accept, share your name and email with this company (they stay private from others)." };
  }
  const token = newRelayToken();
  const thr = await sql.query<{ id: number }>(
    `insert into talent_thread (shop_id, seeker_id, request_id, relay_token) values ($1,$2,$3,$4) returning id`,
    [r.shop_id, seekerId, r.id, token],
  );
  const threadId = thr[0]!.id;
  await sql.query(
    `update talent_contact_request
        set status = 'accepted', decided_at = now(), share_name = true, share_email = true, thread_id = $2
      where id = $1 and status = 'pending'`,
    [r.id, threadId],
  );
  // Seed the thread with the original outreach so the seeker sees it in-chat.
  const orig = await sql.query<{ message: string }>(`select message from talent_contact_request where id = $1`, [r.id]);
  if (orig[0]?.message) {
    await sql.query(
      `insert into talent_message (thread_id, from_side, author_employee_id, body) values ($1,'employer',$2,$3)`,
      [threadId, r.employee_id, orig[0].message],
    );
  }
  await sql.query(
    `insert into talent_audit (shop_id, employee_id, action, seeker_id, query)
     values ($1, $2, 'contact_accept', $3, $4::jsonb)`,
    [r.shop_id, r.employee_id, seekerId, JSON.stringify({ requestId: r.id, threadId, by: "seeker" })],
  );
  await notifyEmployer(sql, r.shop_id, r.employee_id, r.role_title, true, Number(r.id));
  return { ok: true };
}

async function notifyEmployer(
  sql: Awaited<ReturnType<typeof getSql>>,
  shopId: string,
  employeeId: number,
  roleTitle: string,
  accepted: boolean,
  requestId: number,
): Promise<void> {
  const who = await sql.query<{ name: string; email: string }>(
    `select name, coalesce(email, '') as email from employees where shop_id = $1 and id = $2`,
    [shopId, employeeId],
  );
  const co = await sql
    .query<{ company_name: string }>(`select company_name from recruit_careers_site where shop_id = $1`, [shopId])
    .catch(() => []);
  const { notifyEmployerDecision } = await import("@/lib/talent-contact-mail.server");
  await notifyEmployerDecision({
    employerEmail: who[0]?.email ?? "",
    employerName: who[0]?.name ?? "",
    companyName: co[0]?.company_name ?? null,
    roleTitle,
    accepted,
    requestId,
  }).catch((e) => console.error("[crok-careers] employer decision mail failed:", (e as Error).message));
}

export async function seekerReply(
  sql: Awaited<ReturnType<typeof getSql>>,
  seekerId: string,
  requestId: number,
  body: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const chk = checkMessage(body);
  if (!chk.ok) return { ok: false, error: chk.error };
  const rows = await sql.query<{
    thread_id: number;
    shop_id: string;
    employee_id: number;
    relay_token: string;
    status: string;
    role_title: string;
    tstatus: string;
  }>(
    `select r.thread_id, r.shop_id, r.employee_id, t.relay_token, r.status, r.role_title, t.status as tstatus
       from talent_contact_request r
       join talent_thread t on t.id = r.thread_id
      where r.id = $1 and r.seeker_id = $2`,
    [requestId, seekerId],
  );
  const r = rows[0];
  if (!r || r.status !== "accepted" || r.tstatus !== "open" || !r.thread_id) {
    return { ok: false, error: "You can only message after you accept." };
  }
  await sql.query(`insert into talent_message (thread_id, from_side, body) values ($1,'seeker',$2)`, [r.thread_id, chk.body]);
  await sql.query(`update talent_thread set updated_at = now() where id = $1`, [r.thread_id]);
  await sql.query(
    `insert into talent_audit (shop_id, employee_id, action, seeker_id, query)
     values ($1, $2, 'contact_message', $3, $4::jsonb)`,
    [r.shop_id, r.employee_id, seekerId, JSON.stringify({ requestId, threadId: r.thread_id, by: "seeker" })],
  );
  const who = await sql.query<{ name: string; email: string }>(
    `select name, coalesce(email, '') as email from employees where shop_id = $1 and id = $2`,
    [r.shop_id, r.employee_id],
  );
  const co = await sql
    .query<{ company_name: string }>(`select company_name from recruit_careers_site where shop_id = $1`, [r.shop_id])
    .catch(() => []);
  const { notifyRelayMessage } = await import("@/lib/talent-contact-mail.server");
  await notifyRelayMessage({
    toEmail: who[0]?.email ?? "",
    toName: who[0]?.name ?? "",
    companyName: co[0]?.company_name ?? null,
    roleTitle: r.role_title,
    preview: chk.body,
    inboxUrl: "Open Recruit → Talent in CROK to reply.",
    relayToken: r.relay_token,
  }).catch((e) => console.error("[crok-careers] seeker relay mail failed:", (e as Error).message));
  return { ok: true };
}

export async function blockCompany(
  sql: Awaited<ReturnType<typeof getSql>>,
  seekerId: string,
  requestId: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rows = await sql.query<{ shop_id: string; employee_id: number }>(
    `select shop_id, employee_id from talent_contact_request where id = $1 and seeker_id = $2`,
    [requestId, seekerId],
  );
  const r = rows[0];
  if (!r) return { ok: false, error: "That request isn't here." };
  await sql.query(
    `insert into talent_block (seeker_id, shop_id) values ($1, $2) on conflict do nothing`,
    [seekerId, r.shop_id],
  );
  await sql.query(
    `update talent_contact_request set status = 'declined', decided_at = coalesce(decided_at, now())
      where seeker_id = $1 and shop_id = $2 and status = 'pending'`,
    [seekerId, r.shop_id],
  );
  await sql.query(
    `insert into talent_audit (shop_id, employee_id, action, seeker_id, query)
     values ($1, $2, 'block', $3, $4::jsonb)`,
    [r.shop_id, r.employee_id, seekerId, JSON.stringify({ requestId, by: "seeker" })],
  );
  return { ok: true };
}

export async function contactTablesReady(sql: Awaited<ReturnType<typeof getSql>>): Promise<boolean> {
  const r = await sql.query<{ a: string | null }>(`select to_regclass('talent_contact_request')::text as a`);
  return Boolean(r[0]?.a);
}
