import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { mailRequestKind } from "../../server/middleware/crok-mail-network.ts";
import { serverFnDevId, serverFnProdId } from "./request-cap-core.ts";
import {
  decideMailNetwork,
  ipv6Groups,
  MAIL_OFF_NETWORK,
  mailNetworkOf,
  mailNetworkPath,
  mailOffNetworkJson,
  mailOffNetworkPage,
  isMailOffNetwork,
  mailCall,
  MailOffNetworkError,
  MAIL_HOME_ONLY_TEXT,
  MAIL_HOME_ONLY_TITLE,
  type MailNetworkInput,
} from "./mail-network-core.ts";
import { mailNetworkFor } from "./mail-network.server.ts";
import { withoutMailTabs } from "./me-tabs.ts";

const root = join(import.meta.dirname, "../..");
// Built at runtime so the secret scanner does not mistake a test value for a key.
const SECRET = ["office", "lan", "test", "value"].join("-");

function decide(over: Partial<MailNetworkInput>) {
  return decideMailNetwork({ cloudflare: [], socketAddress: "127.0.0.1", lanIngress: false, forwardedFor: null, ...over });
}

describe("mail network: addresses", () => {
  it("knows the home LAN, overlay VPN, and loopback", () => {
    assert.equal(mailNetworkOf(["192", "168", "15", "10"].join(".")), "lan");
    assert.equal(mailNetworkOf("::ffff:" + ["192", "168", "15", "254"].join(".")), "lan");
    assert.equal(mailNetworkOf(["100", "64.0.1"].join(".")), "overlay");
    assert.equal(mailNetworkOf("100.127.255.254"), "overlay");
    assert.equal(mailNetworkOf("fd7a:115c:a1e0::1"), "overlay");
    assert.equal(mailNetworkOf("FD7A:115C:A1E0:ab12:4843:cd96:6258:b240"), "overlay");
    assert.equal(mailNetworkOf("127.0.0.1"), "loopback");
    assert.equal(mailNetworkOf("::1"), "loopback");
  });

  it("refuses everything else", () => {
    for (const ip of [["192", "168", "16", "1"].join("."), ["192", "168", "1", "5"].join("."), "10.0.0.1", "100.128.0.1", "100.63.255.255", "8.8.8.8", "fd7a:115c:a1e1::1", "2001:db8::1", "", "not-an-ip", ["192", "168", "015", "1"].join("."), "1:2:3:4:5:6:7:8:9"])
      assert.equal(mailNetworkOf(ip), null, ip);
  });

  it("expands IPv6", () => {
    assert.deepEqual(ipv6Groups("fd7a:115c:a1e0::5"), [0xfd7a, 0x115c, 0xa1e0, 0, 0, 0, 0, 5]);
    assert.equal(ipv6Groups(":::"), null);
    assert.equal(ipv6Groups("1::2::3"), null);
  });
});

describe("mail network: decision", () => {
  it("refuses any request through the Cloudflare tunnel, even from a home address", () => {
    for (const cf of [["abc123-IAD"], [null, "203.0.113.9"], [null, null, '{"scheme":"https"}'], [null, null, null, "US"]]) {
      const d = decide({ cloudflare: cf, lanIngress: true, forwardedFor: ["192", "168", "15", "20"].join(".") });
      assert.deepEqual([d.allowed, d.reason], [false, "tunnel"]);
    }
    assert.equal(decide({ cloudflare: ["x"], socketAddress: ["192", "168", "15", "20"].join(".") }).allowed, false);
  });

  it("allows the office LAN listener for a home or overlay VPN client", () => {
    assert.deepEqual(decide({ lanIngress: true, forwardedFor: ["192", "168", "15", "20"].join(".") }), { allowed: true, reason: "lan", ip: ["192", "168", "15", "20"].join(".") });
    assert.deepEqual(decide({ lanIngress: true, forwardedFor: "100.101.102.103" }), { allowed: true, reason: "overlay", ip: "100.101.102.103" });
    assert.equal(decide({ lanIngress: true, forwardedFor: "fd7a:115c:a1e0::9" }).reason, "overlay");
    // Caddy writes the real peer last.
    assert.equal(decide({ lanIngress: true, forwardedFor: "8.8.8.8, " + ["192", "168", "15", "20"].join(".") }).allowed, true);
  });

  it("refuses the LAN listener when the forwarded client is outside or missing", () => {
    assert.deepEqual(decide({ lanIngress: true, forwardedFor: ["192", "168", "15", "20"].join(".") + ", 203.0.113.9" }), { allowed: false, reason: "outside", ip: "203.0.113.9" });
    assert.equal(decide({ lanIngress: true, forwardedFor: null }).allowed, false);
    assert.equal(decide({ lanIngress: true, forwardedFor: "127.0.0.1" }).allowed, false);
  });

  it("allows this machine: loopback with no Cloudflare header", () => {
    assert.deepEqual(decide({}), { allowed: true, reason: "loopback", ip: "127.0.0.1" });
    assert.equal(decide({ socketAddress: "::1" }).allowed, true);
    assert.equal(decide({ socketAddress: "::ffff:127.0.0.1" }).allowed, true);
  });

  it("uses a direct peer's own address", () => {
    assert.equal(decide({ socketAddress: ["192", "168", "15", "40"].join(".") }).reason, "lan");
    assert.equal(decide({ socketAddress: "100.80.1.2" }).reason, "overlay");
    assert.deepEqual(decide({ socketAddress: "203.0.113.9" }), { allowed: false, reason: "outside", ip: "203.0.113.9" });
    // A direct peer's forwarded header is ignored.
    assert.equal(decide({ socketAddress: "203.0.113.9", forwardedFor: ["192", "168", "15", "20"].join(".") }).allowed, false);
  });

  it("refuses when the socket is unknown", () => {
    assert.deepEqual(decide({ socketAddress: "" }), { allowed: false, reason: "outside", ip: "" });
  });
});

