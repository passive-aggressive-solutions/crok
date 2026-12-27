/**
 * Talent search (resume bank MVP, step 3). Pure helpers, no I/O, so `node --test` can import it.
 *
 * Rules:
 *   - permission recruit.talent_search: Recruit Admin always; Hiring Manager only when granted; Interviewer never
 *   - results are cards: anonymous profiles never carry a name, email, phone or file; named ones add the name only
 *   - every search and view is audited; views are rate limited per person and per company
 *   - every opened profile carries a watermark naming the viewer, company, time and audit id
 */
import { US_STATE_CODES, type RecruitRole } from "./recruit-core.ts";

export const TALENT_PERMISSION = "recruit.talent_search";

export function canTalentSearch(role: RecruitRole | null, granted: boolean): boolean {
  if (role === "admin") return true;
  if (role === "manager") return granted;
  return false;
}

export const TALENT_LIMITS = {
  viewsPerHour: 30,
  viewsPerDay: 150,
  shopViewsPerDay: 600,
  searchesPerHour: 120,
} as const;

export type LimitCounts = { viewsHour: number; viewsDay: number; shopViewsDay: number; searchesHour: number };

/** null when allowed, else a plain-English reason. A repeat view of the same profile today is free. */
export function limitReason(kind: "view" | "search", c: LimitCounts, repeatView = false): string | null {
  if (kind === "search") {
    return c.searchesHour >= TALENT_LIMITS.searchesPerHour ? "Too many searches this hour. Try again later." : null;
  }
  if (repeatView) return null;
  if (c.viewsHour >= TALENT_LIMITS.viewsPerHour) return `You can open ${TALENT_LIMITS.viewsPerHour} profiles an hour. Try again later.`;
  if (c.viewsDay >= TALENT_LIMITS.viewsPerDay) return `You can open ${TALENT_LIMITS.viewsPerDay} profiles a day. Try again tomorrow.`;
  if (c.shopViewsDay >= TALENT_LIMITS.shopViewsPerDay) return "Your company reached today's profile limit. Try again tomorrow.";
  return null;
}

export type TalentQuery = { q: string; state: string; remote: string; minYears: number; availability: string; page: number };

export function cleanQuery(raw: Partial<Record<keyof TalentQuery, unknown>>): TalentQuery {
  // eslint-disable-next-line no-control-regex
  const s = (v: unknown, max: number) => (typeof v === "string" ? v : "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
  const n = (v: unknown, lo: number, hi: number) => {
    const x = Math.floor(Number(v));
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : lo;
  };
  const state = s(raw.state, 2).toUpperCase();
  const remote = s(raw.remote, 10);
  const availability = s(raw.availability, 12);
  return {
    q: s(raw.q, 200),
    state: US_STATE_CODES.includes(state) ? state : "",
    remote: ["onsite", "hybrid", "remote"].includes(remote) ? remote : "",
    minYears: n(raw.minYears, 0, 60),
    availability: ["now", "open", "passive"].includes(availability) ? availability : "",
    page: n(raw.page, 0, 50),
  };
}

export type TalentCard = {
  ref: string;
  label: string;
  named: boolean;
  headline: string;
  city: string;
  state: string;
  remote: string;
  yearsExperience: number;
  availability: string;
  willingToRelocate: boolean;
  skills: string[];
  certs: string[];
  activeMonth: string;
};

export type CardRow = {
  ref: string; visibility: string; name: string; headline: string; city: string; state: string; remote: string;
  years_experience: number; availability: string; willing_to_relocate: boolean; skills: string[] | null; certs: string[] | null;
  last_active_at: string | Date;
};

/** Turn a database row into what an employer may see. Anonymous rows never carry the name. */
export function toCard(r: CardRow, redact: (t: string, name: string) => string): TalentCard {
  const named = r.visibility === "named";
  const d = new Date(r.last_active_at);
  return {
    ref: r.ref,
    label: named ? r.name.trim().slice(0, 80) || `Candidate ${r.ref}` : `Candidate ${r.ref}`,
    named,
    headline: redact(r.headline, r.name).slice(0, 160),
    city: r.city,
    state: r.state,
    remote: r.remote,
    yearsExperience: r.years_experience,
    availability: r.availability,
    willingToRelocate: r.willing_to_relocate,
    skills: (r.skills ?? []).slice(0, 12),
    certs: (r.certs ?? []).slice(0, 6),
    activeMonth: Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 7),
  };
}

/** The visible watermark on an opened profile. */
export function watermarkText(p: { viewer: string; company: string; auditId: number | string; at: Date }): string {
  const t = p.at.toISOString().replace("T", " ").slice(0, 16);
  return `Viewed by ${p.viewer.trim() || "unknown"} · ${p.company.trim() || "company"} · ${t} UTC · ref ${p.auditId}. Confidential, do not share.`;
}

/** Short stable card ref from a hex digest (the server hashes shop + seeker id, so refs differ per company). */
export function refFromDigest(hex: string): string {
  return hex.replace(/[^0-9a-f]/gi, "").slice(0, 8).toUpperCase();
}
