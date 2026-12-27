import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createHmac, randomBytes } from "node:crypto";
import {
  canImportDirectory,
  canSeeWindowsCredNames,
  canUseWindows,
  classifyRdpProbe,
  drivePathAllowed,
  guacClientId,
  jsonAuthPayload,
  signAndEncrypt,
  ticketUsable,
  validTicketId,
  WINDOWS_SIGNIN_PUBLIC,
  WINDOWS_TICKET_USES,
  windowsConfig,
  windowsDriveGrants,
  ensureWindowsDriveDir,
  windowsDrivePath,
  windowsLaunchUrl,
  windowsLoginName,
  windowsMode,
  windowsRdpReady,
  windowsSessionDead,
  windowsSigninMessage,
  windowsTicketPath,
} from "./windows-core.ts";

const secret = randomBytes(16).toString("hex");
const rdpPassword = `rdp-${randomBytes(18).toString("hex")}`;
const ssoEnv = { GUAC_URL: "https://windows.example.test/guacamole/", GUAC_JSON_SECRET: secret };
const env = { ...ssoEnv, GUAC_RDP_USERNAME: "winbench", GUAC_RDP_PASSWORD: rdpPassword, GUAC_RDP_DOMAIN: "SHOP" };
const user = { id: "u1", email: "Doug@Example.com" };

function decrypt(b64: string, keyHex: string) {
  const key = Buffer.from(keyHex, "hex");
  const d = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0));
  const plain = Buffer.concat([d.update(Buffer.from(b64, "base64")), d.final()]);
  const sig = plain.subarray(0, 32);
  const json = plain.subarray(32).toString("utf8");
  assert.deepEqual(sig, createHmac("sha256", key).update(json).digest(), "HMAC matches");
  return JSON.parse(json);
}

describe("Windows module modes", () => {
  it("off when the company setting is off, even if configured (tab hidden)", () => {
    assert.equal(windowsMode(false, windowsConfig(env)), "off");
  });
  it("off when Guacamole is not configured, even if the setting is on", () => {
    assert.equal(windowsConfig({}), null);
    assert.equal(windowsConfig({ GUAC_URL: "http://plain.example" }), null);
    assert.equal(windowsMode(true, windowsConfig({})), "off");
  });
  it("manual login fallback when the secret is missing or malformed", () => {
    assert.equal(windowsMode(true, windowsConfig({ GUAC_URL: env.GUAC_URL })), "manual");
    assert.equal(windowsMode(true, windowsConfig({ ...env, GUAC_JSON_SECRET: "short" })), "manual");
    const cfg = windowsConfig({ GUAC_URL: env.GUAC_URL })!;
    assert.equal(windowsLaunchUrl(cfg, "manual", user, 0), "https://windows.example.test/guacamole/#/client/MQBjAHBvc3RncmVzcWw=");
  });
  it("sso when on and the signing key is set, even before RDP credentials are set", () => {
    assert.equal(windowsMode(true, windowsConfig(env)), "sso");
    assert.equal(windowsMode(true, windowsConfig(ssoEnv)), "sso");
    assert.equal(windowsRdpReady(windowsConfig(ssoEnv)!), false);
    assert.equal(windowsRdpReady(windowsConfig(env)!), true);
  });
});