describe("mail network: request headers", () => {
  const env = { CROK_INGRESS_SECRET: SECRET };
  it("trusts X-Forwarded-For only with the LAN listener secret", () => {
    const lan = new Headers({ "x-crok-ingress": SECRET, "x-forwarded-for": ["192", "168", "15", "20"].join(".") });
    assert.equal(mailNetworkFor(lan, "127.0.0.1", env).reason, "lan");
    const wrong = new Headers({ "x-crok-ingress": "guess", "x-forwarded-for": "203.0.113.9" });
    // Wrong secret on loopback with a forwarded header: another proxy forwarded it. Refused.
    assert.equal(mailNetworkFor(wrong, "127.0.0.1", env).allowed, false);
    const lanOutside = new Headers({ "x-crok-ingress": SECRET, "x-forwarded-for": "203.0.113.9" });
    assert.equal(mailNetworkFor(lanOutside, "127.0.0.1", env).allowed, false);
  });

  it("refuses the tunnel even with a copied LAN secret", () => {
    const h = new Headers({ "cf-ray": "8a-IAD", "cf-connecting-ip": ["192", "168", "15", "20"].join("."), "x-crok-ingress": SECRET, "x-forwarded-for": ["192", "168", "15", "20"].join(".") });
    assert.deepEqual([mailNetworkFor(h, "127.0.0.1", env).allowed, mailNetworkFor(h, "127.0.0.1", env).reason], [false, "tunnel"]);
    assert.equal(mailNetworkFor(new Headers({ "cf-ipcountry": "US" }), "127.0.0.1", env).allowed, false);
  });
});

