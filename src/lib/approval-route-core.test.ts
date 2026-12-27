import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_BANDS } from "./estimate-signoff-core.ts";
import { DEFAULT_PURCHASE_LEVELS, DEFAULT_TIMESHEET_LEVELS } from "./approval-levels.ts";
import {
  approvalLinks,
  isApprovalCopy,
  mailBodies,
  routedApproverIds,
  type RoutePerson,
} from "./approval-route-core.ts";

const ann: RoutePerson = { userId: "ann", role: "estimator", roleLabel: "Estimator", isOwner: false, isDeveloper: false, active: true, email: "ann@example.com" };
const pam: RoutePerson = { userId: "pam", role: "custom", roleLabel: "Project Manager", isOwner: false, isDeveloper: false, active: true, email: "pam@example.com", isManager: true };
const ada: RoutePerson = { userId: "ada", role: "admin", roleLabel: "Admin", isOwner: false, isDeveloper: false, active: true, email: "ada@example.com" };
const doug: RoutePerson = { userId: "doug", role: "owner", roleLabel: "Owner", isOwner: true, isDeveloper: false, active: true, email: "doug@example.com" };
const buyer: RoutePerson = { userId: "buyer", role: "purchasing", roleLabel: "Purchasing", isOwner: false, isDeveloper: false, active: true, email: "buy@example.com" };
const labeledOwner: RoutePerson = { userId: "lee", role: "custom", roleLabel: "Owner", isOwner: false, isDeveloper: false, active: true, email: "lee@example.com" };
const inactive: RoutePerson = { userId: "old", role: "admin", roleLabel: "Admin", isOwner: false, isDeveloper: false, active: false, email: "old@example.com" };

const people = [ann, pam, ada, doug, buyer, labeledOwner, inactive];

describe("approval routing", () => {
  it("sends a timesheet to the supervisor and to owner and admin, not to a custom label that is not listed", () => {
    const ids = routedApproverIds({
      kind: "timesheet",
      people,
      subjectUserId: "ann",
      supervisorUserId: "pam",
      amount: 40,
      levels: DEFAULT_TIMESHEET_LEVELS,
      legacyLevels: true,
      bands: DEFAULT_BANDS,
      signoffOn: true,
    });
    assert.deepEqual(ids.sort(), ["ada", "doug", "pam"]);
  });

  it("does not route a timesheet to a supervisor who is not a manager", () => {
    const plain = { ...pam, userId: "fore", isManager: false, role: "foreman", roleLabel: "Foreman" };
    const ids = routedApproverIds({
      kind: "timesheet",
      people: [plain, ada, doug],
      subjectUserId: "ann",
      supervisorUserId: "fore",
      amount: 40,
      levels: DEFAULT_TIMESHEET_LEVELS,
      legacyLevels: true,
      bands: DEFAULT_BANDS,
      signoffOn: true,
    });
    assert.deepEqual(ids.sort(), ["ada", "doug"]);
  });

  it("routes PTO the same way as a timesheet", () => {
    const ids = routedApproverIds({
      kind: "pto",
      people,
      subjectUserId: "ann",
      supervisorUserId: "pam",
      amount: 16,
      levels: DEFAULT_TIMESHEET_LEVELS,
      legacyLevels: true,
      bands: DEFAULT_BANDS,
      signoffOn: true,
    });
    assert.deepEqual(ids.sort(), ["ada", "doug", "pam"]);
  });

  it("uses the role label on a custom purchase level and keeps Purchasing off it", () => {
    const ids = routedApproverIds({
      kind: "purchase",
      people,
      subjectUserId: "ann",
      pmUserId: "ada",
      amount: 500,
      levels: [{ from: 0, roles: ["project_manager"], supervisor: false, pm: false }],
      legacyLevels: false,
      bands: DEFAULT_BANDS,
      signoffOn: true,
    });
    assert.deepEqual(ids, ["pam"]);
    assert.equal(ids.includes("buyer"), false);
  });

  it("routes an estimate in the low band to the labeled project manager and the owner, not the author", () => {
    const ids = routedApproverIds({
      kind: "estimate",
      people,
      subjectUserId: "ann",
      authors: ["ann"],
      amount: 30000,
      levels: DEFAULT_PURCHASE_LEVELS,
      legacyLevels: true,
      bands: DEFAULT_BANDS,
      signoffOn: true,
    });
    assert.ok(ids.includes("pam"));
    assert.ok(ids.includes("doug"));
    assert.ok(ids.includes("lee"));
    assert.equal(ids.includes("ann"), false);
    assert.equal(ids.includes("inactive") || ids.includes("old"), false);
  });

  it("does not route an estimate under the first band", () => {
    const ids = routedApproverIds({
      kind: "estimate",
      people,
      subjectUserId: "ann",
      amount: 100,
      levels: DEFAULT_TIMESHEET_LEVELS,
      legacyLevels: true,
      bands: DEFAULT_BANDS,
      signoffOn: true,
    });
    assert.deepEqual(ids, []);
  });

  it("keeps the copy link read-only", () => {
    const links = approvalLinks({ kind: "estimate", id: 12 });
    assert.equal(links.href, "/approvals?tab=estimate");
    assert.match(links.copyHref, /copy=1/);
    assert.match(links.copyHref, /kind=estimate/);
    assert.match(links.copyHref, /id=12/);
    assert.equal(isApprovalCopy({ copy: "1" }), true);
    assert.equal(isApprovalCopy({ copy: "" }), false);
    const mail = mailBodies({ phase: "request", title: "E-1", detail: "Rev 2", href: links.href, copyHref: links.copyHref });
    assert.match(mail.copy.subject, /Test copy/);
    assert.match(mail.copy.text, /cannot approve/);
    assert.match(mail.original.text, /Open it: \/approvals\?tab=estimate/);
    assert.doesNotMatch(mail.copy.text, /Open it:/);
  });
});
