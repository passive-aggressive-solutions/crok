/**
 * Recruit core (phase 1): who sees what, job rules and default hiring stages.
 * Pure module: no database, no aliases, so `node --test` can import it directly.
 *
 * Roles come from the shop's "recruit" access level:
 *   admin -> Recruit Admin: every job, stage settings.   (owners and developers too)
 *   edit  -> Hiring Manager: only jobs they own.
 *   view  -> Interviewer: only jobs they are assigned to.
 *   none  -> no access at all.
 */

export type RecruitRole = "admin" | "manager" | "interviewer";
export const RECRUIT_ROLE_LABEL: Record<RecruitRole, string> = {
  admin: "Recruit Admin",
  manager: "Hiring Manager",
  interviewer: "Interviewer",
};

export type RecruitActor = {
  isOwner: boolean;
  isDeveloper: boolean;
  employeeId: number;
  access: Record<string, string>;
};

export function recruitRole(a: RecruitActor): RecruitRole | null {
  if (a.isOwner || a.isDeveloper) return "admin";
  const lvl = a.access.recruit ?? "none";
  if (lvl === "admin") return "admin";
  if (lvl === "edit") return "manager";
  if (lvl === "view") return "interviewer";
  return null;
}

export const JOB_STATUSES = ["draft", "open", "closed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "temporary", "internship"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_TYPE_LABEL: Record<EmploymentType, string> = {
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
  temporary: "Temporary",
  internship: "Internship",
};

/** The 50 states plus DC, for the job editor and the public board filter. */
export const US_STATES: readonly (readonly [string, string])[] = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"],
  ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"],
  ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"], ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"],
  ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"],
  ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"],
  ["NE", "Nebraska"], ["NV", "Nevada"], ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"],
  ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"],
  ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"], ["SD", "South Dakota"],
  ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington"],
  ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
] as const;
export const US_STATE_CODES: readonly string[] = US_STATES.map(([c]) => c);
export function stateName(code: string): string {
  return US_STATES.find(([c]) => c === code)?.[1] ?? "";
}
export const REMOTE_KINDS = ["onsite", "hybrid", "remote"] as const;
export type RemoteKind = (typeof REMOTE_KINDS)[number];
export const REMOTE_LABEL: Record<RemoteKind, string> = { onsite: "On site", hybrid: "Hybrid", remote: "Remote" };

export type RecruitJob = {
  id: number;
  title: string;
  department: string;
  location: string;
  /** Two-letter US state / DC code, or "" (not set). */
  state: string;
  remote: RemoteKind;
  employmentType: EmploymentType;
  payMin: number | null;
  payMax: number | null;
  /** Show pay on the public careers site (and to Google for Jobs). Off by default. */
  showPay: boolean;
  description: string;
  status: JobStatus;
  ownerEmployeeId: number | null;
  ownerName: string;
  interviewerIds: number[];
  postedAt: string | null;
  closesAt: string | null;
  isDemo: boolean;
};

/** Can this actor see the job at all? */
export function canSeeJob(role: RecruitRole | null, employeeId: number, job: Pick<RecruitJob, "ownerEmployeeId" | "interviewerIds">): boolean {
  if (role === "admin") return true;
  if (role === "manager") return employeeId > 0 && job.ownerEmployeeId === employeeId;
  if (role === "interviewer") return employeeId > 0 && job.interviewerIds.includes(employeeId);
  return false;
}

/** Can this actor change the job (fields, status, interviewers)? Interviewers never can. */
export function canEditJob(role: RecruitRole | null, employeeId: number, job: Pick<RecruitJob, "ownerEmployeeId">): boolean {
  if (role === "admin") return true;
  if (role === "manager") return employeeId > 0 && job.ownerEmployeeId === employeeId;
  return false;
}

export function canCreateJob(role: RecruitRole | null): boolean {
  return role === "admin" || role === "manager";
}

export function canManageStages(role: RecruitRole | null): boolean {
  return role === "admin";
}

/** Interviewers don't see pay (plan: "can't see salary"). */
export function redactForRole<T extends Pick<RecruitJob, "payMin" | "payMax">>(role: RecruitRole | null, job: T): T {
  return role === "interviewer" ? { ...job, payMin: null, payMax: null } : job;
}

const NEXT: Record<JobStatus, JobStatus[]> = {
  draft: ["open", "closed"],
  open: ["closed"],
  closed: ["open"],
};
export function canMoveStatus(from: JobStatus, to: JobStatus): boolean {
  return from === to || NEXT[from].includes(to);
}

export type JobInput = {
  title: string;
  department?: string;
  location?: string;
  state?: string;
  remote?: string;
  employmentType?: string;
  payMin?: number | null;
  payMax?: number | null;
  description?: string;
  closesAt?: string | null;
};

/** Returns an error message, or null when the input is fine. */
export function validateJob(j: JobInput): string | null {
  if (!j.title || !j.title.trim()) return "A job needs a title.";
  if (j.title.trim().length > 160) return "Keep the title under 160 characters.";
  if (j.state && !US_STATE_CODES.includes(j.state)) return "Pick a state from the list.";
  if (j.remote && !REMOTE_KINDS.includes(j.remote as RemoteKind)) return "Pick on site, hybrid or remote.";
  if (j.employmentType && !EMPLOYMENT_TYPES.includes(j.employmentType as EmploymentType)) return "Pick a job type from the list.";
  for (const v of [j.payMin, j.payMax]) if (v != null && (!Number.isFinite(v) || v < 0)) return "Pay must be zero or more.";
  if (j.payMin != null && j.payMax != null && j.payMin > j.payMax) return "Pay from can't be more than pay to.";
  if (j.closesAt && !/^\d{4}-\d{2}-\d{2}$/.test(j.closesAt)) return "Closing date must be YYYY-MM-DD.";
  if ((j.description ?? "").length > 20000) return "Description is too long.";
  return null;
}

export type StageKind = "active" | "hired" | "rejected";
export type RecruitStage = { id: number; name: string; sortOrder: number; kind: StageKind };

/** Sensible defaults, created the first time a company opens Recruit. */
export const DEFAULT_STAGES: { name: string; kind: StageKind }[] = [
  { name: "Applied", kind: "active" },
  { name: "Screen", kind: "active" },
  { name: "Interview", kind: "active" },
  { name: "Offer", kind: "active" },
  { name: "Hired", kind: "hired" },
  { name: "Rejected", kind: "rejected" },
];

/**
 * Check a full stage list before saving. Names unique and non-empty, exactly one Hired
 * and one Rejected stage so later phases always have somewhere to end.
 */
export function validateStages(stages: { name: string; kind: StageKind }[]): string | null {
  if (stages.length < 3) return "Keep at least three stages.";
  if (stages.length > 20) return "Twenty stages at most.";
  const seen = new Set<string>();
  for (const s of stages) {
    const n = s.name.trim();
    if (!n) return "Every stage needs a name.";
    if (n.length > 60) return "Stage names stay under 60 characters.";
    const k = n.toLowerCase();
    if (seen.has(k)) return `"${n}" is listed twice.`;
    seen.add(k);
  }
  if (stages.filter((s) => s.kind === "hired").length !== 1) return "Keep exactly one Hired stage.";
  if (stages.filter((s) => s.kind === "rejected").length !== 1) return "Keep exactly one Rejected stage.";
  return null;
}
