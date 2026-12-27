/**
 * Seeker account pages on the careers host: sign up, sign in, MFA, reset, sign out, delete.
 * Plain server-rendered forms (no client JS except the optional Turnstile widget), same look and
 * security headers as the rest of the careers site. All auth work goes through the SEEKER Better
 * Auth instance; employee cookies are stripped from every request before it gets there and only
 * crok_seeker* cookies are ever set on the way back.
 */
import { createHash } from "node:crypto";
import { passwordMismatch } from "../auth/password-match";
import { careersHosts, clientIp, esc, TURNSTILE_ORIGIN, turnstileConfig, type RateRule } from "../careers-core";
import { comingSoonControl, seekerIntakeStatus } from "../seeker-resume-core";
import { careersBaseUrl, seekerAuth } from "./auth.server";
import { getSql } from "../db";
import { RESUME_MAX_BYTES } from "../recruit-ats-core";
import { uploadMaxLabel } from "../upload-limit";
import { US_STATES } from "../recruit-core";
import {
  AVAILABILITY,
  AVAILABILITY_LABEL,
  MAX_FILES,
  REMOTE_PREFS,
  REMOTE_PREF_LABEL,
  VISIBILITIES,
  VISIBILITY_LABEL,
  certsToText,
  checkProfile,
  exportFilename,
  searchable,
  skillsToText,
  type ProfileInput,
} from "./profile-core";
import {
  deleteProfileData,
  deleteResume,
  exportSeekerData,
  loadProfile,
  readOwnResume,
  saveProfile,
  seekerProfileReady,
  uploadResume,
} from "./profile.server";
import {
  blockCompany,
  contactTablesReady,
  decideSeekerRequest,
  getSeekerRequest,
  listSeekerInbox,
  seekerReply,
} from "../talent-contact";
import {
  SEEKER_CONSENT_VERSION,
  SEEKER_PASSWORD_MIN,
  backupCodeOk,
  checkSignup,
  emailOk,
  isSeekerSetCookie,
  normEmail,
  passwordProblem,
  safeNext,
  sameOriginPost,
  seekerConsentText,
  seekerExportRules,
  seekerMailRules,
  seekerUploadRules,
  seekerMfaRules,
  seekerMethodAllowed,
  seekerRouteIsPublic,
  seekerSigninRules,
  seekerSignupRules,
  stripEmployeeCookies,
  totpCodeOk,
  totpSecretFromUri,
  type SeekerRoute,
} from "./seeker-core";
import { seekerPasswordToggleTag } from "./password-toggle";

/** What the careers handler lends us (its page shell, limiter and captcha check). */
export type CareersKit = {
  page: (title: string, body: string, opts?: { status?: number; noindex?: boolean; csp?: string; cache?: string }) => Response;
  limited: (rules: RateRule[]) => Promise<boolean>;
  hashKey: (kind: string, v: string) => string;
  captchaPassed: (token: string, ip: string) => Promise<boolean>;
  turnstileCsp: string;
  query: (text: string, params?: unknown[]) => Promise<unknown[]>;
  /** Public resume intake. Missing means closed. */
  acceptResumes?: boolean;
};

type Auth = NonNullable<ReturnType<typeof seekerAuth>>;
type Session = { user: { id: string; email: string; name: string; emailVerified: boolean; twoFactorEnabled?: boolean | null } } | null;

/* ---------- small helpers ---------- */

const UPLOAD_MAX_BODY = RESUME_MAX_BYTES + 64 * 1024;

function cleanHeaders(req: Request): Headers {
  const h = new Headers(req.headers);
  const c = stripEmployeeCookies(req.headers.get("cookie"));
  if (c) h.set("cookie", c);
  else h.delete("cookie");
  h.delete("authorization"); // no bearer tokens on the seeker pool
  return h;
}

/** Copy only crok_seeker* Set-Cookie lines from a Better Auth response onto ours. */
function withSeekerCookies(res: Response, from: Response | null): Response {
  if (!from) return res;
  for (const line of from.headers.getSetCookie?.() ?? []) if (isSeekerSetCookie(line)) res.headers.append("set-cookie", line);
  return res;
}

function redirect(to: string, from: Response | null = null): Response {
  const res = new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  return withSeekerCookies(res, from);
}

async function form(req: Request, max = 8192): Promise<URLSearchParams> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > max) return new URLSearchParams();
  const body = await req.text().catch(() => "");
  return body.length > max ? new URLSearchParams() : new URLSearchParams(body);
}

function emailHash(e: string): string {
  return createHash("sha256").update(`seeker-email:${normEmail(e)}`).digest("hex");
}

async function session(auth: Auth, headers: Headers): Promise<Session> {
  try {
    return (await auth.api.getSession({ headers })) as Session;
  } catch {
    return null;
  }
}

function captchaWidget(): string {
  const ts = turnstileConfig(process.env);
  return ts ? `<div class="cf-turnstile" data-sitekey="${esc(ts.siteKey)}" style="margin-top:12px"></div><script src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js" async defer></script>` : "";
}

/* ---------- views ---------- */

function errLine(e: string): string {
  return e ? `<p class="err" role="alert">${esc(e)}</p>` : "";
}

