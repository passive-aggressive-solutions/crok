import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canTalentSearch, cleanQuery, limitReason, refFromDigest, toCard, watermarkText, TALENT_LIMITS } from "./talent-core.ts";
import { redactPii } from "./seeker/profile-core.ts";

const zero = { viewsHour: 0, viewsDay: 0, shopViewsDay: 0, searchesHour: 0 };
const row = {
  ref: "AB12CD34", visibility: "anonymous", name: "Jane Doe", headline: "Electrician, call 555-123-4567", city: "Austin", state: "TX",
  remote: "onsite", years_experience: 8, availability: "now", willing_to_relocate: false, skills: ["Conduit"], certs: ["OSHA 30"],
  last_active_at: "2026-10-01T00:00:00Z",
};

describe("talent search permission", () => {
  it("admin always, manager when granted, interviewer never", () => {
    assert.equal(canTalentSearch("admin", false), true);
    assert.equal(canTalentSearch("manager", false), false);
    assert.equal(canTalentSearch("manager", true), true);
    assert.equal(canTalentSearch("interviewer", true), false);
    assert.equal(canTalentSearch(null, true), false);
  });
});

describe("rate limits", () => {
  it("blocks views over hour/day/company caps, repeat views free", () => {
    assert.equal(limitReason("view", zero), null);
    assert.match(limitReason("view", { ...zero, viewsHour: TALENT_LIMITS.viewsPerHour })!, /an hour/);
    assert.match(limitReason("view", { ...zero, viewsDay: TALENT_LIMITS.viewsPerDay })!, /a day/);
    assert.match(limitReason("view", { ...zero, shopViewsDay: TALENT_LIMITS.shopViewsPerDay })!, /company/);
    assert.equal(limitReason("view", { ...zero, viewsHour: 999 }, true), null);
    assert.match(limitReason("search", { ...zero, searchesHour: TALENT_LIMITS.searchesPerHour })!, /searches/);
  });
});

describe("cards", () => {
  it("anonymous cards never carry the name or contact details", () => {
    const c = toCard(row, redactPii);
    assert.equal(c.label, "Candidate AB12CD34");
    assert.equal(c.named, false);
    assert.doesNotMatch(JSON.stringify(c), /Jane|Doe|555/);
    assert.equal(c.activeMonth, "2026-10");
  });
  it("named cards show the name only", () => {
    const c = toCard({ ...row, visibility: "named" }, redactPii);
    assert.equal(c.label, "Jane Doe");
    assert.doesNotMatch(c.headline, /555/);
  });
});

describe("query + watermark", () => {
  it("cleans bad input", () => {
    const q = cleanQuery({ q: "  x\u0000y ", state: "zz9", remote: "moon", minYears: 99, availability: "not_looking", page: -3 });
    assert.deepEqual(q, { q: "x y", state: "", remote: "", minYears: 60, availability: "", page: 0 });
    assert.equal(cleanQuery({ state: "tx" }).state, "TX");
  });
  it("watermark names viewer, company, time and ref", () => {
    const w = watermarkText({ viewer: "Pat", company: "Acme", auditId: 42, at: new Date("2026-10-15T21:00:00Z") });
    assert.match(w, /Pat · Acme · 2026-10-15 21:00 UTC · ref 42/);
    assert.equal(refFromDigest("ab12cd34ef"), "AB12CD34");
  });
});
