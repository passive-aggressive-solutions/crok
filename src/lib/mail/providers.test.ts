import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { MAIL_PROVIDERS, PROVIDERS_VERIFIED_ON, allowSelfSignedFor, allowsLanHost, appProviders, getProvider, isBridgeProvider } from "./providers.ts";
import { tlsOptions } from "./adapters/imap.server.ts";
import { isBlockedBridgeAddress } from "./settings-core.ts";
import { MailSettingsError, normalizeSettings, parseAddresses } from "./settings-core.ts";
import { assertBridgeHost, assertSavedMailHosts } from "./host-check.ts";

describe("BYOP provider presets", () => {
  it("every preset is complete and sourced", () => {
    assert.match(PROVIDERS_VERIFIED_ON, /^\d{4}-\d{2}-\d{2}$/);
    const ids = new Set<string>();
    for (const p of MAIL_PROVIDERS) {
      assert.ok(!ids.has(p.id), `duplicate ${p.id}`);
      ids.add(p.id);
      assert.ok(p.sources.length > 0 && p.sources.every((u) => u.startsWith("https://")), p.id);
      assert.ok(p.url.startsWith("https://") && p.signupUrl.startsWith("https://"), p.id);
      if (p.access === "imap") {
        assert.ok(p.imap && p.smtp, `${p.id} needs servers`);
        assert.notEqual(p.smtp!.port, 25);
      } else assert.equal(p.imap, undefined);
    }
  });

  it("only Tuta is app-only; IMAP presets have hosts", () => {
    assert.deepEqual(appProviders().map((p) => p.id).sort(), ["tuta"]);
    assert.equal(getProvider("fastmail")?.imap?.host, "imap.fastmail.com");
    assert.equal(getProvider("nope"), undefined);
  });
});

describe("BYOP settings", () => {
  const imap = { imapHost: "imap.fastmail.com", imapPort: 993, smtpHost: "smtp.fastmail.com", smtpPort: 465 };
  it("imap preset keeps the provider id; other and blank are allowed", () => {
    const n = normalizeSettings({ mode: "imap", config: { ...imap, provider: "fastmail" } }, "crok.us.com");
    assert.equal(n.mode === "imap" && n.config.provider, "fastmail");
    const o = normalizeSettings({ mode: "imap", config: { ...imap, provider: "other" } }, "crok.us.com");
    assert.equal(o.mode === "imap" && o.config.provider, "other");
    const b = normalizeSettings({ mode: "imap", config: imap }, "crok.us.com");
    assert.equal(b.mode === "imap" && "provider" in b.config, false);
  });

  it("refuses an app-only provider over IMAP and unknown providers", () => {
    assert.throws(() => normalizeSettings({ mode: "imap", config: { ...imap, provider: "tuta" } }, ""), /use their app/);
    assert.throws(() => normalizeSettings({ mode: "imap", config: { ...imap, provider: "evil" } }, ""), MailSettingsError);
    assert.throws(() => normalizeSettings({ mode: "app", config: { provider: "fastmail" } }, ""), MailSettingsError);
  });

  it("app mode stores addresses for display, checked against the domain", () => {
    const n = normalizeSettings({ mode: "app", config: { provider: "proton", domain: "Acme.com", addresses: "Office@acme.com, billing@acme.com\noffice@acme.com" } }, "");
    assert.deepEqual(n, { mode: "app", config: { provider: "proton", domain: "acme.com", addresses: ["office@acme.com", "billing@acme.com"] } });
    assert.throws(() => parseAddresses("x@other.com", "acme.com"), /not at acme.com/);
    assert.throws(() => parseAddresses("not-an-email", ""), /not an email/);
  });
});