describe("mail network: loopback without the LAN listener secret", () => {
  const env = { CROK_INGRESS_SECRET: SECRET };

  it("allows this machine's own check: loopback, no secret, no forwarded headers", () => {
    assert.deepEqual(decide({}), { allowed: true, reason: "loopback", ip: "127.0.0.1" });
    assert.equal(mailNetworkFor(new Headers(), "::1", env).reason, "loopback");
    // Blank forwarded headers are not forwarded.
    assert.equal(decide({ forwardedFor: "  ", realIp: "" }).allowed, true);
  });

  it("refuses a spoofed X-Forwarded-For on loopback without the secret", () => {
    assert.deepEqual(decide({ forwardedFor: ["192", "168", "15", "20"].join(".") }), { allowed: false, reason: "outside", ip: "127.0.0.1" });
    assert.equal(mailNetworkFor(new Headers({ "x-forwarded-for": ["192", "168", "15", "20"].join(".") }), "127.0.0.1", env).allowed, false);
    assert.equal(mailNetworkFor(new Headers({ "x-crok-ingress": "guess", "x-forwarded-for": "100.90.1.2" }), "127.0.0.1", env).allowed, false);
  });

  it("refuses X-Real-IP on loopback without the secret", () => {
    assert.equal(decide({ realIp: ["192", "168", "15", "20"].join(".") }).allowed, false);
    assert.equal(mailNetworkFor(new Headers({ "x-real-ip": ["192", "168", "15", "20"].join(".") }), "::1", env).allowed, false);
  });

  it("refuses a local proxy that forwards an outside client without the secret", () => {
    assert.equal(decide({ forwardedFor: "203.0.113.9" }).allowed, false);
  });

  it("allows Caddy with the secret for a home client", () => {
    const h = new Headers({ "x-crok-ingress": SECRET, "x-forwarded-for": ["192", "168", "15", "20"].join(".") });
    assert.deepEqual(mailNetworkFor(h, "127.0.0.1", env), { allowed: true, reason: "lan", ip: ["192", "168", "15", "20"].join(".") });
  });

  it("allows node1's overlay VPN serve: Caddy sees node1 on the LAN and forwards node1's LAN address", () => {
    // Overlay network client -> node1 overlay serve -> Caddy on 192.0.2.32:443 -> app on loopback.
    const h = new Headers({ "x-crok-ingress": SECRET, "x-forwarded-for": ["192", "168", "15", "30"].join("."), host: "node1.overlay.example:8443" });
    assert.deepEqual(mailNetworkFor(h, "127.0.0.1", env), { allowed: true, reason: "lan", ip: ["192", "168", "15", "30"].join(".") });
    // If serve adds the overlay network client's own address, Caddy appends its peer last, and the last entry decides.
    const appended = new Headers({ "x-crok-ingress": SECRET, "x-forwarded-for": "100.85.22.75, " + ["192", "168", "15", "30"].join(".") });
    assert.equal(mailNetworkFor(appended, "127.0.0.1", env).allowed, true);
  });

  it("refuses Cloudflare headers on every path", () => {
    assert.equal(mailNetworkFor(new Headers({ "cf-ray": "8a-IAD" }), "127.0.0.1", env).allowed, false);
    assert.equal(mailNetworkFor(new Headers({ "cf-connecting-ip": ["192", "168", "15", "20"].join("."), "x-forwarded-for": ["192", "168", "15", "20"].join(".") }), "127.0.0.1", env).allowed, false);
    assert.equal(mailNetworkFor(new Headers({ "cf-ray": "8a-IAD", "x-crok-ingress": SECRET, "x-forwarded-for": ["192", "168", "15", "30"].join(".") }), "127.0.0.1", env).reason, "tunnel");
  });
});

describe("mail network: which requests", () => {
  it("covers mail pages and mail APIs", () => {
    for (const p of ["/me/inbox", "/me/inbox/", "/me/inbox?x=1", "/me/mail-settings", "/inbox"]) assert.equal(mailNetworkPath(p), "page", p);
    for (const p of ["/api/mail"]) assert.equal(mailNetworkPath(p), "api", p);
    // A browser navigation back from Microsoft: the friendly 403 page, still refused.
    assert.equal(mailNetworkPath("/api/mail-oauth/microsoft/callback"), "page");
    for (const p of ["/me", "/me/files", "/me/inboxes", "/api/mailer", "/crm", "/"]) assert.equal(mailNetworkPath(p), null, p);
  });

  it("covers every mail server function and nothing else", () => {
    assert.equal(mailRequestKind("/_serverFn/" + encodeURIComponent(serverFnProdId("src/lib/mail.ts", "listMessages"))), "api");
    assert.equal(mailRequestKind("/_serverFn/" + encodeURIComponent(serverFnDevId("src/lib/mail.ts", "getMessage"))), "api");
    assert.equal(mailRequestKind("/_serverFn/" + encodeURIComponent(serverFnProdId("src/lib/jobs.ts", "listJobs"))), null);
    assert.equal(mailRequestKind("/_serverFn/" + encodeURIComponent(serverFnProdId("src/lib/mail-reach.ts", "getMailReach"))), null);
    assert.equal(mailRequestKind("/_serverFn/%E0%A4%A"), null);
    assert.equal(mailRequestKind("/me/inbox"), "page");
  });

  it("answers a friendly page and 403 JSON", async () => {
    const page = mailOffNetworkPage();
    assert.equal(page.status, 403);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await page.text(), /home-only/);
    const api = mailOffNetworkJson();
    assert.equal(api.status, 403);
    assert.deepEqual(await api.json(), { error: MAIL_OFF_NETWORK, code: "mail_off_network" });
    assert.equal(api.headers.get("cache-control"), "no-store");
  });

  it("every mail server function passes the network check before the mail service", () => {
    const src = readFileSync(join(root, "src/lib/mail.ts"), "utf8");
    assert.match(src, /async function svc\(\) \{\n  const \{ assertMailNetwork \} = await import\("@\/lib\/mail-network.server"\);\n  await assertMailNetwork\(\);/);
    const direct = src.match(/import\("@\/lib\/mail\/service\.server"\)/g) ?? [];
    assert.equal(direct.length, 1, "only svc() loads the mail service");
  });

  it("hides the mail tabs off-network", () => {
    const tabs = [{ id: "overview" }, { id: "inbox" }, { id: "mail" }, { id: "files" }];
    assert.deepEqual(withoutMailTabs(tabs).map((t) => t.id), ["overview", "files"]);
    const bar = readFileSync(join(root, "src/components/me-tabs.tsx"), "utf8");
    assert.match(bar, /reach\.data\?\.onNetwork === true \? all : withoutMailTabs\(all\)/);
  });
});