function pwField(p: { id: string; label: string; name?: string; auto: string; min?: number; max?: number; extra?: string }): string {
  const name = p.name ?? p.id;
  const min = p.min ? ` minlength="${p.min}"` : "";
  const max = p.max ? ` maxlength="${p.max}"` : "";
  return `<label for="${p.id}">${p.label}</label><div class="pw"><input type="password" id="${p.id}" name="${esc(name)}"${min}${max} autocomplete="${p.auto}" required${p.extra ?? ""}><button type="button" class="pw-eye" aria-label="Show password" aria-pressed="false" aria-controls="${p.id}">Show</button></div>`;
}

function newPasswordFields(label: string): string {
  return `${pwField({ id: "password", label, auto: "new-password", min: SEEKER_PASSWORD_MIN, max: 128, extra: " data-pw-new" })}${pwField({ id: "confirm", label: "Confirm password", name: "confirm", auto: "new-password", max: 128, extra: " data-pw-confirm" })}<p class="err" role="alert" data-pw-mismatch hidden>Passwords don't match</p>`;
}

function accountPage(body: string): string {
  return `<div class="acct"><p class="brand-kicker">Company Repository of Knowledge</p><p class="brand-word">CROK</p>${body}</div>${seekerPasswordToggleTag()}`;
}

function signupHtml(error = "", v: { name?: string; email?: string } = {}): string {
  return `<h1>Create your careers account</h1>
<p class="meta">This account is only for job seekers. It is separate from any company's staff sign-in.</p>
${errLine(error)}
<form method="post" action="/account/signup" class="card">
<label for="name">Your name</label><input type="text" id="name" name="name" maxlength="100" autocomplete="name" required value="${esc(v.name)}">
<label for="email">Email</label><input type="email" id="email" name="email" maxlength="254" autocomplete="email" required value="${esc(v.email)}">
${newPasswordFields(`Password (at least ${SEEKER_PASSWORD_MIN} characters)`)}
<label class="check"><input type="checkbox" name="consent" value="yes" required> <span>${esc(seekerConsentText())} <a href="/privacy">Privacy notice</a></span></label>
${captchaWidget()}
<button type="submit">Create account</button>
</form>
<p>Already have an account? <a href="/account/signin">Sign in</a></p>`;
}

function signinHtml(error = "", info = "", email = "", next = "/account", accept = false): string {
  const create = accept ? `<a href="/account/signup">Create an account</a>` : comingSoonControl("Create an account");
  return `<h1>Sign in</h1>
${info ? `<p>${esc(info)}</p>` : ""}${errLine(error)}
<form method="post" action="/account/signin" class="card">
<input type="hidden" name="next" value="${esc(next)}">
<label for="email">Email</label><input type="email" id="email" name="email" maxlength="254" autocomplete="username" required value="${esc(email)}">
${pwField({ id: "password", label: "Password", auto: "current-password", max: 128 })}
${captchaWidget()}
<button type="submit">Sign in</button>
</form>
<p><a href="/account/forgot">Forgot your password?</a> · ${create}</p>`;
}

function mfaVerifyHtml(error = ""): string {
  return `<h1>Two-step check</h1>${errLine(error)}
<form method="post" action="/account/mfa/verify" class="card">
<label for="code">6-digit code from your authenticator app</label><input type="text" id="code" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code">
<label for="backup">Or a backup code</label><input type="text" id="backup" name="backup" maxlength="24" autocomplete="off">
<button type="submit">Continue</button>
</form>`;
}

function passwordForm(action: string, button: string, error = "", extra = ""): string {
  return `${errLine(error)}<form method="post" action="${action}" class="card">${extra}
${pwField({ id: "password", label: "Your password", auto: "current-password", max: 128 })}
<button type="submit">${esc(button)}</button></form>`;
}

/* ---------- profile views ---------- */

const SCAN_LABEL: Record<string, string> = {
  quarantine: "Waiting for virus scan",
  clean: "Ready",
  infected: "Blocked: failed the virus scan and was removed",
  error: "Scan didn't finish, we'll retry",
};

function opts<T extends string>(values: readonly T[], labels: Record<T, string>, cur: string): string {
  return values.map((v) => `<option value="${v}"${v === cur ? " selected" : ""}>${esc(labels[v])}</option>`).join("");
}

type Loaded = Awaited<ReturnType<typeof loadProfile>>;

