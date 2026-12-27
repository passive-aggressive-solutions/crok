import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { ensureMailTables, loadSettings, readSettingsRow, saveSettings, settingsContext, type Query, type Sealer } from "./settings-core.ts";
import { applyMailTables } from "./apply-mail-tables.ts";
import { normalizeRelay, relayDnsRecords, stalwartRelaySnippet } from "./relay.ts";
import { openSecret, sealSecret } from "./vault.server.ts";

const KEY = randomBytes(32).toString("base64");
const sealer: Sealer = { seal: (p, c) => sealSecret(p, KEY, c), open: (s, c) => openSecret(s, KEY, c) };
const deps = { sealer, hostedBase: "crok.us.com", newToken: () => "crok-verify=t" };
const admin = { shopId: "shopA", userId: "a1", isAdmin: true };
const crok = (relay: Record<string, unknown>) => ({ mode: "crok" as const, config: { domain: "lab.crok.us.com", quotaGb: 5, seats: 3, ...relay } });

describe("relay normalization", () => {
  it("fixes Brevo host/port and validates SES + VPS", () => {
    assert.deepEqual(normalizeRelay({ relay: "brevo", relayUser: "x@smtp-brevo.com", relayHost: "evil.example" }), {
      relay: "brevo",
      relayHost: "smtp-relay.brevo.com",
      relayPort: 587,
      relayUser: "x@smtp-brevo.com",
    });
    assert.equal(normalizeRelay({ relay: "ses", relayUser: "AKIA1", sesRegion: "us-east-2" }).relayHost, "email-smtp.us-east-2.amazonaws.com");
    assert.throws(() => normalizeRelay({ relay: "ses", relayUser: "AKIA1", sesRegion: "nope" }), /region/);
    assert.throws(() => normalizeRelay({ relay: "vps", relayUser: "u", relayHost: "relay.crok.us.com", relayPort: 25, vpsIp: "203.0.113.9" }), /port/);
    assert.throws(() => normalizeRelay({ relay: "vps", relayUser: "u", relayHost: "relay.crok.us.com" }), /IPv4/);
    assert.throws(() => normalizeRelay({ relay: "brevo" }), /login/);
    assert.throws(() => normalizeRelay({ relay: "sendgrid", relayUser: "u" }), /relay/);
  });
  it("DNS templates per relay, never the apex", () => {
    const b = relayDnsRecords("lab.crok.us.com", normalizeRelay({ relay: "brevo", relayUser: "u" }));
    assert.ok(b.some((r) => r.value === "v=spf1 include:spf.brevo.com ~all" && r.name === "lab.crok.us.com"));
    assert.ok(b.some((r) => r.name === "brevo1._domainkey.lab.crok.us.com"));
    const s = relayDnsRecords("lab.crok.us.com", normalizeRelay({ relay: "ses", relayUser: "u", sesRegion: "us-east-1" }));
    assert.equal(s.filter((r) => r.value.includes("dkim.amazonses.com")).length, 3);
    const v = relayDnsRecords("lab.crok.us.com", normalizeRelay({ relay: "vps", relayUser: "u", relayHost: "relay.crok.us.com", vpsIp: "203.0.113.9" }));
    assert.ok(v.some((r) => r.value === "v=spf1 ip4:203.0.113.9 ~all"));
    for (const r of [...b, ...s, ...v]) assert.notEqual(r.name, "crok.us.com");
  });
  it("Stalwart snippet routes only the company domain and has no secret", () => {
    const sn = stalwartRelaySnippet("lab.crok.us.com", normalizeRelay({ relay: "brevo", relayUser: "u@smtp-brevo.com" }));
    assert.match(sn, /address = "smtp-relay\.brevo\.com"/);
    assert.match(sn, /sender_domain == 'lab\.crok\.us\.com'/);
    assert.match(sn, /auth\.secret = "<paste/);
  });
});

describe("relay secret storage", () => {
  let q: Query;
  let db: PGlite;
  beforeEach(async () => {
    db = new PGlite();
    q = async (t, p) => (await db.query(t, p as unknown[])).rows as never;
    await applyMailTables((sql) => db.exec(sql));
    await ensureMailTables(q);
  });
  const stored = async () => {
    const r = await readSettingsRow(q, "shopA");
    return r?.secrets_enc ? (JSON.parse(sealer.open(r.secrets_enc, settingsContext("shopA"))) as Record<string, string>) : null;
  };
  it("is admin-only, sealed, never returned, kept when blank, dropped on relay switch", async () => {
    await assert.rejects(saveSettings(q, { ...admin, isAdmin: false }, crok({ relay: "brevo", relayUser: "u" }), deps), /admin/);
    await saveSettings(q, admin, { ...crok({ relay: "brevo", relayUser: "u" }), secrets: { relaySecret: "xsmtpsib-SECRET" } }, deps);
    const row = await readSettingsRow(q, "shopA");
    assert.ok(!row!.secrets_enc!.includes("SECRET"));
    const view = await loadSettings(q, "shopA", "crok.us.com");
    assert.ok(view.mode === "crok" && view.hasRelaySecret && view.config.relay?.relay === "brevo");
    assert.ok(!JSON.stringify(view).includes("SECRET"));
    await saveSettings(q, admin, crok({ relay: "brevo", relayUser: "u", seats: 4 }), deps);
    assert.deepEqual(await stored(), { relaySecret: "xsmtpsib-SECRET" });
    await saveSettings(q, admin, crok({ relay: "ses", relayUser: "AKIA1", sesRegion: "us-east-1" }), deps);
    assert.equal(await stored(), null, "a Brevo key is never sent to SES");
    await saveSettings(q, admin, { ...crok({ relay: "none" }), secrets: { relaySecret: "ignored" } }, deps);
    const off = await loadSettings(q, "shopA", "crok.us.com");
    assert.ok(off.mode === "crok" && off.config.relay === null && !off.hasRelaySecret);
    await db.close();
  });
});
