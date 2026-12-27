/**
 * Core system mail sender. The one place CROK sends SMTP mail. Used by demo sign-in links,
 * careers confirmations and Recruit, and next by password reset. Independent of the optional
 * Mail module (user mailboxes) and of Recruit.
 */
import nodemailer from "nodemailer";
import { getSql } from "@/lib/db";
import { enqueueMail } from "@/lib/job-queue";
import { resolveMail, transportOptions, type MailChannel, type ResolvedMail, type StoredSettings } from "@/lib/system-mail-core";
import { openSecret } from "@/lib/system-mail-secret";
import { demoRecipientAllowed } from "@/lib/industry-demo/core.ts";

export type SystemMail = {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  from?: string;
  icalEvent?: { method: string; content: string };
  attachments?: { filename: string; content: string; contentType: string }[];
};

type Row = { host: string; port: number; username: string; password_sealed: string; from_address: string; enabled: boolean };

export async function loadStoredSettings(shopId?: string): Promise<StoredSettings | null> {
  try {
    const sql = await getSql();
    const rows = shopId
      ? await sql.query<Row>(`select host, port, username, password_sealed, from_address, enabled from system_mail_settings where shop_id = $1`, [shopId])
      : await sql.query<Row>(`select host, port, username, password_sealed, from_address, enabled from system_mail_settings where enabled order by updated_at desc limit 1`);
    const r = rows[0];
    if (!r) return null;
    return { host: r.host, port: r.port, username: r.username, password: openSecret(r.password_sealed), fromAddress: r.from_address, enabled: r.enabled };
  } catch {
    return null; // table not migrated yet or secret unreadable: env fallback
  }
}

export async function resolveChannel(channel: MailChannel, shopId?: string): Promise<ResolvedMail> {
  const stored = channel === "system" ? await loadStoredSettings(shopId) : null;
  return resolveMail(channel, process.env, stored);
}

export type MailSendOpts = {
  shopId?: string;
  logTag?: string;
  /** Operator probes (mail test, setup interview) send now and report the SMTP error. */
  immediate?: boolean;
  /** recruit_message row the worker marks sent or failed. Same shop as shopId. */
  messageId?: number;
};

async function demoOwnerEmail(shopId?: string): Promise<string | null> {
  if (!shopId) return null;
  try {
    const sql = await getSql();
    const rows = await sql.query<{ owner_email: string }>(`select owner_email from demo_company where shop_id = $1`, [shopId]);
    return rows[0]?.owner_email ?? null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/demo_company|does not exist|42P01/i.test(message)) return null;
    throw err;
  }
}

async function assertDemoRecipient(shopId: string | undefined, to: string): Promise<void> {
  const gate = demoRecipientAllowed(await demoOwnerEmail(shopId), to);
  if (!gate.ok) throw new Error(gate.reason);
}

/** Actually hand the message to SMTP. The worker and immediate probes use this. */
export async function deliverSystemMail(channel: MailChannel, m: SystemMail, opts: { shopId?: string } = {}): Promise<void> {
  await assertDemoRecipient(opts.shopId, m.to);
  const r = await resolveChannel(channel, opts.shopId);
  if (r.mode === "off") throw new Error(r.reason);
  if (r.mode === "console") return;
  const transport = nodemailer.createTransport(transportOptions(r.smtp));
  await transport.sendMail({
    from: m.from ?? r.smtp.from,
    to: m.to,
    replyTo: m.replyTo || undefined,
    subject: m.subject,
    text: m.text,
    ...(m.icalEvent ? { icalEvent: m.icalEvent } : {}),
    ...(m.attachments ? { attachments: m.attachments } : {}),
  });
}

/**
 * Send on a channel. Console mode returns "logged" and does not queue.
 * SMTP is queued for crok-worker unless `immediate` is set or the job schema
 * is not installed yet (then it sends in this process).
 */
export async function sendSystemMail(channel: MailChannel, m: SystemMail, opts: MailSendOpts = {}): Promise<"sent" | "logged" | "queued"> {
  await assertDemoRecipient(opts.shopId, m.to);
  const r = await resolveChannel(channel, opts.shopId);
  if (r.mode === "off") throw new Error(r.reason);
  if (r.mode === "console") {
    console.log(`[${opts.logTag ?? `crok-${channel}`}] mail to ${m.to}: ${m.subject}\n${m.text}`);
    return "logged";
  }
  if (!opts.immediate) {
    const queued = await enqueueMail({
      shopId: opts.shopId ?? "",
      channel,
      to: m.to,
      subject: m.subject,
      text: m.text,
      replyTo: m.replyTo,
      from: m.from,
      icalEvent: m.icalEvent,
      attachments: m.attachments,
      messageId: opts.messageId,
    });
    if (queued) return "queued";
  }
  await deliverSystemMail(channel, m, { shopId: opts.shopId });
  return "sent";
}

export async function channelFrom(channel: MailChannel): Promise<string | null> {
  const r = await resolveChannel(channel);
  return r.mode === "smtp" ? r.smtp.from : null;
}
