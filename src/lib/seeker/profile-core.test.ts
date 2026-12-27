import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSearchText,
  checkProfile,
  certsToText,
  docxXmlToText,
  expiresFrom,
  expiryAction,
  findPii,
  parseCerts,
  parseSkills,
  redactPii,
  searchable,
  skillsToText,
} from "./profile-core.ts";
import { seekerMethodAllowed, seekerRoute } from "./seeker-core.ts";

const form = (o: Record<string, string>) => (k: string) => o[k];

test("profile defaults to anonymous and validates basics", () => {
  const r = checkProfile(form({ headline: "Journeyman electrician", state: "nc", years: "8" }));
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.value.visibility, "anonymous");
    assert.equal(r.value.state, "NC");
    assert.equal(r.value.yearsExperience, 8);
  }
  assert.equal(checkProfile(form({ headline: "" })).ok, false);
  assert.equal(checkProfile(form({ headline: "x", state: "ZZ" })).ok, false);
  assert.equal(checkProfile(form({ headline: "x", years: "99" })).ok, false);
  assert.equal(checkProfile(form({ headline: "x", visibility: "public" })).ok, false);
});

test("profile text may not carry contact details", () => {
  const r = checkProfile(form({ headline: "Electrician", summary: "Call me 919-555-1212" }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /phone number/);
  assert.equal(checkProfile(form({ headline: "Plumber, email me@x.com" })).ok, false);
});

test("skills parse with years and dedupe", () => {
  const s = parseSkills("Conduit bending: 5\nPLC (3), conduit bending, Blueprint reading");
  assert.deepEqual(s, [
    { name: "Conduit bending", years: 5 },
    { name: "PLC", years: 3 },
    { name: "Blueprint reading", years: null },
  ]);
  assert.deepEqual(parseSkills(skillsToText(s)), s);
});

test("certs parse name | issuer | date and drop bad dates", () => {
  const c = parseCerts("OSHA 30 | OSHA | 2028-01-31\nNC Electrical License | NCBEEC\nCDL | | soon");
  assert.deepEqual(c, [
    { name: "OSHA 30", issuer: "OSHA", expiresOn: "2028-01-31" },
    { name: "NC Electrical License", issuer: "NCBEEC", expiresOn: null },
    { name: "CDL", issuer: "", expiresOn: null },
  ]);
  assert.equal(certsToText(c).split("\n")[2], "CDL");
});

test("redaction removes contact details and the person's name", () => {
  const raw = "Jane Q. Doe\n123 Main Street, Apt 4, Raleigh NC 27601-1234\njane.doe@example.com | (919) 555-1212 | linkedin.com/in/janedoe\nSSN 123-45-6789\nDOB: 01/02/1990\nForeman, 10 years";
  const out = redactPii(raw, "Jane Doe");
  for (const bad of ["Jane", "Doe", "Main Street", "example.com", "555-1212", "linkedin", "6789", "1990"]) assert.ok(!out.includes(bad), `${bad} leaked: ${out}`);
  assert.match(out, /Foreman, 10 years/);
  assert.match(out, /\[email\]/);
  assert.equal(findPii("Foreman, 10 years, OSHA 30"), null);
});

test("search text never includes name or contacts", () => {
  const t = buildSearchText({ headline: "Electrician", summary: "", city: "Raleigh", state: "NC", skills: [{ name: "PLC", years: 3 }], certs: [] }, "Bob Smith bob@x.com", "Bob Smith");
  assert.ok(!/Bob|Smith|bob@/.test(t));
  assert.match(t, /PLC/);
});

test("docx xml to text", () => {
  const xml = `<w:document><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:br/><w:t>two</w:t></w:r></w:p></w:body></w:document>`;
  assert.equal(docxXmlToText(xml), "Hello & welcome\nLine\ntwo");
});

test("searchable needs MFA, non-hidden, not expired", () => {
  const now = new Date("2026-10-15T00:00:00Z");
  const later = new Date("2027-01-01T00:00:00Z");
  assert.equal(searchable({ visibility: "anonymous", mfa: true, expiresAt: later, now }), true);
  assert.equal(searchable({ visibility: "anonymous", mfa: false, expiresAt: later, now }), false);
  assert.equal(searchable({ visibility: "hidden", mfa: true, expiresAt: later, now }), false);
  assert.equal(searchable({ visibility: "named", mfa: true, expiresAt: now, now }), false);
});

test("idle expiry: 12 months, warn 30 days before, purge 30 days after", () => {
  const start = new Date("2026-01-15T00:00:00Z");
  const exp = expiresFrom(start);
  assert.equal(exp.toISOString().slice(0, 10), "2027-01-15");
  const d = (s: string) => new Date(s);
  assert.equal(expiryAction({ expiresAt: exp, warnedAt: null, visibility: "anonymous" }, d("2026-11-01")), "none");
  assert.equal(expiryAction({ expiresAt: exp, warnedAt: null, visibility: "anonymous" }, d("2026-12-20")), "warn");
  assert.equal(expiryAction({ expiresAt: exp, warnedAt: d("2026-12-20"), visibility: "anonymous" }, d("2026-12-21")), "none");
  assert.equal(expiryAction({ expiresAt: exp, warnedAt: d("2026-12-20"), visibility: "anonymous" }, d("2027-01-16")), "hide");
  assert.equal(expiryAction({ expiresAt: exp, warnedAt: d("2026-12-20"), visibility: "hidden" }, d("2027-01-20")), "none");
  assert.equal(expiryAction({ expiresAt: exp, warnedAt: d("2026-12-20"), visibility: "hidden" }, d("2027-02-15")), "purge");
});

test("profile routes and methods", () => {
  assert.deepEqual(seekerRoute("/account/profile"), { kind: "profile" });
  assert.deepEqual(seekerRoute("/account/resume/42"), { kind: "resume_file", id: 42 });
  assert.equal(seekerRoute("/account/resume/abc"), null);
  assert.equal(seekerMethodAllowed({ kind: "resume_upload" }, "GET"), false);
  assert.equal(seekerMethodAllowed({ kind: "resume_upload" }, "POST"), true);
  assert.equal(seekerMethodAllowed({ kind: "export" }, "POST"), false);
  assert.equal(seekerMethodAllowed({ kind: "resume_file", id: 1 }, "GET"), true);
});