function profileHtml(d: Loaded, mfa: boolean, error = "", info = "", draft?: Partial<ProfileInput> & { skillsText?: string; certsText?: string }): string {
  const p = d.profile;
  const v = {
    headline: draft?.headline ?? p?.headline ?? "",
    summary: draft?.summary ?? p?.summary ?? "",
    city: draft?.city ?? p?.city ?? "",
    state: draft?.state ?? p?.state ?? "",
    remote: draft?.remote ?? p?.remote ?? "onsite",
    years: draft?.yearsExperience ?? p?.years_experience ?? 0,
    availability: draft?.availability ?? p?.availability ?? "open",
    relocate: draft?.willingToRelocate ?? p?.willing_to_relocate ?? false,
    visibility: draft?.visibility ?? p?.visibility ?? "anonymous",
    skills: draft?.skillsText ?? skillsToText(d.skills),
    certs: draft?.certsText ?? certsToText(d.certs),
  };
  const stateOpts = `<option value="">(none)</option>` + US_STATES.map(([code, name]) => `<option value="${code}"${code === v.state ? " selected" : ""}>${esc(name)}</option>`).join("");
  const live = p ? searchable({ visibility: p.visibility, mfa, expiresAt: new Date(p.expires_at) }) : false;
  const status = !p
    ? `<p class="meta">Not saved yet. Employers can't see anything until you save and turn on two-step sign-in.</p>`
    : `<p class="meta">${live ? "<strong>Visible to employers</strong>" : `<strong>Not visible to employers</strong>${!mfa ? ' (turn on <a href="/account/mfa">two-step sign-in</a> first)' : ""}`} · stays active until ${esc(new Date(p.expires_at).toISOString().slice(0, 10))} (any update extends it 12 months)</p>`;
  const files = d.files.length
    ? `<ul>${d.files.map((f) => `<li>${f.scan_status === "clean" ? `<a href="/account/resume/${f.id}">${esc(f.filename)}</a>` : esc(f.filename)} <span class="meta">(${Math.ceil(f.size / 1024)} KB · ${esc(SCAN_LABEL[f.scan_status] ?? f.scan_status)})</span>
<form method="post" action="/account/resume/delete" style="display:inline"><input type="hidden" name="id" value="${f.id}"><button type="submit" class="link">Delete</button></form></li>`).join("")}</ul>`
    : `<p class="meta">No resume yet.</p>`;
  return `<h1>My profile</h1>
${info ? `<p>${esc(info)}</p>` : ""}${errLine(error)}
${status}
<form method="post" action="/account/profile" class="card">
<label for="headline">Headline</label><input type="text" id="headline" name="headline" maxlength="120" required value="${esc(v.headline)}" placeholder="Journeyman electrician, commercial and industrial">
<label for="summary">About your work (no phone, email or address: employers reach you through this site)</label><textarea id="summary" name="summary" maxlength="2000" rows="5">${esc(v.summary)}</textarea>
<label for="city">City</label><input type="text" id="city" name="city" maxlength="80" value="${esc(v.city)}">
<label for="state">State</label><select id="state" name="state">${stateOpts}</select>
<label for="remote">Where you want to work</label><select id="remote" name="remote">${opts(REMOTE_PREFS, REMOTE_PREF_LABEL, v.remote)}</select>
<label class="check"><input type="checkbox" name="relocate" value="yes"${v.relocate ? " checked" : ""}> <span>Willing to relocate</span></label>
<label for="years">Years of experience</label><input type="number" id="years" name="years" min="0" max="60" value="${esc(String(v.years))}">
<label for="availability">Availability</label><select id="availability" name="availability">${opts(AVAILABILITY, AVAILABILITY_LABEL, v.availability)}</select>
<label for="skills">Skills (one per line or comma separated; add years like “Conduit bending: 5”)</label><textarea id="skills" name="skills" rows="4" maxlength="3000">${esc(v.skills)}</textarea>
<label for="certs">Licenses and certifications (one per line: Name | Issuer | expires YYYY-MM-DD)</label><textarea id="certs" name="certs" rows="3" maxlength="3000">${esc(v.certs)}</textarea>
<label for="visibility">Who can find me</label><select id="visibility" name="visibility">${opts(VISIBILITIES, VISIBILITY_LABEL, v.visibility)}</select>
<button type="submit">Save profile</button>
</form>
<div class="card"><h2>Resume</h2>${files}
${d.files.length < MAX_FILES ? `<form method="post" action="/account/resume" enctype="multipart/form-data">
<label for="resume">Upload a resume (PDF or Word .docx, up to ${uploadMaxLabel()})</label><input type="file" id="resume" name="resume" required accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document">
<button type="submit">Upload</button></form>
<p class="meta">Every file is virus scanned before anyone can see it. Employers search a copy of the text with your email, phone, address and links removed.</p>` : `<p class="meta">You have ${MAX_FILES} resumes. Delete one to upload another.</p>`}</div>
<div class="card"><h2>Your data</h2><p><a href="/account/export">Download everything we hold about you</a> (JSON)</p><p><a href="/account/profile/delete">Delete my profile and resumes</a> (keeps your account)</p></div>
<p><a href="/account">Back to my account</a></p>`;
}

/* ---------- entry ---------- */

