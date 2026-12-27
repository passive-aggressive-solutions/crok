/**
 * Recruit, phase 4 (pure, no I/O): candidate email templates, interview slot rules,
 * the public interview-pick token shape, and the calendar invite (.ics) builder.
 */
import type { RecruitRole } from "./recruit-core.ts";

export const MAIL_TEMPLATES = ["invite", "reject", "general"] as const;
export type MailTemplate = (typeof MAIL_TEMPLATES)[number];
export const MAIL_TEMPLATE_LABEL: Record<MailTemplate, string> = {
  invite: "Invite to interview",
  reject: "Not moving forward",
  general: "General message",
};

/** Only a Recruit Admin, or the Hiring Manager who owns the job, may email candidates or schedule. */
export function canMailCandidates(role: RecruitRole | null, ownsJob: boolean): boolean {
  return role === "admin" || (role === "manager" && ownsJob);
}

export type TemplateVars = { candidateName: string; jobTitle: string; companyName: string; senderName: string };

export function templateDefaults(t: MailTemplate, v: TemplateVars): { subject: string; body: string } {
  const first = v.candidateName.trim().split(/\s+/)[0] || "there";
  const sign = `\n\n${v.senderName}\n${v.companyName}`;
  if (t === "invite") {
    return {
      subject: `Interview: ${v.jobTitle} at ${v.companyName}`,
      body: `Hi ${first},\n\nThanks for applying for ${v.jobTitle}. We'd like to set up an interview with you. We'll send you a few times to choose from shortly.${sign}`,
    };
  }
  if (t === "reject") {
    return {
      subject: `Your application for ${v.jobTitle}`,
      body: `Hi ${first},\n\nThank you for your interest in ${v.jobTitle} at ${v.companyName} and for the time you put into applying. After careful review we've decided not to move forward with your application at this time.\n\nWe wish you the best in your search.${sign}`,
    };
  }
  return { subject: `${v.jobTitle} at ${v.companyName}`, body: `Hi ${first},\n\n${sign}` };
}

export const SUBJECT_MAX = 200;
export const BODY_MAX = 10_000;

/** Strip CR/LF from a subject so nothing can inject extra mail headers. */
export function cleanSubject(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim().slice(0, SUBJECT_MAX);
}

export function validateMail(m: { subject: string; body: string; to: string }): string | null {
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(m.to)) return "This candidate has no valid email address.";
  if (!cleanSubject(m.subject)) return "Add a subject.";
  if (!m.body.trim()) return "Add a message.";
  if (m.body.length > BODY_MAX) return "That message is too long.";
  return null;
}

/* ---------- Interview slots ---------- */

export const MAX_SLOTS = 5;
export const PICK_TTL_DAYS = 14;

export type SlotInput = { slots: string[]; durationMin: number; location: string };

/** Returns the normalized ISO slots, or an error message. `nowMs` is injectable for tests. */
export function validateSlots(i: SlotInput, nowMs = Date.now()): { slots: string[] } | { error: string } {
  if (!Number.isInteger(i.durationMin) || i.durationMin < 15 || i.durationMin > 480) return { error: "Interviews run 15 minutes to 8 hours." };
  if (i.location.length > 300) return { error: "Keep the location under 300 characters." };
  const ms = [...new Set(i.slots.map((s) => Date.parse(s)))];
  if (ms.length === 0) return { error: "Add at least one time." };
  if (ms.length > MAX_SLOTS) return { error: `Offer at most ${MAX_SLOTS} times.` };
  if (ms.some((m) => !Number.isFinite(m))) return { error: "One of the times isn't a valid date." };
  if (ms.some((m) => m < nowMs + 15 * 60_000)) return { error: "Every time must be in the future." };
  if (ms.some((m) => m > nowMs + 180 * 86_400_000)) return { error: "Times must be within the next 6 months." };
  return { slots: ms.sort((a, b) => a - b).map((m) => new Date(m).toISOString()) };
}

/** Public pick link token: 32 random bytes, base64url (43 chars). */
export function pickTokenOk(t: string | null | undefined): t is string {
  return typeof t === "string" && /^[A-Za-z0-9_-]{43}$/.test(t);
}

/** A slot the candidate submits must be exactly one of the offered ones. */
export function chosenSlot(offered: string[], picked: string): string | null {
  const m = Date.parse(picked);
  if (!Number.isFinite(m)) return null;
  return offered.find((s) => Date.parse(s) === m) ?? null;
}

/** Human time for emails and the pick page, in the company's time zone. */
export function slotLabel(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
  } catch {
    return new Date(iso).toUTCString();
  }
}

/* ---------- Calendar invite (RFC 5545) ---------- */

function icsText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
function icsDate(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
/** Fold long lines at 75 octets (approximated by chars; content is mostly ASCII). */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 75) {
    out.push(rest.slice(0, 75));
    rest = " " + rest.slice(75);
  }
  out.push(rest);
  return out.join("\r\n");
}

export type IcsEvent = {
  uid: string;
  sequence: number;
  startIso: string;
  durationMin: number;
  summary: string;
  description: string;
  location: string;
  organizerEmail: string;
  organizerName: string;
  attendees: { name: string; email: string }[];
  cancelled?: boolean;
  nowMs?: number;
};

export function buildIcs(e: IcsEvent): string {
  const start = Date.parse(e.startIso);
  const end = start + e.durationMin * 60_000;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CROK//Recruit//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${e.cancelled ? "CANCEL" : "REQUEST"}`,
    "BEGIN:VEVENT",
    `UID:${icsText(e.uid)}`,
    `SEQUENCE:${e.sequence}`,
    `DTSTAMP:${icsDate(e.nowMs ?? Date.now())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(e.summary)}`,
    `DESCRIPTION:${icsText(e.description)}`,
    ...(e.location ? [`LOCATION:${icsText(e.location)}`] : []),
    `ORGANIZER;CN=${icsText(e.organizerName).replace(/:/g, "")}:mailto:${e.organizerEmail}`,
    ...e.attendees.filter((a) => a.email).map((a) => `ATTENDEE;CN=${icsText(a.name).replace(/:/g, "")};ROLE=REQ-PARTICIPANT:mailto:${a.email}`),
    `STATUS:${e.cancelled ? "CANCELLED" : "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}
