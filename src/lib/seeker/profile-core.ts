/**
 * Job-seeker profile + resume (resume bank MVP, step 2). Pure helpers, no I/O.
 *
 * Rules:
 *   - visibility defaults to "anonymous"; "named" and "anonymous" only count once MFA is on
 *   - resumes sit in quarantine until a virus scan says clean; only then is text extracted
 *   - search only ever sees redacted text (no email, phone, street address, links, SSN)
 *   - a profile idle for PROFILE_IDLE_MONTHS is hidden, then deleted PROFILE_PURGE_DAYS later
 */
import { US_STATE_CODES } from "../recruit-core.ts";

export const VISIBILITIES = ["hidden", "anonymous", "named"] as const;
export type Visibility = (typeof VISIBILITIES)[number];
export const VISIBILITY_LABEL: Record<Visibility, string> = {
  hidden: "Hidden: employers can't find me",
  anonymous: "Anonymous: employers see my skills and experience, not my name or contact details",
  named: "Named: employers also see my name",
};

export const REMOTE_PREFS = ["onsite", "hybrid", "remote", "any"] as const;
export type RemotePref = (typeof REMOTE_PREFS)[number];
export const REMOTE_PREF_LABEL: Record<RemotePref, string> = { onsite: "On site", hybrid: "Hybrid", remote: "Remote", any: "Any" };

export const AVAILABILITY = ["now", "open", "passive", "not_looking"] as const;
export type Availability = (typeof AVAILABILITY)[number];
export const AVAILABILITY_LABEL: Record<Availability, string> = {
  now: "Available now",
  open: "Open to offers",
  passive: "Not looking, but listening",
  not_looking: "Not looking",
};

export const PROFILE_IDLE_MONTHS = 12;
export const PROFILE_WARN_DAYS = 30;
export const PROFILE_PURGE_DAYS = 30;
export const MAX_SKILLS = 30;
export const MAX_CERTS = 15;
export const MAX_FILES = 3;
export const RESUME_TEXT_MAX = 60_000;

export type ProfileInput = {
  headline: string;
  summary: string;
  city: string;
  state: string;
  remote: RemotePref;
  yearsExperience: number;
  availability: Availability;
  willingToRelocate: boolean;
  visibility: Visibility;
  skills: { name: string; years: number | null }[];
  certs: { name: string; issuer: string; expiresOn: string | null }[];
};

type Raw = (k: string) => string | null | undefined;

const clean = (s: string | null | undefined, max: number) => (s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);

/**
 * Skills come in as one per line or comma separated, optionally "Name: years" / "Name (5)".
 * Duplicates (case-insensitive) collapse to the first.
 */
export function parseSkills(text: string | null | undefined): { name: string; years: number | null }[] {
  const out: { name: string; years: number | null }[] = [];
  const seen = new Set<string>();
  for (const part of (text ?? "").split(/[\n,;]+/)) {
    const m = /^(.*?)(?:\s*[:(-]\s*(\d{1,2})\s*(?:y(?:rs?|ears?)?)?\)?)?\s*$/i.exec(part.trim());
    const name = clean(m?.[1], 60).replace(/\s+/g, " ");
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const y = m?.[2] ? Math.min(60, Number(m[2])) : null;
    out.push({ name, years: y });
    if (out.length >= MAX_SKILLS) break;
  }
  return out;
}

/** Certifications: one per line, "Name | Issuer | YYYY-MM-DD" (issuer and date optional). */
export function parseCerts(text: string | null | undefined): { name: string; issuer: string; expiresOn: string | null }[] {
  const out: { name: string; issuer: string; expiresOn: string | null }[] = [];
  for (const line of (text ?? "").split(/\n+/)) {
    const [n, i, d] = line.split("|").map((x) => x.trim());
    const name = clean(n, 100);
    if (!name) continue;
    const date = d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null;
    out.push({ name, issuer: clean(i, 100), expiresOn: date });
    if (out.length >= MAX_CERTS) break;
  }
  return out;
}

export function skillsToText(s: { name: string; years: number | null }[]): string {
  return s.map((x) => (x.years != null ? `${x.name}: ${x.years}` : x.name)).join("\n");
}

export function certsToText(c: { name: string; issuer: string; expiresOn: string | null }[]): string {
  return c.map((x) => [x.name, x.issuer, x.expiresOn ?? ""].join(" | ").replace(/( \| )+$/, "")).join("\n");
}

export type ProfileCheck = { ok: true; value: ProfileInput } | { ok: false; error: string };

export function checkProfile(get: Raw): ProfileCheck {
  const headline = clean(get("headline"), 120).replace(/\s+/g, " ");
  const summary = clean(get("summary"), 2000);
  const city = clean(get("city"), 80);
  const state = clean(get("state"), 2).toUpperCase();
  const remote = (get("remote") ?? "onsite") as RemotePref;
  const availability = (get("availability") ?? "open") as Availability;
  const visibility = (get("visibility") ?? "anonymous") as Visibility;
  const yearsRaw = clean(get("years"), 3);
  const years = yearsRaw === "" ? 0 : Number(yearsRaw);
  if (!headline) return { ok: false, error: "Add a headline, for example “Journeyman electrician”." };
  if (state && !(US_STATE_CODES as readonly string[]).includes(state)) return { ok: false, error: "Pick a US state." };
  if (!REMOTE_PREFS.includes(remote)) return { ok: false, error: "Pick where you want to work." };
  if (!AVAILABILITY.includes(availability)) return { ok: false, error: "Pick your availability." };
  if (!VISIBILITIES.includes(visibility)) return { ok: false, error: "Pick who can see your profile." };
  if (!Number.isInteger(years) || years < 0 || years > 60) return { ok: false, error: "Years of experience should be 0 to 60." };
  const contact = findPii(`${headline}\n${summary}`);
  if (contact) return { ok: false, error: `Please take the ${contact} out of your headline and summary. Employers contact you through the site.` };
  return {
    ok: true,
    value: {
      headline, summary, city, state, remote, yearsExperience: years, availability,
      willingToRelocate: get("relocate") === "yes", visibility,
      skills: parseSkills(get("skills")), certs: parseCerts(get("certs")),
    },
  };
}

