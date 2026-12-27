import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canManageCandidates, canOpenFile, canScore, canSeeNotes, fileOpenBlock, hiddenScorecardCount, purgeAfter, safeFilename,
  sniffResume, validateCandidate, validateMove, validateResume, validateScorecard, visibleScorecards, RESUME_MAX_BYTES,
  type Scorecard,
} from "./recruit-ats-core.ts";

const card = (id: number, employeeId: number, submitted: boolean): Scorecard => ({
  id, employeeId, authorName: `p${employeeId}`, rating: 3, recommendation: "yes", notes: "", submittedAt: submitted ? "2026-10-14" : null,
});

test("interviewer sees only their own card until they submit", () => {
  const cards = [card(1, 10, false), card(2, 11, true), card(3, 12, false)];
  assert.deepEqual(visibleScorecards("interviewer", 10, cards).map((c) => c.id), [1]);
  assert.equal(hiddenScorecardCount("interviewer", 10, cards), 1);
});

test("after submitting, interviewer sees other submitted cards but never drafts", () => {
  const cards = [card(1, 10, true), card(2, 11, true), card(3, 12, false)];
  assert.deepEqual(visibleScorecards("interviewer", 10, cards).map((c) => c.id), [1, 2]);
});

test("interviewer with no card sees nothing", () => {
  assert.deepEqual(visibleScorecards("interviewer", 10, [card(2, 11, true)]), []);
  assert.deepEqual(visibleScorecards(null, 10, [card(2, 11, true)]), []);
});

test("admins and managers see submitted cards, but not if they have an unsubmitted card of their own", () => {
  const cards = [card(2, 11, true), card(3, 12, false)];
  assert.deepEqual(visibleScorecards("admin", 1, cards).map((c) => c.id), [2]);
  assert.deepEqual(visibleScorecards("manager", 12, cards).map((c) => c.id), [3]);
});

test("submitted card is final", () => {
  assert.ok(canScore("interviewer", 10, card(1, 10, true)));
  assert.equal(canScore("interviewer", 10, card(1, 10, false)), null);
  assert.ok(canScore("interviewer", 0, undefined));
});

test("notes and candidate management are hiring-team only", () => {
  assert.equal(canSeeNotes("interviewer"), false);
  assert.equal(canSeeNotes("manager"), true);
  assert.equal(canManageCandidates("interviewer", true), false);
  assert.equal(canManageCandidates("manager", false), false);
  assert.equal(canManageCandidates("admin", true), true);
});

test("scorecard validation", () => {
  assert.ok(validateScorecard({ rating: 5, recommendation: "yes", notes: "", submit: false }));
  assert.ok(validateScorecard({ rating: null, recommendation: "", notes: "", submit: true }));
  assert.equal(validateScorecard({ rating: null, recommendation: "", notes: "", submit: false }), null);
  assert.equal(validateScorecard({ rating: 4, recommendation: "strong_yes", notes: "x", submit: true }), null);
  assert.ok(validateScorecard({ rating: 4, recommendation: "maybe", notes: "", submit: false }));
});

test("candidate and move validation", () => {
  assert.ok(validateCandidate({ name: " " }));
  assert.ok(validateCandidate({ name: "A", email: "nope" }));
  assert.equal(validateCandidate({ name: "A", email: "a@b.co", source: "referral" }), null);
  assert.ok(validateMove("rejected", ""));
  assert.equal(validateMove("rejected", "No license"), null);
  assert.equal(validateMove("active", ""), null);
  assert.ok(validateMove(undefined, ""));
});

test("rejected candidates purge after 2 years", () => {
  assert.equal(purgeAfter(new Date("2026-10-14T12:00:00Z")), "2028-10-13");
});

test("resume type is checked by content, not just name", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7");
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
  assert.equal(sniffResume("cv.PDF", pdf), "pdf");
  assert.equal(sniffResume("cv.docx", zip), "docx");
  assert.equal(sniffResume("cv.pdf", zip), null);
  assert.equal(sniffResume("cv.exe", pdf), null);
  assert.equal(sniffResume("cv.doc", zip), null);
  assert.ok("error" in validateResume("cv.pdf", RESUME_MAX_BYTES + 1, pdf));
  assert.ok("error" in validateResume("cv.pdf", 0, pdf));
  assert.deepEqual(validateResume("cv.pdf", 100, pdf), { kind: "pdf" });
});

test("file names are made safe and infected files never open", () => {
  assert.equal(safeFilename("../../etc/pa<ss>wd.pdf"), "pa_ss_wd.pdf");
  assert.equal(canOpenFile("infected"), false);
  assert.equal(canOpenFile("pending"), false);
  assert.equal(canOpenFile("error"), false);
  assert.equal(canOpenFile("clean"), true);
  assert.match(fileOpenBlock("pending") ?? "", /not scanned yet/);
  assert.match(fileOpenBlock("error") ?? "", /did not finish cleanly/);
  assert.match(fileOpenBlock("infected") ?? "", /failed the virus scan/);
  assert.equal(fileOpenBlock("clean"), null);
});
