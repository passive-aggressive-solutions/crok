import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STAGES, canCreateJob, canEditJob, canManageStages, canMoveStatus, canSeeJob,
  recruitRole, redactForRole, validateJob, validateStages,
} from "./recruit-core.ts";

const actor = (lvl: string, over: Partial<{ isOwner: boolean; isDeveloper: boolean; employeeId: number }> = {}) => ({
  isOwner: false, isDeveloper: false, employeeId: 7, access: { recruit: lvl }, ...over,
});
const job = { ownerEmployeeId: 7, interviewerIds: [9] };

describe("recruit roles", () => {
  it("maps access levels to roles; nobody else gets in", () => {
    assert.equal(recruitRole(actor("admin")), "admin");
    assert.equal(recruitRole(actor("edit")), "manager");
    assert.equal(recruitRole(actor("view")), "interviewer");
    assert.equal(recruitRole(actor("none")), null);
    assert.equal(recruitRole({ ...actor("none"), access: {} }), null);
    assert.equal(recruitRole(actor("none", { isOwner: true })), "admin");
    assert.equal(recruitRole(actor("none", { isDeveloper: true })), "admin");
  });
  it("admin sees all, manager own jobs, interviewer assigned only", () => {
    assert.equal(canSeeJob("admin", 1, job), true);
    assert.equal(canSeeJob("manager", 7, job), true);
    assert.equal(canSeeJob("manager", 8, job), false);
    assert.equal(canSeeJob("interviewer", 9, job), true);
    assert.equal(canSeeJob("interviewer", 7, job), false);
    assert.equal(canSeeJob(null, 7, job), false);
    assert.equal(canSeeJob("manager", 0, { ownerEmployeeId: 0, interviewerIds: [] }), false);
  });
  it("only admins and owning managers edit; interviewers never", () => {
    assert.equal(canEditJob("admin", 1, job), true);
    assert.equal(canEditJob("manager", 7, job), true);
    assert.equal(canEditJob("manager", 8, job), false);
    assert.equal(canEditJob("interviewer", 9, job), false);
    assert.equal(canCreateJob("manager"), true);
    assert.equal(canCreateJob("interviewer"), false);
    assert.equal(canManageStages("admin"), true);
    assert.equal(canManageStages("manager"), false);
  });
  it("interviewers don't see pay", () => {
    assert.deepEqual(redactForRole("interviewer", { payMin: 1, payMax: 2 }), { payMin: null, payMax: null });
    assert.deepEqual(redactForRole("manager", { payMin: 1, payMax: 2 }), { payMin: 1, payMax: 2 });
  });
});

describe("recruit jobs", () => {
  it("status moves draft -> open -> closed, and closed can reopen", () => {
    assert.ok(canMoveStatus("draft", "open"));
    assert.ok(canMoveStatus("open", "closed"));
    assert.ok(canMoveStatus("closed", "open"));
    assert.ok(!canMoveStatus("open", "draft"));
    assert.ok(!canMoveStatus("closed", "draft"));
  });
  it("validates input", () => {
    assert.equal(validateJob({ title: "Electrician" }), null);
    assert.match(validateJob({ title: " " })!, /title/);
    assert.match(validateJob({ title: "x", payMin: 10, payMax: 5 })!, /Pay from/);
    assert.match(validateJob({ title: "x", payMin: -1 })!, /zero/);
    assert.match(validateJob({ title: "x", employmentType: "gig" })!, /type/);
    assert.match(validateJob({ title: "x", closesAt: "10/1/26" })!, /YYYY/);
  });
});

describe("recruit stages", () => {
  it("defaults are valid and in the agreed order", () => {
    assert.equal(validateStages(DEFAULT_STAGES), null);
    assert.deepEqual(DEFAULT_STAGES.map((s) => s.name), ["Applied", "Screen", "Interview", "Offer", "Hired", "Rejected"]);
  });
  it("rejects duplicates, blanks and missing end stages", () => {
    assert.match(validateStages([...DEFAULT_STAGES, { name: "screen", kind: "active" }])!, /twice/);
    assert.match(validateStages([{ name: "", kind: "active" }, ...DEFAULT_STAGES])!, /name/);
    assert.match(validateStages(DEFAULT_STAGES.filter((s) => s.kind !== "hired"))!, /Hired/);
    assert.match(validateStages(DEFAULT_STAGES.filter((s) => s.kind !== "rejected"))!, /Rejected/);
  });
});
