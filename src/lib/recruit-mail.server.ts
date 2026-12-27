/**
 * Outbound mail for Recruit (candidate emails, interview invites, interviewer notices).
 * Sent through core system mail, channel "careers" (CAREERS_* env vars, unchanged), so it shares
 * the careers sender and never sends unless CAREERS_MAIL_TRANSPORT=smtp is set. Company mailboxes are not this sender; replies go to the staff member via Reply-To.
 */
import { resolveMail } from "@/lib/system-mail-core";
import { sendSystemMail } from "@/lib/system-mail.server";
import { getSql } from "@/lib/db";
import { buildIcs, pickTokenOk, slotLabel, type IcsEvent } from "@/lib/recruit-mail-core";
import { createHash } from "node:crypto";

const env = (k: string) => process.env[k]?.trim() || undefined;

export type RecruitMail = {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  ics?: string;
  icsCancel?: boolean;
};

/** "smtp" = really sent, "logged" = written to the server log (dev/demo only). */
export function recruitMailMode(): "smtp" | "logged" | "off" {
  const m = resolveMail("careers", process.env).mode;
  return m === "smtp" ? "smtp" : m === "console" ? "logged" : "off";
}

export function recruitFromAddress(): string {
  return env("RECRUIT_MAIL_FROM") ?? env("CAREERS_MAIL_FROM") ?? "CROK Careers <careers@crok.us.com>";
}
export function recruitFromEmail(): string {
  const f = recruitFromAddress();
  return /<([^>]+)>/.exec(f)?.[1] ?? f;
}
export function recruitTimeZone(): string {
  return env("RECRUIT_TIME_ZONE") ?? "America/New_York";
}
export function careersBase(): string {
  return (env("CAREERS_PUBLIC_URL") ?? "https://careers.crok.us.com").replace(/\/+$/, "");
}

export async function sendRecruitMail(m: RecruitMail & { shopId?: string; messageId?: number }): Promise<"sent" | "logged" | "queued"> {
  const mode = recruitMailMode();
  if (mode === "off") throw new Error("Candidate email isn't set up yet (the CAREERS_SMTP mail settings are missing).");
  if (mode === "logged") {
    console.log(`[crok-recruit] mail to ${m.to}: ${m.subject}\n${m.text}`);
    return "logged";
  }
  const method = m.icsCancel ? "CANCEL" : "REQUEST";
  return sendSystemMail("careers", {
    from: recruitFromAddress(),
    to: m.to,
    replyTo: m.replyTo || undefined,
    subject: m.subject,
    text: m.text,
    ...(m.ics
      ? {
          icalEvent: { method, content: m.ics },
          attachments: [{ filename: "invite.ics", content: m.ics, contentType: `text/calendar; charset=utf-8; method=${method}` }],
        }
      : {}),
  }, { shopId: m.shopId, messageId: m.messageId });
}

export function tokenHash(t: string): string {
  return createHash("sha256").update(`crok-recruit-pick:${t}`).digest("hex");
}

type Sql = Awaited<ReturnType<typeof getSql>>;

