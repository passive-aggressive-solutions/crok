import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CONTACT_LIMITS,
  canDecide,
  checkContactDraft,
  checkMessage,
  companyLabel,
  contactLimitReason,
  expiresAt,
  newRelayToken,
  payLabel,
  relayAddress,
  relayTokenHash,
} from "./talent-contact-core.ts";

describe("contact draft", () => {
  it("requires role, pay range and a real message", () => {
    const ok = checkContactDraft({
      roleTitle: "Journeyman electrician",
      location: "Austin, TX",
      payMin: 80000,
      payMax: 95000,
      payPeriod: "year",
      message: "We liked your conduit and industrial experience. Interested in a chat?",
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.value.roleTitle, "Journeyman electrician");
      assert.equal(ok.value.jobId, null);
    }
    assert.equal(checkContactDraft({ roleTitle: "", payMin: 1, payMax: 2, payPeriod: "year", message: "x".repeat(30) }).ok, false);
    assert.equal(checkContactDraft({ roleTitle: "Role", payMin: 10, payMax: 5, payPeriod: "year", message: "x".repeat(30) }).ok, false);
    assert.equal(checkContactDraft({ roleTitle: "Role", payMin: 1, payMax: 2, payPeriod: "moon", message: "x".repeat(30) }).ok, false);
    assert.equal(checkContactDraft({ roleTitle: "Role", payMin: 1, payMax: 2, payPeriod: "year", message: "hi" }).ok, false);
  });
  it("accepts a job id and hourly pay", () => {
    const ok = checkContactDraft({
      roleTitle: "Tech",
      payMin: 28,
      payMax: 34,
      payPeriod: "hour",
      message: "We have an opening on our service team next month.",
      jobId: 42,
    });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.value.jobId, 42);
  });
});

describe("limits + pay label", () => {
  it("caps requests and messages", () => {
    assert.equal(contactLimitReason("request", { requestsDay: 0, shopRequestsDay: 0, messagesHour: 0 }), null);
    assert.match(contactLimitReason("request", { requestsDay: CONTACT_LIMITS.requestsPerDay, shopRequestsDay: 0, messagesHour: 0 })!, /a day/);
    assert.match(contactLimitReason("request", { requestsDay: 0, shopRequestsDay: CONTACT_LIMITS.shopRequestsPerDay, messagesHour: 0 })!, /company/);
    assert.match(contactLimitReason("message", { requestsDay: 0, shopRequestsDay: 0, messagesHour: CONTACT_LIMITS.messagesPerHour })!, /an hour/);
  });
  it("formats pay and expiry", () => {
    assert.match(payLabel(80000, 95000, "year"), /80,000.*95,000.*year/);
    assert.match(payLabel(30, 30, "hour"), /\$30.*hour/);
    const e = expiresAt(new Date("2026-10-15T12:00:00Z"), 14);
    assert.equal(e.toISOString().slice(0, 10), "2026-10-29");
  });
});

describe("relay + decide", () => {
  it("builds reply+ tokens and company labels", () => {
    const t = newRelayToken();
    assert.match(t, /^[A-Za-z0-9_-]{30,}$/);
    assert.equal(relayAddress(t), `reply+${t}@careers.crok.us.com`);
    assert.equal(relayTokenHash(t).length, 64);
    assert.equal(companyLabel("Acme Electric"), "Acme Electric");
    assert.equal(companyLabel("  "), "A hiring team");
  });
  it("only pending unexpired requests can be decided", () => {
    assert.equal(canDecide("pending", "2099-01-01T00:00:00Z", new Date("2026-10-15")), true);
    assert.equal(canDecide("pending", "2020-01-01T00:00:00Z", new Date("2026-10-15")), false);
    assert.equal(canDecide("accepted", "2099-01-01T00:00:00Z"), false);
  });
  it("rejects empty messages", () => {
    assert.equal(checkMessage("Hello there").ok, true);
    assert.equal(checkMessage("").ok, false);
  });
});