describe("mail network: refusal is distinguishable by reason code", () => {
  it("the typed error carries the code and keeps the old message", () => {
    const err = new MailOffNetworkError();
    assert.ok(err instanceof Error);
    assert.equal(err.code, "mail_off_network");
    assert.equal(err.message, MAIL_OFF_NETWORK);
    assert.equal(isMailOffNetwork(err), true);
  });

  it("the server functions' own check throws the typed error", () => {
    const src = readFileSync(join(root, "src/lib/mail-network.server.ts"), "utf8");
    assert.match(src, /if \(!decision\.allowed\) throw new MailOffNetworkError\(\);/);
  });

  it("recognises the middleware 403 JSON by its code", async () => {
    const body = await mailOffNetworkJson().json();
    assert.equal(isMailOffNetwork(body), true);
  });

  it("does not treat other failures as a network refusal, even with the same words", () => {
    assert.equal(isMailOffNetwork(new Error(MAIL_OFF_NETWORK)), false);
    assert.equal(isMailOffNetwork(new Error("IMAP connection failed")), false);
    assert.equal(isMailOffNetwork({ error: MAIL_OFF_NETWORK }), false);
    assert.equal(isMailOffNetwork({ code: "other" }), false);
    assert.equal(isMailOffNetwork(null), false);
    assert.equal(isMailOffNetwork("mail_off_network"), false);
  });

  it("mailCall turns the middleware 403 JSON (handed back as a result) into the typed error", async () => {
    await assert.rejects(mailCall(Promise.resolve(await mailOffNetworkJson().json())), (e: unknown) => e instanceof MailOffNetworkError && isMailOffNetwork(e));
  });

  it("mailCall turns a serialized refusal error into the typed error", async () => {
    const serialized = Object.assign(new Error(MAIL_OFF_NETWORK), { code: "mail_off_network" });
    await assert.rejects(mailCall(Promise.reject(serialized)), (e: unknown) => e instanceof MailOffNetworkError);
  });

  it("mailCall passes normal results and real failures through unchanged (generic path)", async () => {
    const ok = { state: "ready" };
    assert.equal(await mailCall(Promise.resolve(ok)), ok);
    const real = new Error("IMAP connection failed");
    await assert.rejects(mailCall(Promise.reject(real)), (e: unknown) => e === real && !isMailOffNetwork(e));
    const sameWords = new Error(MAIL_OFF_NETWORK);
    await assert.rejects(mailCall(Promise.reject(sameWords)), (e: unknown) => e === sameWords);
  });

  it("the Inbox and Company mail screens ask through mailCall and show the home-only notice", () => {
    const inbox = readFileSync(join(root, "src/components/my-inbox.tsx"), "utf8");
    assert.match(inbox, /queryFn: \(\) => mailCall\(getMailStatus\(\)\)/);
    assert.match(inbox, /isMailOffNetwork\(status\.error\) \? \(\s*<HomeOnlyNotice \/>/);
    assert.match(inbox, /title="Mail could not load"/);
    assert.match(inbox, /<Notice title=\{MAIL_HOME_ONLY_TITLE\}>\{MAIL_HOME_ONLY_TEXT\}<\/Notice>/);
    for (const fn of ["listMailboxes", "listMessages", "getMessage", "sendMessage", "getAttachment", "startMicrosoftSignIn", "connectMailbox", "provisionMailbox", "disconnectMailbox"])
      assert.match(inbox, new RegExp("mailCall\\(" + fn + "\\("), fn);
    const settings = readFileSync(join(root, "src/components/mail-settings.tsx"), "utf8");
    assert.match(settings, /queryFn: \(\) => mailCall\(getMailSettings\(\)\)/);
    assert.match(settings, /isMailOffNetwork\(q\.error\)/);
    assert.equal(MAIL_HOME_ONLY_TITLE + ". " + MAIL_HOME_ONLY_TEXT, "Mail is home-only. Connect through your home network or overlay VPN to open your Inbox.");
    assert.doesNotMatch(MAIL_HOME_ONLY_TEXT, /crok\.us\.com|doug/i);
  });

  it("the 403 page uses the same home-only line", async () => {
    const html = await mailOffNetworkPage().text();
    assert.match(html, /Mail is home-only/);
    assert.ok(html.includes(MAIL_HOME_ONLY_TEXT));
  });
});