describe("Proton Mail via Proton Mail Bridge", () => {
  const proton = getProvider("proton")!;
  const bridgeCfg = {
    imapHost: ["192", "168", "1", "20"].join("."),
    imapPort: 1143,
    imapSecurity: "starttls",
    smtpHost: ["192", "168", "1", "20"].join("."),
    smtpPort: 1025,
    smtpSecurity: "starttls",
    provider: "proton",
  };

  it("offers an IMAP connection with Bridge defaults and no fixed host", () => {
    assert.equal(proton.access, "imap");
    assert.deepEqual(proton.imap, { host: "", port: 1143, security: "starttls" });
    assert.deepEqual(proton.smtp, { host: "", port: 1025, security: "starttls" });
    assert.equal(proton.webAppUrl, "https://mail.proton.me");
    assert.equal(isBridgeProvider("proton"), true);
    assert.doesNotMatch(proton.caveat ?? "", /desktop-only|cannot use/i);
    assert.match(proton.caveat ?? "", /paid Proton plan/);
    assert.match(proton.caveat ?? "", /self-hosted Proton Mail Bridge/);
  });

  it("labels the password as the Bridge password, not the Proton account password", () => {
    assert.equal(proton.bridge?.passwordLabel, "Bridge password from `info` in Bridge CLI");
    assert.match(proton.bridge?.passwordHint ?? "", /not your Proton account password/);
  });

  it("saves the Bridge server's LAN IP or host name", () => {
    const n = normalizeSettings({ mode: "imap", config: bridgeCfg }, "");
    assert.equal(n.mode === "imap" && n.config.provider, "proton");
    assert.equal(n.mode === "imap" && n.config.imapHost, ["192", "168", "1", "20"].join("."));
    assert.equal(n.mode === "imap" && n.config.imapPort, 1143);
    assert.equal(n.mode === "imap" && n.config.smtpPort, 1025);
    assert.equal(n.mode === "imap" && n.config.smtpSecurity, "starttls");
    for (const h of ["bridge-server", "bridge.lan", "proton-bridge.local"]) {
      const m = normalizeSettings({ mode: "imap", config: { ...bridgeCfg, imapHost: h, smtpHost: h } }, "");
      assert.equal(m.mode === "imap" && m.config.imapHost, h);
    }
    assert.throws(() => normalizeSettings({ mode: "imap", config: { ...bridgeCfg, imapHost: "" } }, ""), /Bridge server/);
    assert.throws(() => normalizeSettings({ mode: "imap", config: { ...bridgeCfg, smtpHost: "http://x/" } }, ""), /Bridge server/);
  });

  it("keeps LAN hosts refused for every other provider and the plain own server", () => {
    for (const provider of [undefined, "other", "fastmail", "zoho"]) {
      assert.throws(
        () => normalizeSettings({ mode: "imap", config: { ...bridgeCfg, provider, imapHost: ["192", "168", "1", "20"].join(".") } }, ""),
        /public host/,
        String(provider),
      );
      assert.throws(() => normalizeSettings({ mode: "imap", config: { ...bridgeCfg, provider, imapHost: "bridge-server", smtpHost: "smtp.fastmail.com" } }, ""), /public host/);
    }
  });

  it("keeps Proton available as link-out only, and refuses other IMAP providers in app mode", () => {
    const n = normalizeSettings({ mode: "app", config: { provider: "proton", addresses: "me@example.com" } }, "");
    assert.equal(n.mode === "app" && n.config.provider, "proton");
    assert.throws(() => normalizeSettings({ mode: "app", config: { provider: "fastmail" } }, ""), MailSettingsError);
  });

  it("accepts a self-signed certificate for Proton Bridge only", () => {
    assert.equal(allowSelfSignedFor("proton"), true);
    assert.equal(tlsOptions(allowSelfSignedFor("proton")).rejectUnauthorized, false);
    for (const provider of [undefined, null, "", "other", "fastmail", "zoho", "infomaniak", "tuta", "PROTON"]) {
      assert.equal(allowSelfSignedFor(provider), false, String(provider));
      assert.equal(tlsOptions(allowSelfSignedFor(provider)).rejectUnauthorized, true, String(provider));
      assert.equal(allowsLanHost(provider), false, String(provider));
    }
    // The install-wide lab switch keeps working as before.
    assert.equal(allowSelfSignedFor("fastmail", true), true);
    assert.equal(tlsOptions(undefined).rejectUnauthorized, true);
  });

  it("lets Bridge reach the LAN but still refuses metadata, link-local and multicast addresses", () => {
    for (const ip of [["192", "168", "1", "20"].join("."), "10.0.0.5", "172.16.3.4", "127.0.0.1", "::1", "fd00::5", "8.8.8.8"])
      assert.equal(isBlockedBridgeAddress(ip), false, ip);
    for (const ip of ["169.254.169.254", "169.254.1.1", "0.0.0.0", "224.0.0.1", "::", "fe80::1", "ff02::1", "::ffff:169.254.169.254", "junk"])
      assert.equal(isBlockedBridgeAddress(ip), true, ip);
  });
});

describe("saving company mail settings: host check", () => {
  const bridge = { provider: "proton", imapHost: ["192", "168", "15", "43"].join("."), smtpHost: ["192", "168", "15", "43"].join(".") };

  it("lets a Proton Mail Bridge save with the Bridge server's LAN address", async () => {
    const n = normalizeSettings(
      {
        mode: "imap",
        config: { ...bridge, imapPort: 1143, smtpPort: 1025, imapSecurity: "starttls", smtpSecurity: "starttls" },
      },
      "",
    );
    assert.equal(n.mode, "imap");
    if (n.mode !== "imap") return;
    await assertSavedMailHosts(n.config.provider, n.config.imapHost, n.config.smtpHost);
  });

  it("still refuses a private address for Existing mail (IMAP/SMTP) and other providers", async () => {
    for (const provider of [undefined, "other", "fastmail", "zoho", "PROTON"]) {
      await assert.rejects(
        assertSavedMailHosts(provider, ["192", "168", "15", "43"].join("."), ["192", "168", "15", "43"].join(".")),
        /points at a private network address/,
        String(provider),
      );
    }
    // A public IMAP host with a private SMTP host is refused too.
    await assert.rejects(assertSavedMailHosts("other", "8.8.8.8", "10.0.0.5"), /points at a private network address/);
  });

  it("Bridge save allows LAN and loopback but refuses metadata, link-local, unspecified and multicast", async () => {
    for (const ip of [["192", "168", "15", "43"].join("."), "10.0.0.5", "172.16.3.4", "127.0.0.1", "::1"])
      await assertSavedMailHosts("proton", ip, ip);
    for (const ip of ["169.254.169.254", "169.254.1.1", "0.0.0.0", "224.0.0.1", "::", "fe80::1"])
      await assert.rejects(assertSavedMailHosts("proton", ip, ["192", "168", "15", "43"].join(".")), /will not connect to/, ip);
    await assert.rejects(assertBridgeHost("169.254.169.254"), /will not connect to/);
  });

  it("the settings save path uses the provider-aware host check", () => {
    const src = readFileSync(new URL("../mail.ts", import.meta.url), "utf8");
    const save = src.slice(src.indexOf("export const saveMailSettings"));
    const body = save.slice(0, save.indexOf("export const", 10));
    assert.match(body, /assertSavedMailHosts\(n\.config\.provider, n\.config\.imapHost, n\.config\.smtpHost\)/);
    assert.doesNotMatch(body, /assertPublicHost\(/);
  });
});