/** Whether employers can find this profile at all (MFA required, not hidden, not expired). */
export function searchable(p: { visibility: Visibility; mfa: boolean; expiresAt: Date; now?: Date }): boolean {
  return p.visibility !== "hidden" && p.mfa && p.expiresAt.getTime() > (p.now ?? new Date()).getTime();
}

/* ---------- PII redaction ---------- */

const PII_RULES: { label: string; re: RegExp; mask: string }[] = [
  { label: "email address", re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, mask: "[email]" },
  { label: "link", re: /\b(?:https?:\/\/|www\.)[^\s<>()]+|\b(?:linkedin|github|facebook|instagram|twitter|x)\.com\/[^\s<>()]+/gi, mask: "[link]" },
  { label: "Social Security number", re: /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g, mask: "[ssn]" },
  { label: "phone number", re: /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, mask: "[phone]" },
  {
    label: "street address",
    re: /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Z0-9][\w'.-]*\s+){0,4}(?:St(?:reet)?|Ave(?:nue)?|R(?:oa)?d|Blvd|Boulevard|Dr(?:ive)?|L(?:ane|n)|Ct|Court|Way|Pl(?:ace)?|Ter(?:race)?|Cir(?:cle)?|Hwy|Highway|Pkwy|Parkway)\b\.?(?:,?\s*(?:Apt|Unit|Suite|Ste|#)\s*[\w-]+)?/gi,
    mask: "[address]",
  },
  { label: "ZIP code", re: /\b\d{5}-\d{4}\b/g, mask: "[zip]" },
  { label: "date of birth", re: /\b(?:DOB|Date of birth|Born)\s*[:\-]?\s*[\w ,/.-]{6,20}/gi, mask: "[dob]" },
];

/** Name of the first kind of contact detail found, or null. */
export function findPii(text: string): string | null {
  for (const r of PII_RULES) {
    r.re.lastIndex = 0;
    if (r.re.test(text)) return r.label;
  }
  return null;
}

/**
 * Remove contact details from resume text. Also drops the person's own name (and its parts of
 * 3+ letters) when given, so anonymous profiles stay anonymous in search snippets.
 */
export function redactPii(text: string, name = ""): string {
  let t = text.replace(/\u0000/g, "");
  for (const r of PII_RULES) t = t.replace(r.re, r.mask);
  const parts = name.split(/\s+/).map((p) => p.replace(/[^\p{L}'-]/gu, "")).filter((p) => p.length >= 3);
  for (const p of parts) t = t.replace(new RegExp(`(?<![\\p{L}])${p.replace(/[-']/g, "\\$&")}(?![\\p{L}])`, "giu"), "[name]");
  return t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, RESUME_TEXT_MAX);
}

/* ---------- text extraction (docx is pure: we get document.xml from the zip elsewhere) ---------- */

/** Word document.xml to plain text: paragraphs and breaks become newlines, tags dropped. */
export function docxXmlToText(xml: string): string {
  return xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ---------- search text ---------- */

/** What goes into search_text / search_tsv. Never includes name or email. */
export function buildSearchText(p: Pick<ProfileInput, "headline" | "summary" | "city" | "state" | "skills" | "certs">, resumeText: string, name = ""): string {
  return redactPii(
    [p.headline, p.summary, p.city, p.state, p.skills.map((s) => s.name).join(" "), p.certs.map((c) => `${c.name} ${c.issuer}`).join(" "), resumeText].join("\n"),
    name,
  ).slice(0, RESUME_TEXT_MAX);
}

/* ---------- expiry ---------- */

export function expiresFrom(lastActive: Date): Date {
  const d = new Date(lastActive.getTime());
  d.setUTCMonth(d.getUTCMonth() + PROFILE_IDLE_MONTHS);
  return d;
}

export type ExpiryAction = "none" | "warn" | "hide" | "purge";

/** What the daily sweep should do with one profile. */
export function expiryAction(p: { expiresAt: Date; warnedAt: Date | null; visibility: Visibility }, now: Date): ExpiryAction {
  const day = 86_400_000;
  const left = p.expiresAt.getTime() - now.getTime();
  if (left <= -PROFILE_PURGE_DAYS * day) return "purge";
  if (left <= 0) return p.visibility === "hidden" ? "none" : "hide";
  if (left <= PROFILE_WARN_DAYS * day && !p.warnedAt) return "warn";
  return "none";
}

/* ---------- export ---------- */

export function exportFilename(now: Date): string {
  return `careers-my-data-${now.toISOString().slice(0, 10)}.json`;
}