describe("missing RDP credentials", () => {
  it("refuses the SSO launch and does not build a Guacamole URL", () => {
    for (const partial of [
      ssoEnv,
      { ...env, GUAC_RDP_PASSWORD: "" },
      { ...env, GUAC_RDP_PASSWORD: "   " },
      { ...env, GUAC_RDP_PASSWORD: "CHANGE_ME" },
      { ...env, GUAC_RDP_USERNAME: "" },
      { ...env, GUAC_RDP_USERNAME: "CHANGE_ME" },
    ]) {
      const cfg = windowsConfig(partial)!;
      assert.equal(windowsRdpReady(cfg), false);
      assert.throws(
        () => windowsLaunchUrl(cfg, "sso", user, 0),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message, WINDOWS_SIGNIN_PUBLIC);
          assert.equal(err.message.includes(rdpPassword), false);
          assert.equal(err.message.includes("GUAC_RDP"), false);
          return true;
        },
      );
    }
  });
  it("manual mode still opens without RDP credentials", () => {
    const cfg = windowsConfig({ GUAC_URL: ssoEnv.GUAC_URL })!;
    assert.equal(windowsLaunchUrl(cfg, "manual", user, 0), "https://windows.example.test/guacamole/#/client/MQBjAHBvc3RncmVzcWw=");
  });
  it("names the missing variables only for an owner or admin, and never the value", () => {
    const owner = windowsSigninMessage(true, { ...env, GUAC_RDP_PASSWORD: "" });
    assert.match(owner, /GUAC_RDP_PASSWORD/);
    assert.doesNotMatch(owner, /GUAC_RDP_USERNAME/);
    assert.equal(owner.includes(rdpPassword), false);
    const both = windowsSigninMessage(true, ssoEnv);
    assert.match(both, /GUAC_RDP_USERNAME and GUAC_RDP_PASSWORD/);
    assert.match(both, /GUAC_RDP_DOMAIN is optional/);
    const plain = windowsSigninMessage(false, { ...ssoEnv, GUAC_RDP_PASSWORD: rdpPassword });
    assert.equal(plain, WINDOWS_SIGNIN_PUBLIC);
    assert.equal(plain.includes("GUAC_RDP"), false);
    assert.equal(plain.includes(rdpPassword), false);
    assert.equal(canSeeWindowsCredNames({ isOwner: true, isDeveloper: false, role: "estimator" }), true);
    assert.equal(canSeeWindowsCredNames({ isOwner: false, isDeveloper: false, role: "admin" }), true);
    assert.equal(canSeeWindowsCredNames({ isOwner: false, isDeveloper: false, role: "Owner" }), true);
    assert.equal(canSeeWindowsCredNames({ isOwner: false, isDeveloper: true, role: "it" }), false);
    assert.equal(canSeeWindowsCredNames({ isOwner: false, isDeveloper: false, role: "it_admin" }), false);
  });
});

describe("Windows permission", () => {
  it("owner, developer, admin and IT may open it", () => {
    assert.ok(canUseWindows({ isOwner: true, isDeveloper: false, role: "estimator" }));
    assert.ok(canUseWindows({ isOwner: false, isDeveloper: true, role: "viewer" }));
    for (const role of ["admin", "it_admin", "it"]) assert.ok(canUseWindows({ isOwner: false, isDeveloper: false, role }), role);
  });
  it("estimators and viewers get no token", () => {
    for (const role of ["estimator", "chief_estimator", "viewer", ""]) {
      assert.equal(canUseWindows({ isOwner: false, isDeveloper: false, role }), false, role);
    }
  });
});

