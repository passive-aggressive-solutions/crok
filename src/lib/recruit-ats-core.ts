/**
 * Recruit core (phase 2): applicant tracking rules. Pure module (no database, no aliases)
 * so `node --test` can import it directly. Builds on recruit-core.ts roles.
 */
import type { RecruitRole, StageKind } from "./recruit-core.ts";
import { uploadMaxBytes, uploadMaxLabel } from "./upload-limit.ts";

/** Add candidates, move them between stages, write notes, upload resumes. */
export function canManageCandidates(role: RecruitRole | null, jobEditable: boolean): boolean {
  return (role === "admin" || role === "manager") && jobEditable;
}

/** Notes are for the hiring team. Interviewers only get the resume and their own scorecard. */
export function canSeeNotes(role: RecruitRole | null): boolean {
  return role === "admin" || role === "manager";
}

export type Scorecard = {
  id: number;
  employeeId: number;
  authorName: string;
  rating: number | null;
  recommendation: Recommendation;
  notes: string;
  submittedAt: string | null;
};

export const RECOMMENDATIONS = ["", "strong_no", "no", "yes", "strong_yes"] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];
export const RECOMMENDATION_LABEL: Record<Recommendation, string> = {
  "": "No call yet",
  strong_no: "Strong no",
  no: "No",
  yes: "Yes",
  strong_yes: "Strong yes",
};
export const RATING_LABEL: Record<number, string> = { 1: "Poor", 2: "Fair", 3: "Good", 4: "Excellent" };

/**
 * Which scorecards may this person read? Their own always (draft or not). Other people's
 * drafts never. Other people's submitted cards: admins and hiring managers always; anyone
 * else (interviewers, or a manager scoring) only once their own card is submitted, so
 * nobody's feedback is shaped by what others wrote.
 */
export function visibleScorecards(role: RecruitRole | null, employeeId: number, cards: Scorecard[]): Scorecard[] {
  if (!role) return [];
  const mine = cards.find((c) => c.employeeId === employeeId && employeeId > 0);
  const lead = role === "admin" || role === "manager";
  const unlocked = lead ? !mine || Boolean(mine.submittedAt) : Boolean(mine?.submittedAt);
  return cards.filter((c) => (mine && c.id === mine.id) || (unlocked && c.submittedAt != null));
}

/** How many other cards are hidden, so the screen can say "2 more after you submit". */
export function hiddenScorecardCount(role: RecruitRole | null, employeeId: number, cards: Scorecard[]): number {
  const shown = new Set(visibleScorecards(role, employeeId, cards).map((c) => c.id));
  return cards.filter((c) => c.submittedAt != null && !shown.has(c.id)).length;
}

/** Interviewers on the job and the hiring team can score; a submitted card is final. */
export function canScore(role: RecruitRole | null, employeeId: number, existing: Scorecard | undefined): string | null {
  if (!role) return "You don't have access to Recruit.";
  if (employeeId <= 0) return "Only people on the staff list can fill in a scorecard.";
  if (existing?.submittedAt) return "You already submitted this scorecard.";
  return null;
}

export type ScorecardInput = { rating: number | null; recommendation: string; notes: string; submit: boolean };
export function validateScorecard(s: ScorecardInput): string | null {
  if (s.rating != null && (!Number.isInteger(s.rating) || s.rating < 1 || s.rating > 4)) return "Rating is 1 to 4.";
  if (!RECOMMENDATIONS.includes(s.recommendation as Recommendation)) return "Pick a recommendation from the list.";
  if (s.notes.length > 10000) return "Keep scorecard notes under 10,000 characters.";
  if (s.submit && (s.rating == null || s.recommendation === "")) return "Give a rating and a recommendation before you submit.";
  return null;
}

export type CandidateInput = { name: string; email?: string; phone?: string; source?: string };
export const CANDIDATE_SOURCES = ["manual", "referral", "linkedin", "indeed", "careers", "walk_in", "other"] as const;
export const SOURCE_LABEL: Record<(typeof CANDIDATE_SOURCES)[number], string> = {
  manual: "Added by hand",
  referral: "Referral",
  linkedin: "LinkedIn",
  indeed: "Indeed",
  careers: "Careers page",
  walk_in: "Walk-in",
  other: "Other",
};

export function validateCandidate(c: CandidateInput): string | null {
  const name = (c.name ?? "").trim();
  if (!name) return "A candidate needs a name.";
  if (name.length > 160) return "Keep the name under 160 characters.";
  const email = (c.email ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "That email doesn't look right.";
  if ((c.phone ?? "").length > 40) return "Phone number is too long.";
  if (c.source && !CANDIDATE_SOURCES.includes(c.source as (typeof CANDIDATE_SOURCES)[number])) return "Pick a source from the list.";
  return null;
}

/** Moving to a Rejected stage needs a short reason (kept for the 2-year record). */
export function validateMove(toKind: StageKind | undefined, reason: string): string | null {
  if (!toKind) return "That stage no longer exists.";
  if (toKind === "rejected" && !reason.trim()) return "Add a short reason when rejecting.";
  if (reason.length > 500) return "Keep the reason under 500 characters.";
  return null;
}

/** Rejected candidates are kept 2 years (the owner, Oct 2026), then purged. */
export const REJECTED_RETENTION_DAYS = 730;
export function purgeAfter(rejectedOn: Date): string {
  const d = new Date(rejectedOn.getTime() + REJECTED_RETENTION_DAYS * 86400000);
  return d.toISOString().slice(0, 10);
}

/* ---------- Resumes: type and size limits, magic bytes ---------- */

/** 8 MB on the CROK server. */
export const RESUME_MAX_BYTES = uploadMaxBytes();
export const RESUME_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;
export type ResumeKind = keyof typeof RESUME_TYPES;

/** Decide what a file really is from its first bytes and name. Returns null when not allowed. */
export function sniffResume(filename: string, head: Uint8Array): ResumeKind | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const isPdf = head.length >= 5 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2d;
  const isZip = head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  if (ext === "pdf" && isPdf) return "pdf";
  if (ext === "docx" && isZip) return "docx";
  return null;
}

export function validateResume(filename: string, size: number, head: Uint8Array): { kind: ResumeKind } | { error: string } {
  if (!filename.trim() || filename.length > 200) return { error: "Give the file a normal name." };
  if (size <= 0) return { error: "That file is empty." };
  if (size > RESUME_MAX_BYTES) return { error: `Resumes can be ${uploadMaxLabel()} at most.` };
  const kind = sniffResume(filename, head);
  if (!kind) return { error: "Only PDF or Word (.docx) resumes are allowed." };
  return { kind };
}

export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "resume";
  return base.replace(/[^\w.\- ()]/g, "_").slice(0, 120) || "resume";
}

export type ScanStatus = "pending" | "clean" | "infected" | "error";
/** Why a resume stays closed. Null only when the scan is clean. Shown to the hiring team. */
export function fileOpenBlock(status: ScanStatus): string | null {
  if (status === "clean") return null;
  if (status === "infected") return "This file failed the virus scan and can't be opened.";
  if (status === "pending") return "This resume is not scanned yet. It stays closed until the scan is clean.";
  return "The virus scan did not finish cleanly. This resume stays closed until a scan comes back clean.";
}
/** Only a clean scan may be opened or downloaded. */
export function canOpenFile(status: ScanStatus): boolean {
  return fileOpenBlock(status) === null;
}