/** Everything needed to send a confirmed interview to the candidate and interviewers. */
export async function sendInterviewConfirmed(sql: Sql, interviewId: number, opts: { actorUserId: string; actorName: string; cancelled?: boolean }): Promise<void> {
  const cancelled = Boolean(opts.cancelled);
  const r = await sql.query<{
    shop_id: string; application_id: number; starts_at: string; duration_min: number; location: string; interviewer_ids: number[];
    ics_uid: string; ics_sequence: number; cand_name: string; cand_email: string; job_title: string; company_name: string | null;
  }>(
    `select i.shop_id, i.application_id, i.starts_at::text, i.duration_min, i.location, i.interviewer_ids, i.ics_uid, i.ics_sequence,
            k.name as cand_name, k.email as cand_email, j.title as job_title, s.company_name
       from recruit_interview i
       join recruit_application a on a.id = i.application_id
       join recruit_candidate k on k.id = a.candidate_id
       join recruit_job j on j.id = a.job_id
       left join recruit_careers_site s on s.shop_id = i.shop_id
      where i.id = $1 and i.status = $2 and i.starts_at is not null`,
    [interviewId, cancelled ? "cancelled" : "scheduled"],
  );
  const i = r[0];
  if (!i) return;
  const company = i.company_name || "the hiring team";
  const people = i.interviewer_ids.length
    ? await sql.query<{ name: string; email: string }>(`select name, coalesce(email, '') as email from employees where shop_id = $1 and id = any($2::int[])`, [i.shop_id, i.interviewer_ids])
    : [];
  const when = slotLabel(new Date(i.starts_at).toISOString(), recruitTimeZone());
  const base: Omit<IcsEvent, "attendees"> = {
    uid: i.ics_uid, sequence: i.ics_sequence, startIso: new Date(i.starts_at).toISOString(), durationMin: i.duration_min,
    summary: `Interview: ${i.job_title} (${company})`, description: `Interview for ${i.job_title}.`, location: i.location,
    organizerEmail: recruitFromEmail(), organizerName: company, cancelled,
  };
  // The candidate's invite doesn't list staff addresses; the staff invite lists everyone.
  const candIcs = buildIcs({ ...base, attendees: [{ name: i.cand_name, email: i.cand_email }] });
  const staffIcs = buildIcs({ ...base, attendees: [{ name: i.cand_name, email: i.cand_email }, ...people] });
  const log = async (to: string, subject: string, body: string, status: string, error = "") => {
    const rows = await sql.query<{ id: number }>(
      `insert into recruit_message (shop_id, application_id, template, to_email, subject, body, status, error, sent_by_user_id, sent_by_name) values ($1,$2,'confirmed',$3,$4,$5,$6,$7,$8,$9) returning id`,
      [i.shop_id, i.application_id, to, subject, body, status, error, opts.actorUserId, opts.actorName],
    );
    return rows[0]!.id;
  };
  const subject = `${cancelled ? "Interview cancelled" : "Interview confirmed"}: ${i.job_title}, ${when}`;
  const candText = `Hi ${i.cand_name.split(/\s+/)[0] || "there"},\n\nYour interview for ${i.job_title} at ${company} ${cancelled ? `on ${when} has been cancelled. The hiring team will be in touch.` : `is set for ${when} (${i.duration_min} minutes).${i.location ? `\nWhere: ${i.location}` : ""}\n\nA calendar invite is attached.`}`;
  const sends = [
    { to: i.cand_email, text: candText, ics: candIcs },
    ...people.filter((p) => p.email).map((p) => ({
      to: p.email,
      ics: staffIcs,
      text: cancelled ? `Hi ${p.name.split(/\s+/)[0] || "there"},\n\nThe interview with ${i.cand_name} for ${i.job_title} on ${when} is cancelled.` : `Hi ${p.name.split(/\s+/)[0] || "there"},\n\nYou're interviewing ${i.cand_name} for ${i.job_title} on ${when} (${i.duration_min} minutes).${i.location ? `\nWhere: ${i.location}` : ""}\n\nOpen CROK > Recruit to see their resume and fill in your scorecard.`,
    })),
  ];
  for (const s of sends) {
    const messageId = await log(s.to, subject, s.text, "queued");
    try {
      const st = await sendRecruitMail({ to: s.to, subject, text: s.text, ics: s.ics, icsCancel: cancelled, shopId: i.shop_id, messageId });
      if (st !== "queued") {
        await sql.query(`update recruit_message set status = $2, error = '' where id = $1 and shop_id = $3`, [messageId, st, i.shop_id]);
      }
    } catch (err) {
      await sql.query(`update recruit_message set status = 'failed', error = $2 where id = $1 and shop_id = $3`, [messageId, (err as Error).message.slice(0, 300), i.shop_id]);
    }
  }
}

export { pickTokenOk };
