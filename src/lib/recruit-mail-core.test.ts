import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIcs, canMailCandidates, chosenSlot, cleanSubject, pickTokenOk, templateDefaults, validateMail, validateSlots } from "./recruit-mail-core.ts";
import { careersRoute, methodAllowed } from "./careers-core.ts";

const NOW = Date.parse("2026-10-14T12:00:00Z");

test("only Recruit Admins and the job's Hiring Manager can email or schedule", () => {
  assert.equal(canMailCandidates("admin", false), true);
  assert.equal(canMailCandidates("manager", true), true);
  assert.equal(canMailCandidates("manager", false), false);
  assert.equal(canMailCandidates("interviewer", true), false);
  assert.equal(canMailCandidates(null, true), false);
});

test("templates fill in the candidate, job and sender", () => {
  const v = { candidateName: "Ada Lovelace", jobTitle: "Welder", companyName: "Acme", senderName: "Doug" };
  for (const t of ["invite", "reject", "general"] as const) {
    const d = templateDefaults(t, v);
    assert.match(d.body, /^Hi Ada,/);
    assert.match(d.body, /Doug\nAcme$/);
    assert.ok(d.subject.length > 0);
  }
  assert.match(templateDefaults("reject", v).body, /not to move forward/);
});

test("subjects can't carry header injection and mail is validated", () => {
  assert.equal(cleanSubject("Hi\r\nBcc: x@y.z"), "Hi Bcc: x@y.z");
  assert.equal(validateMail({ to: "a@b.co", subject: "s", body: "b" }), null);
  assert.match(validateMail({ to: "nope", subject: "s", body: "b" })!, /email/);
  assert.match(validateMail({ to: "a@b.co", subject: " ", body: "b" })!, /subject/);
  assert.match(validateMail({ to: "a@b.co", subject: "s", body: "  " })!, /message/);
});

test("slots: future, at most 5, deduped and sorted", () => {
  const ok = validateSlots({ slots: ["2026-10-20T15:00:00Z", "2026-10-16T15:00:00Z", "2026-10-16T15:00:00.000Z"], durationMin: 60, location: "" }, NOW);
  assert.deepEqual(ok, { slots: ["2026-10-16T15:00:00.000Z", "2026-10-20T15:00:00.000Z"] });
  assert.ok("error" in validateSlots({ slots: ["2026-10-13T15:00:00Z"], durationMin: 60, location: "" }, NOW));
  assert.ok("error" in validateSlots({ slots: [], durationMin: 60, location: "" }, NOW));
  assert.ok("error" in validateSlots({ slots: ["junk"], durationMin: 60, location: "" }, NOW));
  assert.ok("error" in validateSlots({ slots: ["2026-10-16T15:00:00Z"], durationMin: 5, location: "" }, NOW));
  const six = Array.from({ length: 6 }, (_, n) => `2026-10-${16 + n}T15:00:00Z`);
  assert.ok("error" in validateSlots({ slots: six, durationMin: 60, location: "" }, NOW));
});

test("candidate can only pick an offered slot; token shape is strict", () => {
  const offered = ["2026-10-16T15:00:00.000Z"];
  assert.equal(chosenSlot(offered, "2026-10-16T15:00:00Z"), offered[0]);
  assert.equal(chosenSlot(offered, "2026-10-17T15:00:00Z"), null);
  assert.equal(chosenSlot(offered, "x"), null);
  assert.equal(pickTokenOk("a".repeat(43)), true);
  assert.equal(pickTokenOk("a".repeat(43) + "'"), false);
  assert.equal(pickTokenOk(null), false);
});

test("the careers host answers /interview and only GET/POST", () => {
  assert.deepEqual(careersRoute("/interview"), { kind: "interview" });
  assert.equal(methodAllowed({ kind: "interview" }, "POST"), true);
  assert.equal(methodAllowed({ kind: "interview" }, "PUT"), false);
});

test("ics invite is a valid REQUEST and escapes text; cancel uses CANCEL", () => {
  const base = {
    uid: "u1@crok.us.com", sequence: 0, startIso: "2026-10-16T15:00:00.000Z", durationMin: 45, summary: "Interview: Welder, nights",
    description: "Line1\nLine2; ok", location: "Shop, Bay 2", organizerEmail: "careers@crok.us.com", organizerName: "Acme",
    attendees: [{ name: "Ada", email: "ada@example.com" }], nowMs: NOW,
  };
  const ics = buildIcs(base);
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /METHOD:REQUEST\r\n/);
  assert.match(ics, /DTSTART:20261016T150000Z\r\n/);
  assert.match(ics, /DTEND:20261016T154500Z\r\n/);
  assert.match(ics, /SUMMARY:Interview: Welder\\, nights/);
  assert.match(ics, /DESCRIPTION:Line1\\nLine2\\; ok/);
  assert.match(ics, /ATTENDEE;CN=Ada;ROLE=REQ-PARTICIPANT:mailto:ada@example.com/);
  assert.ok(ics.split("\r\n").every((l) => l.length <= 75));
  const c = buildIcs({ ...base, cancelled: true, sequence: 1 });
  assert.match(c, /METHOD:CANCEL/);
  assert.match(c, /STATUS:CANCELLED/);
});
