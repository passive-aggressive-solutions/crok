/**
 * Public resume intake on the careers host. Off unless an Owner or Admin turns it on.
 * No row in company_module means off, so existing installs stay closed without a migration.
 * Pure helpers plus the one-row read. The server function that flips it lives in seeker-resume.ts.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { SeekerRoute } from "./seeker/seeker-core.ts";

/** company_module row. Not a module in the registry, so it does not show on Company Modules. */
export const SEEKER_RESUME_MODULE_ID = "recruit_seeker_resumes";

export const READ_SEEKER_RESUME_SQL = `select installed from company_module where module_id = $1`;

export const UPSERT_SEEKER_RESUME_SQL =
  `insert into company_module (module_id, installed, ready) values ($1, $2, false)
   on conflict (module_id) do update set installed = excluded.installed`;

/** Shown when a file would be stored with no virus scan. */
export const RESUME_SCAN_REQUIRED = "Resume upload isn't open until virus scanning is running.";

export type IntakeCaller = "signed_out" | "seeker" | "staff";

/**
 * Routes an existing seeker can still use while intake is closed: sign in, and the
 * privacy rights to download or delete what we already hold. Everything else is closed
 * for every caller, including a signed-in seeker and a staff user who is not an admin.
 */
const OPEN_WHILE_CLOSED = new Set<SeekerRoute["kind"]>([
  "signin",
  "signout",
  "mfa_verify",
  "forgot",
  "reset",
  "auth_api",
  "account_home",
  "export",
  "delete",
  "profile_delete",
  "resume_delete",
  "resume_file",
]);

const intakeStore = new AsyncLocalStorage<{ accept: boolean }>();

export function resumeIntakeBound(): boolean {
  return intakeStore.getStore() != null;
}

/** True only inside a careers request whose install has the switch on. Missing store is off. */
export function resumesAccepted(): boolean {
  return intakeStore.getStore()?.accept === true;
}

export function runWithResumeIntake<T>(accept: boolean, fn: () => T): T {
  return intakeStore.run({ accept }, fn);
}

/** Postgres boolean, or the text some drivers return. Anything else is off. */
export function acceptFromInstalled(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

export async function readAcceptSeekerResumes(
  sql: { query: (text: string, params?: unknown[]) => Promise<Array<{ installed?: unknown }>> },
): Promise<boolean> {
  try {
    const rows = await sql.query(READ_SEEKER_RESUME_SQL, [SEEKER_RESUME_MODULE_ID]);
    return acceptFromInstalled(rows[0]?.installed);
  } catch {
    return false;
  }
}

/** Owner/Admin of the install (installOps). A Recruit hiring manager is not enough. */
export function canSetSeekerResumeIntake(installOps: boolean): boolean {
  return installOps === true;
}

/**
 * null means the route may run. 403 for a submission, 404 for a page.
 * Closed for signed-out visitors, seekers, and non-admin staff alike.
 * `caller` is part of the contract the tests pin: intake does not open for any of them.
 */
export function seekerIntakeStatus(opts: {
  accept: boolean;
  kind: SeekerRoute["kind"];
  method?: string;
  caller: IntakeCaller;
}): 403 | 404 | null {
  if (opts.accept) return null;
  if (opts.caller && OPEN_WHILE_CLOSED.has(opts.kind)) return null;
  const method = (opts.method ?? "GET").toUpperCase();
  return method === "POST" ? 403 : 404;
}

/** Public company apply form (POST /c/:slug/jobs/:id). Closed with the switch, and also when no scanner is configured. */
export function publicApplyDecision(opts: { accept: boolean; scanReady: boolean }): { ok: true } | { ok: false; status: 403 | 503 } {
  if (!opts.accept) return { ok: false, status: 403 };
  if (!opts.scanReady) return { ok: false, status: 503 };
  return { ok: true };
}

/**
 * Grey control. Not a link: no href, not clickable.
 * Text is #1b1f24 on #e4e7eb (about 13:1), so the label stays WCAG AA when the control is disabled.
 */
export function comingSoonControl(label: string): string {
  return `<button type="button" class="btn-soon" disabled aria-disabled="true">${label} <span class="soon-label">Coming soon</span></button>`;
}

/** Live signup link only when intake is on. Otherwise the disabled Coming soon control. */
export function postResumeControl(accept: boolean): string {
  if (accept) return `<a class="btn" href="/account/signup">Post your resume</a>`;
  return comingSoonControl("Post your resume");
}

export function footerResume(accept: boolean): string {
  if (accept) return `<a href="/">Post your resume</a>`;
  return comingSoonControl("Post your resume");
}
