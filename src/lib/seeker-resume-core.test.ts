import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { homeHtml } from "./careers-core.ts";
import { resumeCta } from "./job-feed-html.ts";
import type { SeekerRoute } from "./seeker/seeker-core.ts";
import {
  SEEKER_RESUME_MODULE_ID,
  acceptFromInstalled,
  canSetSeekerResumeIntake,
  comingSoonControl,
  footerResume,
  postResumeControl,
  publicApplyDecision,
  readAcceptSeekerResumes,
  seekerIntakeStatus,
  type IntakeCaller,
} from "./seeker-resume-core.ts";

const CALLERS: IntakeCaller[] = ["signed_out", "seeker", "staff"];
const CLOSED: SeekerRoute["kind"][] = ["signup", "verify_sent", "mfa_setup", "profile", "resume_upload", "inbox", "inbox_item"];
const OPEN: SeekerRoute["kind"][] = [
  "signin", "signout", "mfa_verify", "forgot", "reset", "auth_api", "account_home",
  "export", "delete", "profile_delete", "resume_delete", "resume_file",
];

test("the resume button stays visible, disabled, with no signup link", () => {
  const off = postResumeControl(false);
  assert.match(off, /Post your resume/);
  assert.match(off, /Coming soon/);
  assert.match(off, /aria-disabled="true"/);
  assert.match(off, /disabled/);
  assert.doesNotMatch(off, /href/);
  assert.match(postResumeControl(true), /href="\/account\/signup"/);
  const card = resumeCta(false);
  assert.match(card, /Coming soon/);
  assert.doesNotMatch(card, /href="\/account\/signup"/);
  assert.match(resumeCta(true), /href="\/account\/signup"/);
  assert.doesNotMatch(footerResume(false), /href/);
  assert.match(footerResume(true), /href="\/"/);
  const create = comingSoonControl("Create an account");
  assert.match(create, /Coming soon/);
  assert.doesNotMatch(create, /signup/);
});

test("careers home keeps a sign-in link and does not link signup while intake is off", () => {
  const off = homeHtml({ seekers: true, jobs: true, jobCount: 3 });
  assert.match(off, /Coming soon/);
  assert.match(off, /aria-disabled="true"/);
  assert.doesNotMatch(off, /href="\/account\/signup"/);
  assert.match(off, /href="\/account\/signin"/);
  assert.match(off, /href="\/jobs"/);
  const live = homeHtml({ seekers: true, jobs: true, jobCount: 1, acceptResumes: true });
  assert.match(live, /href="\/account\/signup"/);
  assert.doesNotMatch(homeHtml({ seekers: false, jobs: false, jobCount: 0 }), /href="\/jobs"|signup/);
});

test("signup and upload are blocked for signed-out, seeker, and non-admin staff", () => {
  for (const caller of CALLERS) {
    for (const kind of CLOSED) {
      const get = seekerIntakeStatus({ accept: false, kind, method: "GET", caller });
      const post = seekerIntakeStatus({ accept: false, kind, method: "POST", caller });
      assert.equal(get, 404, `${caller} GET ${kind}`);
      assert.equal(post, 403, `${caller} POST ${kind}`);
      assert.equal(seekerIntakeStatus({ accept: true, kind, method: "POST", caller }), null);
    }
    for (const kind of OPEN) {
      assert.equal(seekerIntakeStatus({ accept: false, kind, method: "POST", caller }), null, `${caller} ${kind}`);
    }
  }
});

test("only an owner or admin can flip the setting, and a missing row is off", () => {
  assert.equal(canSetSeekerResumeIntake(false), false);
  assert.equal(canSetSeekerResumeIntake(true), true);
  assert.equal(acceptFromInstalled(undefined), false);
  assert.equal(acceptFromInstalled(false), false);
  assert.equal(acceptFromInstalled("f"), false);
  assert.equal(acceptFromInstalled(true), true);
  assert.equal(acceptFromInstalled("t"), true);
});

test("public apply is closed with the switch, and refused without a scanner even when the switch is on", () => {
  assert.deepEqual(publicApplyDecision({ accept: false, scanReady: true }), { ok: false, status: 403 });
  assert.deepEqual(publicApplyDecision({ accept: false, scanReady: false }), { ok: false, status: 403 });
  assert.deepEqual(publicApplyDecision({ accept: true, scanReady: false }), { ok: false, status: 503 });
  assert.deepEqual(publicApplyDecision({ accept: true, scanReady: true }), { ok: true });
});

test("the switch is owner/admin only, and a seeker upload is refused before it is stored", () => {
  const server = readFileSync(new URL("./seeker-resume.ts", import.meta.url), "utf8");
  assert.match(server, /canSetSeekerResumeIntake/);
  assert.match(server, /noteChange/);
  assert.match(server, /Only an owner or admin can change job-seeker resumes/);
  const upload = readFileSync(new URL("./seeker/profile.server.ts", import.meta.url), "utf8");
  const body = upload.slice(upload.indexOf("export async function uploadResume"));
  const scanAt = body.indexOf("if (!scannerConfigured())");
  const putAt = body.indexOf("putModuleFile");
  assert.ok(scanAt >= 0 && putAt > scanAt);
  const desk = readFileSync(new URL("../components/recruit-desk.tsx", import.meta.url), "utf8");
  assert.match(desk, /tab === "jobs" && v\.feedAdmin \? <SeekerResumeSwitch/);
  assert.doesNotMatch(desk, /\{v\.feedAdmin \? <SeekerResumeSwitch/);
  const ats = readFileSync(new URL("./recruit-ats.ts", import.meta.url), "utf8");
  const staff = ats.slice(ats.indexOf("export const uploadResume"));
  assert.doesNotMatch(staff, /seeker-resume|publicApplyDecision/);
});

test("the setting reads off until an owner turns the row on", async () => {
  assert.equal(await readAcceptSeekerResumes({ query: async () => { throw new Error("no table"); } }), false);
  let row: { installed: unknown } | null = null;
  const sql = {
    query: async (text: string, params?: unknown[]) => {
      if (text.startsWith("select")) return row ? [row] : [];
      if (!String(params?.[0]).includes(SEEKER_RESUME_MODULE_ID) && params?.[0] !== SEEKER_RESUME_MODULE_ID) return [];
      row = { installed: params?.[1] };
      return [];
    },
  };
  assert.equal(await readAcceptSeekerResumes(sql), false);
  await sql.query(`insert into company_module (module_id, installed, ready) values ($1, $2, false)`, [SEEKER_RESUME_MODULE_ID, false]);
  assert.equal(await readAcceptSeekerResumes(sql), false);
  await sql.query(`insert into company_module (module_id, installed, ready) values ($1, $2, false)`, [SEEKER_RESUME_MODULE_ID, true]);
  assert.equal(await readAcceptSeekerResumes(sql), true);
});