export async function handleSeekerRequest(req: Request, url: URL, route: SeekerRoute, socketAddress: string, kit: CareersKit): Promise<Response> {
  const noindex = { noindex: true };
  const blocked = seekerIntakeStatus({ accept: kit.acceptResumes === true, kind: route.kind, method: req.method, caller: "seeker" });
  if (blocked) {
    return kit.page("Coming soon", `<h1>Coming soon</h1><p>Posting a resume is not open on this site right now.</p><p><a href="/jobs">See open jobs</a></p>`, { status: blocked, ...noindex });
  }
  if (!seekerMethodAllowed(route, req.method)) return kit.page("Method not allowed", `<h1>Method not allowed</h1>`, { status: 405, ...noindex });
  const auth = seekerAuth();
  if (!auth) {
    return kit.page("Accounts coming soon", `<h1>Job seeker accounts are coming soon</h1><p>You can still <a href="/jobs">browse and apply to open jobs</a>.</p>`, { status: 503, ...noindex });
  }
  const post = req.method.toUpperCase() === "POST";
  const hosts = careersHosts(process.env);
  if (post && !sameOriginPost(req.headers.get("origin"), req.headers.get("referer"), hosts)) {
    return kit.page("Please try again", `<h1>Please try again</h1><p>Open the form from this site and submit it again.</p>`, { status: 403, ...noindex });
  }
  const headers = cleanHeaders(req);
  const ip = clientIp(req.headers, socketAddress);
  const ipHash = kit.hashKey("ip", ip);
  const captchaCsp = turnstileConfig(process.env) ? kit.turnstileCsp : undefined;
  const view = (title: string, body: string, status = 200) => kit.page(title, accountPage(body), { status, noindex: true, csp: captchaCsp });

  // Better Auth callbacks (verify-email, reset-password/:token). GET only, cookies filtered.
  if (route.kind === "auth_api") {
    const inner = new Request(req.url, { method: "GET", headers });
    const res = await auth.handler(inner);
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      const target = new URL(loc, careersBaseUrl());
      const sameSite = hosts.includes(target.hostname) || target.origin === new URL(careersBaseUrl()).origin;
      return redirect(sameSite ? `${target.pathname}${target.search}` : "/account", res);
    }
    if (route.path === "/get-session") {
      const out = new Response(res.body, { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
      return withSeekerCookies(out, res);
    }
    return redirect(res.ok ? "/account/signin?verified=1" : "/account/signin?expired=1", res);
  }

  const s = await session(auth, headers);
  if (!s && !seekerRouteIsPublic(route.kind)) return redirect(`/account/signin?next=${encodeURIComponent(safeNext(url.pathname))}`);

  switch (route.kind) {
    case "signup": {
      if (s) return redirect("/account");
      if (!post) return view("Create your careers account", signupHtml());
      const f = await form(req);
      const chk = checkSignup({ name: f.get("name"), email: f.get("email"), password: f.get("password"), confirm: f.get("confirm"), consent: f.get("consent") });
      const keep = { name: f.get("name") ?? "", email: f.get("email") ?? "" };
      if (!chk.ok) return view("Create your careers account", signupHtml(chk.error, keep), 400);
      const eh = kit.hashKey("email", chk.value.email);
      if (await kit.limited(seekerSignupRules(ipHash, eh))) return view("Slow down", `<h1>Too many tries</h1><p>Please try again later.</p>`, 429);
      if (!(await kit.captchaPassed(f.get("cf-turnstile-response") ?? "", ip))) return view("Create your careers account", signupHtml("Please complete the check and try again.", keep), 400);
      try {
        const res = await auth.api.signUpEmail({
          body: { name: chk.value.name, email: chk.value.email, password: chk.value.password, callbackURL: "/account/signin?verified=1" },
          headers,
          asResponse: true,
        });
        if (res.ok) {
          const body = (await res.json().catch(() => null)) as { user?: { id?: string } } | null;
          await kit.query(
            `insert into seeker_consent (seeker_id, email_hash, consent_version, consent_text_sha256, purpose, ip_hash) values ($1, $2, $3, $4, 'account', $5)`,
            [body?.user?.id ?? null, emailHash(chk.value.email), SEEKER_CONSENT_VERSION, createHash("sha256").update(seekerConsentText()).digest("hex"), ipHash],
          ).catch((e) => console.error("[crok-careers] seeker consent log failed:", (e as Error).message));
        }
      } catch (e) {
        // Same screen either way so nobody can learn which emails have accounts.
        console.error("[crok-careers] seeker signup failed:", (e as Error).message);
      }
      return redirect("/account/verify-sent");
    }

    case "verify_sent":
      return view("Check your email", `<h1>Check your email</h1><p>If that address can be used, we sent a link to confirm it. Open it within 24 hours, then <a href="/account/signin">sign in</a>.</p>`);

    case "signin": {
      if (s && !post) return redirect("/account");
      const next = safeNext(url.searchParams.get("next"));
      if (!post) {
        const info = url.searchParams.get("verified") ? "Email confirmed. Sign in to continue." : url.searchParams.get("expired") ? "That link expired. Sign in and we'll send a new one." : url.searchParams.get("reset") ? "Password changed. Sign in with the new one." : "";
        return view("Sign in", signinHtml("", info, "", next, kit.acceptResumes === true));
      }
      const f = await form(req);
      const email = normEmail(f.get("email"));
      const password = f.get("password") ?? "";
      const to = safeNext(f.get("next"));
      if (!emailOk(email) || !password) return view("Sign in", signinHtml("Enter your email and password.", "", email, to, kit.acceptResumes === true), 400);
      if (await kit.limited(seekerSigninRules(ipHash, kit.hashKey("email", email)))) return view("Slow down", `<h1>Too many tries</h1><p>Please wait 15 minutes and try again.</p>`, 429);
      if (!(await kit.captchaPassed(f.get("cf-turnstile-response") ?? "", ip))) return view("Sign in", signinHtml("Please complete the check and try again.", "", email, to, kit.acceptResumes === true), 400);
      let res: Response;
      try {
        res = await auth.api.signInEmail({ body: { email, password, callbackURL: "/account/signin?verified=1" }, headers, asResponse: true });
      } catch {
        return view("Sign in", signinHtml("That email and password don't match.", "", email, to, kit.acceptResumes === true), 401);
      }
      if (res.status === 403) return view("Sign in", signinHtml("Please confirm your email first. We just sent a fresh link.", "", email, to, kit.acceptResumes === true), 403);
      if (!res.ok) return view("Sign in", signinHtml("That email and password don't match.", "", email, to, kit.acceptResumes === true), 401);
      const body = (await res.clone().json().catch(() => null)) as { twoFactorRedirect?: boolean } | null;
      return redirect(body?.twoFactorRedirect ? "/account/mfa/verify" : to, res);
    }

    case "mfa_verify": {
      if (!post) return view("Two-step check", mfaVerifyHtml());
      if (await kit.limited(seekerMfaRules(ipHash))) return view("Slow down", `<h1>Too many tries</h1><p>Please wait 15 minutes and try again.</p>`, 429);
      const f = await form(req);
      const code = (f.get("code") ?? "").trim();
      const backup = (f.get("backup") ?? "").trim();
      try {
        let res: Response | null = null;
        if (totpCodeOk(code)) res = await auth.api.verifyTOTP({ body: { code }, headers, asResponse: true });
        else if (backupCodeOk(backup)) res = await auth.api.verifyBackupCode({ body: { code: backup }, headers, asResponse: true });
        if (res?.ok) return redirect("/account", res);
      } catch {
        /* fall through */
      }
      return view("Two-step check", mfaVerifyHtml("That code didn't work. Try again, or sign in again if it's been more than 10 minutes."), 401);
    }

    case "forgot": {
      const done = `<h1>Check your email</h1><p>If there's an account for that address, we sent a reset link. It works for 30 minutes.</p>`;
      if (!post) {
        return view("Reset your password", `<h1>Reset your password</h1><form method="post" action="/account/forgot" class="card"><label for="email">Email</label><input type="email" id="email" name="email" maxlength="254" required>${captchaWidget()}<button type="submit">Send reset link</button></form>`);
      }
      const f = await form(req);
      const email = normEmail(f.get("email"));
      if (!emailOk(email)) return view("Check your email", done);
      if (await kit.limited(seekerMailRules(ipHash, kit.hashKey("email", email)))) return view("Check your email", done);
      if (!(await kit.captchaPassed(f.get("cf-turnstile-response") ?? "", ip))) return view("Reset your password", `<h1>Reset your password</h1>${errLine("Please complete the check and try again.")}<p><a href="/account/forgot">Try again</a></p>`, 400);
      await auth.api.requestPasswordReset({ body: { email, redirectTo: "/account/reset" }, headers }).catch(() => {});
      return view("Check your email", done);
    }

    case "reset": {
      const token = (post ? null : url.searchParams.get("token")) ?? "";
      const resetForm = (t: string, e = "") =>
        `<h1>Choose a new password</h1>${errLine(e)}<form method="post" action="/account/reset" class="card"><input type="hidden" name="token" value="${esc(t)}">${newPasswordFields(`New password (at least ${SEEKER_PASSWORD_MIN} characters)`)}<button type="submit">Save password</button></form>`;
      if (!post) {
        if (!/^[A-Za-z0-9_-]{8,200}$/.test(token)) return view("Link expired", `<h1>That link has expired</h1><p><a href="/account/forgot">Send a new one</a></p>`, 410);
        return view("Choose a new password", resetForm(token));
      }
      const f = await form(req);
      const t = f.get("token") ?? "";
      const pw = f.get("password") ?? "";
      const mismatch = passwordMismatch(pw, f.get("confirm") ?? "");
      if (mismatch) return view("Choose a new password", resetForm(t, mismatch), 400);
      const problem = passwordProblem(pw);
      if (problem) return view("Choose a new password", resetForm(t, problem), 400);
      if (await kit.limited(seekerMfaRules(ipHash))) return view("Slow down", `<h1>Too many tries</h1>`, 429);
      try {
        await auth.api.resetPassword({ body: { token: t, newPassword: pw }, headers });
        return redirect("/account/signin?reset=1");
      } catch {
        return view("Link expired", `<h1>That link has expired</h1><p><a href="/account/forgot">Send a new one</a></p>`, 410);
      }
    }

    case "signout": {
      const res = await auth.api.signOut({ headers, asResponse: true }).catch(() => null);
      return redirect("/", res);
    }

    case "mfa_setup": {
      const user = s!.user;
      if (user.twoFactorEnabled) return view("Two-step sign-in", `<h1>Two-step sign-in is on</h1><p><a href="/account">Back to my account</a></p>`);
      if (!post) {
        return view("Turn on two-step sign-in", `<h1>Turn on two-step sign-in</h1><p>Your account needs an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, etc.) before employers can ever see your profile.</p>${passwordForm("/account/mfa", "Start setup", "", '<input type="hidden" name="step" value="start">')}`);
      }
      const f = await form(req);
      if (await kit.limited(seekerMfaRules(ipHash))) return view("Slow down", `<h1>Too many tries</h1>`, 429);
      if (f.get("step") === "start") {
        try {
          const r = (await auth.api.enableTwoFactor({ body: { password: f.get("password") ?? "", method: "totp" }, headers })) as {
            method?: string;
            totpURI?: string;
            backupCodes?: string[];
          };
          if (r.method !== "totp" || !r.totpURI || !Array.isArray(r.backupCodes)) {
            return view("Turn on two-step sign-in", `<h1>Turn on two-step sign-in</h1>${passwordForm("/account/mfa", "Start setup", "That password didn't match.", '<input type="hidden" name="step" value="start">')}`, 401);
          }
          const secret = totpSecretFromUri(r.totpURI);
          return view("Turn on two-step sign-in", `<h1>Add CROK Careers to your authenticator</h1>
<div class="card"><p>In your app choose “enter a setup key” and type:</p><p style="font:600 1.1rem ui-monospace,monospace;letter-spacing:.05em">${esc(secret)}</p>
<p class="meta">Or on this phone: <a href="${esc(r.totpURI)}">open in authenticator app</a></p></div>
<div class="card"><p><strong>Save these backup codes now.</strong> Each works once if you lose your phone. They won't be shown again.</p><pre style="font:1rem ui-monospace,monospace">${r.backupCodes.map(esc).join("\n")}</pre></div>
<form method="post" action="/account/mfa" class="card"><input type="hidden" name="step" value="confirm"><label for="code">Enter the 6-digit code your app shows</label><input type="text" id="code" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required><button type="submit">Turn on</button></form>`);
        } catch {
          return view("Turn on two-step sign-in", `<h1>Turn on two-step sign-in</h1>${passwordForm("/account/mfa", "Start setup", "That password didn't match.", '<input type="hidden" name="step" value="start">')}`, 401);
        }
      }
      const code = (f.get("code") ?? "").trim();
      try {
        if (totpCodeOk(code)) {
          const res = await auth.api.verifyTOTP({ body: { code }, headers, asResponse: true });
          if (res.ok) return redirect("/account?mfa=on", res);
        }
      } catch {
        /* fall through */
      }
      return view("Turn on two-step sign-in", `<h1>That code didn't work</h1><p>Codes change every 30 seconds. <a href="/account/mfa">Start setup again</a></p>`, 400);
    }

    case "delete": {
      const user = s!.user;
      const warn = `<h1>Delete my account</h1><p>This removes your careers account (${esc(user.email)}) and signs you out everywhere. It can't be undone. Applications you already sent to a company stay with that company.</p>`;
      if (!post) return view("Delete my account", warn + passwordForm("/account/delete", "Delete my account"));
      const f = await form(req);
      if (await kit.limited(seekerMfaRules(ipHash))) return view("Slow down", `<h1>Too many tries</h1>`, 429);
      try {
        const res = await auth.api.deleteUser({ body: { password: f.get("password") ?? "" }, headers, asResponse: true });
        if (res.ok) return redirect("/?deleted=1", res);
      } catch {
        /* fall through */
      }
      return view("Delete my account", warn + passwordForm("/account/delete", "Delete my account", "That password didn't match."), 401);
    }

    case "profile":
    case "profile_delete":
    case "resume_upload":
    case "resume_delete":
    case "resume_file":
    case "export":
      return handleProfile(req, url, route, kit, s!.user, Boolean(s!.user.twoFactorEnabled), view);

    case "account_home": {
      const user = s!.user;
      const mfa = Boolean(user.twoFactorEnabled);
      const msg = url.searchParams.get("profile") === "deleted" ? `<p>Profile and resumes deleted.</p>` : url.searchParams.get("mfa") === "on" ? `<p>Two-step sign-in is on.</p>` : "";
      const open = kit.acceptResumes === true;
      const mfaLine = open
        ? (mfa ? "<strong>on</strong>" : `<strong class="err">off</strong> · <a href="/account/mfa">Turn it on</a> (required before your profile can be shown to employers)`)
        : (mfa ? "<strong>on</strong>" : "<strong>off</strong>");
      const tools = open
        ? `<div class="card"><h2>Resume and profile</h2><p><a href="/account/profile">Edit my profile and resume</a></p><p class="meta">Profiles are anonymous by default: employers see your skills and experience, not your name or contact details.</p></div>
<div class="card"><h2>Inbox</h2><p><a href="/account/inbox">Contact requests from employers</a></p><p class="meta">Your email stays private until you accept and choose to share it.</p></div>`
        : `<div class="card"><h2>Your data</h2><p><a href="/account/export">Download everything we hold about you</a></p><p><a href="/account/profile/delete">Delete my profile and resumes</a></p><p class="meta">Resume uploads and profile changes are closed. You can still download or delete what we already have.</p></div>`;
      return view("My account", `<h1>My account</h1>
${msg}
<div class="card"><p><strong>${esc(user.name)}</strong><br><span class="meta">${esc(user.email)}</span></p>
<p>Two-step sign-in: ${mfaLine}</p></div>
${tools}
<form method="post" action="/account/signout"><button type="submit">Sign out</button></form>
<p style="margin-top:24px"><a href="/account/delete">Delete my account</a></p>`);
    }

    case "inbox":
    case "inbox_item":
      return handleInbox(req, url, route, kit, s!.user, view);
  }
}

/* ---------- profile + resume ---------- */

async function handleProfile(
  req: Request,
  url: URL,
  route: SeekerRoute,
  kit: CareersKit,
  user: { id: string; name: string },
  mfa: boolean,
  view: (title: string, body: string, status?: number) => Response,
): Promise<Response> {
  const sql = await getSql();
  if (!(await seekerProfileReady(sql))) return view("Coming soon", `<h1>Profiles are coming soon</h1><p><a href="/account">Back to my account</a></p>`, 503);
  const post = req.method.toUpperCase() === "POST";
  const back = async (error = "", info = "", status = 200) => view("My profile", profileHtml(await loadProfile(sql, user.id), mfa, error, info), status);

  switch (route.kind) {
    case "profile": {
      if (!post) {
        const msg = url.searchParams.get("saved") ? "Profile saved." : url.searchParams.get("uploaded") ? "Resume uploaded." : url.searchParams.get("removed") ? "Resume deleted." : "";
        return back("", msg);
      }
      const f = await form(req, 32 * 1024);
      const chk = checkProfile((k) => f.get(k));
      if (!chk.ok) {
        const draft = {
          headline: f.get("headline") ?? "", summary: f.get("summary") ?? "", city: f.get("city") ?? "", state: f.get("state") ?? "",
          skillsText: f.get("skills") ?? "", certsText: f.get("certs") ?? "",
        };
        return view("My profile", profileHtml(await loadProfile(sql, user.id), mfa, chk.error, "", draft), 400);
      }
      await saveProfile(sql, user.id, user.name, chk.value);
      return redirect("/account/profile?saved=1");
    }

    case "resume_upload": {
      const len = Number(req.headers.get("content-length") ?? "0");
      if (!len || len > UPLOAD_MAX_BODY) return back(`Resumes can be ${uploadMaxLabel()} at most.`, "", 413);
      if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return back("Please use the upload form.", "", 400);
      if (await kit.limited(seekerUploadRules(kit.hashKey("seeker", user.id)))) return back("Too many uploads. Please try again later.", "", 429);
      let fd: FormData;
      try {
        fd = await req.formData();
      } catch {
        return back("We couldn't read that upload. Please try again.", "", 400);
      }
      const file = fd.get("resume");
      if (!file || typeof file === "string") return back("Choose a file to upload.", "", 400);
      const bytes = Buffer.from(await file.arrayBuffer());
      const r = await uploadResume(sql, user.id, user.name, file.name, bytes);
      if (!r.ok) return back(r.error, "", r.status ?? 400);
      if (r.status === "infected") return back("That file failed the virus scan and was removed.", "", 400);
      return redirect("/account/profile?uploaded=1");
    }

    case "resume_delete": {
      const f = await form(req);
      const id = Number(f.get("id"));
      if (Number.isInteger(id) && id > 0) await deleteResume(sql, user.id, id);
      return redirect("/account/profile?removed=1");
    }

    case "resume_file": {
      const r = await readOwnResume(sql, user.id, route.id);
      if (!r) return view("Not found", `<h1>Not found</h1><p><a href="/account/profile">Back to my profile</a></p>`, 404);
      return new Response(new Uint8Array(r.bytes), {
        headers: {
          "content-type": r.mime,
          "content-disposition": `attachment; filename="${r.filename.replace(/["\\\r\n]/g, "_")}"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    }

    case "export": {
      if (await kit.limited(seekerExportRules(kit.hashKey("seeker", user.id)))) return view("Slow down", `<h1>Too many downloads</h1><p>Please try again later.</p>`, 429);
      const data = await exportSeekerData(sql, user.id);
      return new Response(JSON.stringify(data, null, 2), {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="${exportFilename(new Date())}"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }

    case "profile_delete": {
      const warn = `<h1>Delete my profile and resumes</h1><p>This removes your profile, skills, certifications and every resume file. Employers can no longer find you. Your account stays so you can start over; to remove it too, use <a href="/account/delete">Delete my account</a>.</p>`;
      if (!post) return view("Delete my profile", `${warn}<form method="post" action="/account/profile/delete" class="card"><label class="check"><input type="checkbox" name="confirm" value="yes" required> <span>Yes, delete my profile and resumes</span></label><button type="submit">Delete profile</button></form>`);
      const f = await form(req);
      if (f.get("confirm") !== "yes") return view("Delete my profile", warn, 400);
      await deleteProfileData(sql, user.id);
      return redirect("/account?profile=deleted");
    }
  }
  return view("Not found", `<h1>Not found</h1>`, 404);
}

/* ---------- contact inbox (talent requests) ---------- */

async function handleInbox(
  req: Request,
  url: URL,
  route: SeekerRoute,
  kit: CareersKit,
  user: { id: string; name: string; email: string },
  view: (title: string, body: string, status?: number) => Response,
): Promise<Response> {
  const sql = await getSql();
  if (!(await contactTablesReady(sql))) {
    return view("Coming soon", `<h1>Inbox is coming soon</h1><p><a href="/account">Back to my account</a></p>`, 503);
  }
  const post = req.method.toUpperCase() === "POST";

  if (route.kind === "inbox") {
    const items = await listSeekerInbox(sql, user.id);
    const rows = items.length
      ? `<ul>${items.map((i) => `<li><a href="/account/inbox/${i.id}"><strong>${esc(i.company)}</strong> — ${esc(i.roleTitle)}</a>
<span class="meta">${esc(i.status)}${i.canDecide ? " · action needed" : ""} · ${esc(i.payLabel)}</span></li>`).join("")}</ul>`
      : `<p class="meta">No contact requests yet. When an employer reaches out from CROK Recruit, it shows up here.</p>`;
    return view("Inbox", `<h1>Inbox</h1>${rows}<p><a href="/account">Back to my account</a></p>`);
  }

  if (route.kind !== "inbox_item") return view("Not found", `<h1>Not found</h1>`, 404);

  const detail = await getSeekerRequest(sql, user.id, route.id);
  if (!detail) return view("Not found", `<h1>Not found</h1><p><a href="/account/inbox">Back to inbox</a></p>`, 404);

  if (post) {
    const f = await form(req);
    const action = (f.get("action") ?? "").trim();
    if (action === "accept") {
      const r = await decideSeekerRequest(sql, user.id, route.id, "accept", {
        name: f.get("share_name") === "yes",
        email: f.get("share_email") === "yes",
      });
      if (!r.ok) return view("Contact request", inboxDetailHtml(detail, r.error), 400);
      return redirect(`/account/inbox/${route.id}?ok=accepted`);
    }
    if (action === "decline") {
      const r = await decideSeekerRequest(sql, user.id, route.id, "decline", { name: false, email: false });
      if (!r.ok) return view("Contact request", inboxDetailHtml(detail, r.error), 400);
      return redirect(`/account/inbox/${route.id}?ok=declined`);
    }
    if (action === "block") {
      const r = await blockCompany(sql, user.id, route.id);
      if (!r.ok) return view("Contact request", inboxDetailHtml(detail, r.error), 400);
      return redirect("/account/inbox?ok=blocked");
    }
    if (action === "reply") {
      const r = await seekerReply(sql, user.id, route.id, f.get("body") ?? "");
      const fresh = (await getSeekerRequest(sql, user.id, route.id)) ?? detail;
      if (!r.ok) return view("Contact request", inboxDetailHtml(fresh, r.error), 400);
      return redirect(`/account/inbox/${route.id}?ok=sent`);
    }
    return view("Contact request", inboxDetailHtml(detail, "Unknown action."), 400);
  }

  const info = url.searchParams.get("ok") === "accepted"
    ? "You accepted. Your name and email are shared with this company only."
    : url.searchParams.get("ok") === "declined"
      ? "You declined this request."
      : url.searchParams.get("ok") === "sent"
        ? "Message sent."
        : "";
  return view("Contact request", inboxDetailHtml(detail, "", info));
}

function inboxDetailHtml(
  d: NonNullable<Awaited<ReturnType<typeof getSeekerRequest>>>,
  error = "",
  info = "",
): string {
  const msgs = d.messages.length
    ? `<div class="card"><h2>Conversation</h2>${d.messages.map((m) => `<p><strong>${m.fromSide === "seeker" ? "You" : esc(d.company)}</strong> <span class="meta">${esc(m.createdAt.slice(0, 16))}</span><br>${esc(m.body)}</p>`).join("")}</div>`
    : "";
  let actions = "";
  if (d.canDecide) {
    actions = `<div class="card"><h2>Respond</h2>
<form method="post" action="/account/inbox/${d.id}">
<input type="hidden" name="action" value="accept">
<label class="check"><input type="checkbox" name="share_name" value="yes" checked required> <span>Share my name with ${esc(d.company)}</span></label>
<label class="check"><input type="checkbox" name="share_email" value="yes" checked required> <span>Share my email with ${esc(d.company)} (stays private from other employers)</span></label>
<button type="submit">Accept</button>
</form>
<form method="post" action="/account/inbox/${d.id}" style="margin-top:12px">
<input type="hidden" name="action" value="decline">
<button type="submit">Decline</button>
</form>
<form method="post" action="/account/inbox/${d.id}" style="margin-top:12px">
<input type="hidden" name="action" value="block">
<button type="submit">Block this company</button>
</form>
<p class="meta">Blocking stops future requests from this company. Pending ones are declined.</p></div>`;
  } else if (d.status === "accepted") {
    actions = `<div class="card"><h2>Reply</h2>
<form method="post" action="/account/inbox/${d.id}">
<input type="hidden" name="action" value="reply">
<label for="body">Message</label><textarea id="body" name="body" rows="4" maxlength="4000" required></textarea>
<button type="submit">Send</button>
</form>
<p class="meta">Replies go through CROK Careers. Your email stays hidden unless you already shared it.</p>
<form method="post" action="/account/inbox/${d.id}" style="margin-top:12px">
<input type="hidden" name="action" value="block">
<button type="submit">Block this company</button>
</form></div>`;
  } else {
    actions = `<p class="meta">Status: ${esc(d.status)}. No further action needed.</p>
<form method="post" action="/account/inbox/${d.id}"><input type="hidden" name="action" value="block"><button type="submit">Block this company</button></form>`;
  }
  return `<h1>${esc(d.company)}</h1>
${info ? `<p>${esc(info)}</p>` : ""}${error ? errLine(error) : ""}
<div class="card">
<p><strong>${esc(d.roleTitle)}</strong></p>
<p class="meta">${d.location ? esc(d.location) + " · " : ""}${esc(d.payLabel)} · ${esc(d.status)}</p>
<p>${esc(d.message)}</p>
</div>
${msgs}
${actions}
<p><a href="/account/inbox">Back to inbox</a></p>`;
}
