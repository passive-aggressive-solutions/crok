/**
 * Outbound mail for talent contact requests and relay messages.
 * Uses the careers channel (CAREERS_* / Brevo). When SMTP is off, messages are logged
 * (same rule as seeker verify/reset) so local demos still work.
 */
import { resolveMail } from "@/lib/system-mail-core";
import { sendSystemMail } from "@/lib/system-mail.server";
import { careersBase } from "@/lib/recruit-mail.server";
import { companyLabel, payLabel, relayAddress, type PayPeriod } from "@/lib/talent-contact-core";

async function send(to: string, subject: string, text: string, replyTo?: string): Promise<"sent" | "logged"> {
  if (resolveMail("careers", process.env).mode !== "smtp") {
    console.log(`[crok-careers] talent mail to ${to}: ${subject}\n${text}`);
    return "logged";
  }
  await sendSystemMail("careers", {
    to,
    subject,
    text,
    ...(replyTo ? { replyTo } : {}),
  });
  return "sent";
}

export async function notifySeekerContactRequest(p: {
  seekerEmail: string;
  seekerName: string;
  companyName: string | null;
  roleTitle: string;
  location: string;
  payMin: number;
  payMax: number;
  payPeriod: PayPeriod;
  message: string;
  requestId: number;
}): Promise<void> {
  const company = companyLabel(p.companyName);
  const first = p.seekerName.trim().split(/\s+/)[0] || "there";
  const pay = payLabel(p.payMin, p.payMax, p.payPeriod);
  const link = `${careersBase()}/account/inbox/${p.requestId}`;
  await send(
    p.seekerEmail,
    `${company} wants to talk about ${p.roleTitle}`,
    `Hi ${first},\n\n${company} sent you a contact request on CROK Careers.\n\nRole: ${p.roleTitle}${p.location ? `\nWhere: ${p.location}` : ""}\nPay: ${pay}\n\nTheir message:\n${p.message}\n\nAccept, decline, or ask a question (your email stays private until you share it):\n${link}\n\nThis request expires in 14 days.`,
  );
}

export async function notifyEmployerDecision(p: {
  employerEmail: string;
  employerName: string;
  companyName: string | null;
  roleTitle: string;
  accepted: boolean;
  requestId: number;
}): Promise<void> {
  if (!p.employerEmail) return;
  const first = p.employerName.trim().split(/\s+/)[0] || "there";
  const what = p.accepted ? "accepted" : "declined";
  await send(
    p.employerEmail,
    `Candidate ${what} your contact request (${p.roleTitle})`,
    `Hi ${first},\n\nA candidate ${what} your contact request for ${p.roleTitle}.\n\nOpen Recruit → Talent in CROK to continue.\n\nRequest #${p.requestId}`,
  );
}

export async function notifyRelayMessage(p: {
  toEmail: string;
  toName: string;
  companyName: string | null;
  roleTitle: string;
  preview: string;
  inboxUrl: string;
  relayToken: string;
}): Promise<void> {
  if (!p.toEmail) return;
  const first = p.toName.trim().split(/\s+/)[0] || "there";
  const company = companyLabel(p.companyName);
  const replyTo = relayAddress(p.relayToken);
  await send(
    p.toEmail,
    `New message about ${p.roleTitle} (${company})`,
    `Hi ${first},\n\nYou have a new message about ${p.roleTitle} with ${company}:\n\n${p.preview.slice(0, 400)}${p.preview.length > 400 ? "…" : ""}\n\nRead and reply here (your real email stays private):\n${p.inboxUrl}\n\nOr reply to this email — it goes through the careers relay.`,
    replyTo,
  );
}