describe("guacamole-auth-json token", () => {
  it("encrypts a signed, per-user, single-connection payload that expires in 60 s", () => {
    const cfg = windowsConfig(env)!;
    const now = 1_700_000_000_000;
    const url = windowsLaunchUrl(cfg, "sso", user, now);
    const m = /^https:\/\/windows\.example\.test\/guacamole\/\?data=([^#]+)#\/client\/(.+)$/.exec(url);
    assert.ok(m, url);
    const payload = decrypt(decodeURIComponent(m[1]), secret);
    assert.equal(payload.username, "doug@example.com");
    assert.equal(payload.expires, now + 60_000);
    assert.deepEqual(Object.keys(payload.connections), ["win-bench"]);
    assert.equal(payload.connections["win-bench"].protocol, "rdp");
    assert.equal(payload.connections["win-bench"].parameters.hostname, "192.0.2.211");
    assert.equal(payload.connections["win-bench"].parameters["color-depth"], "32");
    assert.equal(payload.connections["win-bench"].parameters.username, "winbench");
    assert.equal(payload.connections["win-bench"].parameters.password, rdpPassword);
    assert.equal(payload.connections["win-bench"].parameters.domain, "SHOP");
    assert.equal(url.includes(rdpPassword), false);
    assert.equal(decodeURIComponent(m[2]), guacClientId("win-bench", "json"));
    assert.equal(Buffer.from(guacClientId("win-bench", "json"), "base64").toString(), "win-bench\0c\0json");
  });
  it("the secret never appears in the URL and a wrong key cannot read it", () => {
    const cfg = windowsConfig(env)!;
    const url = windowsLaunchUrl(cfg, "sso", user, 0);
    assert.equal(url.includes(secret), false);
    assert.equal(url.includes(rdpPassword), false);
    const data = signAndEncrypt(JSON.stringify(jsonAuthPayload(cfg, "x", 0)), cfg.key!);
    assert.throws(() => decrypt(data, randomBytes(16).toString("hex")));
  });
  it("keeps a password's leading and trailing spaces and drops a placeholder domain", () => {
    const spaced = ` ${rdpPassword} `;
    const cfg = windowsConfig({ ...env, GUAC_RDP_PASSWORD: spaced, GUAC_RDP_DOMAIN: "CHANGE_ME" })!;
    assert.equal(cfg.rdp.password, spaced);
    assert.equal(cfg.rdp.domain, undefined);
    const parameters = jsonAuthPayload(cfg, "x", 0).connections["win-bench"].parameters;
    assert.equal(parameters.password, spaced);
    assert.equal("domain" in parameters, false);
    const url = windowsLaunchUrl(cfg, "sso", user, 0);
    assert.equal(url.includes(spaced), false);
    assert.equal(url.includes(rdpPassword), false);
  });
  it("requests 32-bit color so Windows can send its pointer", () => {
    const cfg = windowsConfig(env)!;
    const parameters = jsonAuthPayload(cfg, "x", 0).connections["win-bench"].parameters;
    assert.equal(parameters["color-depth"], "32");
    // These do not select the Windows pointer. cursor is VNC-only and would
    // force Guacamole's square dot. The others are unrelated or ignored.
    assert.equal("cursor" in parameters, false);
    assert.equal("resize-method" in parameters, false);
    assert.equal("disable-glyph-caching" in parameters, false);
  });
  it("clamps the TTL between 10 s and 5 min", () => {
    assert.equal(windowsConfig({ ...env, GUAC_TOKEN_TTL_SECONDS: "1" })!.ttlMs, 10_000);
    assert.equal(windowsConfig({ ...env, GUAC_TOKEN_TTL_SECONDS: "9999" })!.ttlMs, 300_000);
  });
  it("uses a CROK seat as a local account and a drive under that person only", () => {
    const cfg = windowsConfig({ ...env, GUAC_DRIVE_ROOT: "/var/lib/crok/windows-drive" })!;
    const parameters = jsonAuthPayload(cfg, "doug@example.com", 0, {
      shopId: "shop-a",
      userId: "user-1",
      login: "jane",
    }).connections["win-bench"].parameters;
    assert.equal(parameters.username, "jane");
    assert.equal("domain" in parameters, false);
    assert.equal(parameters["drive-path"], "/var/lib/crok/windows-drive/shop-a/user-1");
    assert.equal(parameters["enable-drive"], "true");
    assert.equal(parameters.password, rdpPassword);
    const url = windowsLaunchUrl(cfg, "sso", user, 0, { shopId: "shop-a", userId: "user-1", login: "jane" });
    assert.equal(url.includes(rdpPassword), false);
    assert.equal(url.includes("accounting"), false);
  });
});

describe("Windows file scope", () => {
  it("maps the person's files and each job, and refuses every other module", () => {
    assert.equal(windowsDrivePath("/var/lib/crok/windows-drive", "shop-a", "user-1"), "/var/lib/crok/windows-drive/shop-a/user-1");
    assert.equal(windowsDrivePath("/var/lib/crok/windows-drive", "user-1", "user-1"), "/var/lib/crok/windows-drive/user-1");
    assert.equal(windowsDrivePath("/", "shop-a", "user-1"), null);
    assert.equal(windowsDrivePath("/var/lib/crok/accounting", "shop-a", "user-1"), null);
    assert.equal(windowsDrivePath("/var/lib/crok/windows-drive/../etc", "shop-a", "user-1"), null);
    assert.equal(drivePathAllowed("\\\\files\\jobs\\shop-a\\000001-2026"), true);
    assert.equal(drivePathAllowed("\\\\files\\account\\shop-a"), false);
    const grants = windowsDriveGrants({
      shopId: "shop-a",
      login: "jane",
      jobs: [
        { number: "000001-2026", write: false },
        { number: "000002-2026", write: true },
        { number: "../account", write: true },
      ],
    });
    assert.deepEqual(
      grants.map((grant) => `${grant.letter}:${grant.mode}:${grant.share}`),
      [
        "U:write:\\\\files\\users\\shop-a\\jane",
        "J:read:\\\\files\\jobs\\shop-a\\000001-2026",
        "J:write:\\\\files\\jobs\\shop-a\\000002-2026",
      ],
    );
    assert.equal(grants.some((grant) => /account|expense|vault|recruit/i.test(grant.share)), false);
  });

  it("creates the drive folder only when this machine already has the root", async () => {
    const made: string[] = [];
    const io = {
      stat: async (path: string) => ({
        isDirectory: () => path === "/var/lib/crok/windows-drive",
      }),
      mkdir: async (path: string) => {
        made.push(path);
      },
    };
    assert.equal(
      await ensureWindowsDriveDir("/var/lib/crok/windows-drive", "/var/lib/crok/windows-drive/user-1", io),
      true,
    );
    assert.deepEqual(made, ["/var/lib/crok/windows-drive/user-1"]);
    assert.equal(await ensureWindowsDriveDir("/var/lib/crok/windows-drive", "/tmp/user-1", io), false);
    assert.equal(await ensureWindowsDriveDir("/missing", "/missing/user-1", io), false);
  });
});

describe("Windows session handoff", () => {
  it("keeps the handoff on this session and treats a refused desktop as down", () => {
    const id = "ab".repeat(32);
    assert.equal(validTicketId(id), true);
    assert.equal(windowsTicketPath(id), `/api/windows/launch?ticket=${id}`);
    assert.throws(() => windowsTicketPath("nope"));
    const row = { uses: 0, expiresAt: 500, sessionId: "sess", userId: "u1" };
    assert.equal(ticketUsable(row, 400, "sess", "u1"), true);
    assert.equal(ticketUsable(row, 400, "other", "u1"), false);
    assert.equal(ticketUsable({ ...row, uses: WINDOWS_TICKET_USES }, 400, "sess", "u1"), false);
    assert.equal(classifyRdpProbe({ ok: true }), "up");
    assert.equal(classifyRdpProbe({ ok: false, code: "ECONNREFUSED" }), "down");
    assert.equal(classifyRdpProbe({ ok: false, code: "ETIMEDOUT" }), "unknown");
    assert.equal(windowsSessionDead({ opened: false, closed: true, host: "down" }), false);
    assert.equal(windowsSessionDead({ opened: true, closed: true, host: "up" }), true);
    assert.equal(windowsSessionDead({ opened: true, closed: false, host: "down" }), true);
    assert.equal(windowsSessionDead({ opened: true, closed: false, host: "unknown" }), false);
    assert.equal(windowsLoginName("Jane.Doe@Example.com", "jane"), "jane");
    assert.equal(windowsLoginName("Jane.Doe@Example.com", "con"), "Jane.Doe");
    assert.equal(canImportDirectory({ isOwner: true, isDeveloper: false, role: "estimator" }), true);
    assert.equal(canImportDirectory({ isOwner: false, isDeveloper: true, role: "it" }), false);
    assert.equal(canImportDirectory({ isOwner: false, isDeveloper: false, role: "admin" }), true);
  });
});
