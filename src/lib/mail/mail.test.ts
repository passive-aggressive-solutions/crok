import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  forwardDraft,
  mailboxLocalPart,
  parseAddressList,
  replyDraft,
  uniqueLocalPart,
} from "./compose.ts";
import { accessHeaders, hostedProblem, mailConfigProblem, readMailConfig } from "./config.ts";
import { JmapClient, JmapError, fillTemplate, rebase, type MessageDetail } from "./jmap.ts";
import { mailFrameDoc, sanitizeMailHtml } from "./sanitize.ts";
import { openSecret, randomMailboxSecret, sealSecret } from "./vault.server.ts";
import { createMailbox } from "./admin.ts";

const msg: MessageDetail = {
  id: "m1",
  threadId: "t1",
  mailboxIds: ["a"],
  from: [{ name: "Ann Lee", email: "ann@client.com" }],
  to: [{ name: null, email: "doug@crok.us.com" }, { name: null, email: "sam@crok.us.com" }],
  cc: [{ name: null, email: "pm@client.com" }],
  bcc: [],
  replyTo: [],
  subject: "Panel schedule",
  preview: "",
  receivedAt: "2026-10-12T12:00:00Z",
  sentAt: "2026-10-12T12:00:00Z",
  size: 10,
  unread: true,
  flagged: false,
  hasAttachment: true,
  messageId: ["<abc@client.com>"],
  references: ["<root@client.com>"],
  text: "Line one\nLine two",
  html: null,
  attachments: [
    { blobId: "b1", name: "panel.pdf", type: "application/pdf", size: 100, inline: false, cid: null },
    { blobId: "b2", name: "logo.png", type: "image/png", size: 5, inline: true, cid: "logo" },
  ],
};

describe("compose", () => {
  it("parses address lists and rejects junk", () => {
    assert.deepEqual(parseAddressList('Ann Lee <Ann@Client.com>, bob@x.io; "Cy" <cy@y.org>'), [
      { name: "Ann Lee", email: "ann@client.com" },
      { name: null, email: "bob@x.io" },
      { name: "Cy", email: "cy@y.org" },
    ]);
    assert.deepEqual(parseAddressList("  "), []);
    assert.throws(() => parseAddressList("not-an-address"), /not an email/);
  });

  it("reply quotes, threads, and skips me; reply-all adds others to cc", () => {
    const r = replyDraft(msg, "doug@crok.us.com");
    assert.equal(r.to, "Ann Lee <ann@client.com>");
    assert.equal(r.cc, "");
    assert.equal(r.subject, "Re: Panel schedule");
    assert.match(r.text, /> Line one\n> Line two/);
    assert.deepEqual(r.inReplyTo, ["<abc@client.com>"]);
    assert.deepEqual(r.references, ["<root@client.com>", "<abc@client.com>"]);
    const all = replyDraft(msg, "DOUG@crok.us.com", true);
    assert.equal(all.cc, "sam@crok.us.com, pm@client.com");
    assert.equal(replyDraft({ ...msg, subject: "RE: x" }, "d@x.com").subject, "RE: x");
  });

  it("forward carries real attachments but not inline images", () => {
    const f = forwardDraft(msg);
    assert.equal(f.subject, "Fwd: Panel schedule");
    assert.equal(f.to, "");
    assert.match(f.text, /Forwarded message/);
    assert.deepEqual(f.forwardAttachments.map((a) => [a.messageId, a.blobId]), [["m1", "b1"]]);
  });

  it("derives mailbox names by scheme", () => {
    assert.equal(mailboxLocalPart({ name: "Doug  Smith", email: "dsmith@gmail.com" }, "first.last"), "doug.smith");
    assert.equal(mailboxLocalPart({ name: "José María Núñez", email: "x@y" }, "first.last"), "jose.nunez");
    assert.equal(mailboxLocalPart({ name: "Doug Smith", email: "dsmith@gmail.com" }, "username"), "dsmith");
    assert.equal(mailboxLocalPart({ name: "", email: "d.smith+tag@x.com" }, "first.last"), "d.smith.tag");
    assert.equal(mailboxLocalPart({ name: "", email: "" }, "first.last"), "");
    assert.equal(uniqueLocalPart("doug", new Set(["doug", "doug2"])), "doug3");
  });
});

describe("sanitize", () => {
  it("strips scripts, handlers, and blocks remote images by default", () => {
    const r = sanitizeMailHtml(
      '<p onclick="x()">Hi<script>alert(1)</script></p><img src="https://track.example/p.gif"><a href="javascript:alert(1)">x</a><iframe src="https://e.vil"></iframe><div style="background:url(https://t.example/b);color:red">c</div>',
    );
    assert.doesNotMatch(r.html, /script|onclick|javascript:|iframe|t\.example\/b/i);
    assert.match(r.html, /data-blocked-src="https:\/\/track\.example\/p\.gif"/);
    assert.match(r.html, /color:red/);
    assert.equal(r.blockedImages, 1);
  });
  it("allows remote images on request and opens links safely", () => {
    const r = sanitizeMailHtml('<img src="https://cdn.example/a.png"><a href="https://ok.example">ok</a>', { allowRemote: true });
    assert.match(r.html, /src="https:\/\/cdn\.example\/a\.png"/);
    assert.match(r.html, /rel="noopener noreferrer nofollow"/);
    assert.equal(r.blockedImages, 0);
  });
  it("frame CSP forbids scripts and remote images unless allowed", () => {
    assert.match(mailFrameDoc("x", false), /default-src 'none'; img-src data:;/);
    assert.match(mailFrameDoc("x", true), /img-src data: https: http:/);
  });
});

describe("config", () => {
  it("is off unless explicitly enabled with a key; hosted needs https", () => {
    assert.equal(mailConfigProblem(readMailConfig({})), "disabled");
    assert.match(String(mailConfigProblem(readMailConfig({ MAIL_ENABLED: "true" }))), /CREDENTIAL_KEY/);
    assert.equal(mailConfigProblem(readMailConfig({ MAIL_ENABLED: "true", MAIL_CREDENTIAL_KEY: "k" })), null);
    assert.match(String(hostedProblem(readMailConfig({}))), /not set up/);
    assert.match(String(hostedProblem(readMailConfig({ MAIL_JMAP_URL: "http://10.0.0.5:8080" }))), /https/);
    assert.equal(hostedProblem(readMailConfig({ MAIL_JMAP_URL: "https://mail-api-lab.crok.us.com/" })), null);
    assert.equal(readMailConfig({ MAIL_JMAP_URL: "https://m.x/" }).jmapUrl, "https://m.x");
    assert.equal(readMailConfig({}).hostedBase, "crok.us.com");
    assert.deepEqual(accessHeaders(readMailConfig({})), {});
    assert.deepEqual(accessHeaders(readMailConfig({ MAIL_ACCESS_CLIENT_ID: "i", MAIL_ACCESS_CLIENT_SECRET: "s" })), {
      "CF-Access-Client-Id": "i",
      "CF-Access-Client-Secret": "s",
    });
  });
});

describe("vault", () => {
  const key = randomBytes(32).toString("base64");
  it("round-trips and binds to the user", () => {
    const sealed = sealSecret("hunter2", key, "u1");
    assert.match(sealed, /^v1:/);
    assert.doesNotMatch(sealed, /hunter2/);
    assert.equal(openSecret(sealed, key, "u1"), "hunter2");
    assert.throws(() => openSecret(sealed, key, "u2"));
    assert.throws(() => openSecret(sealed, randomBytes(32).toString("base64"), "u1"));
    assert.throws(() => sealSecret("x", "c2hvcnQ=", "u1"), /32 bytes/);
    assert.equal(randomMailboxSecret().length, 32);
  });
});

type Call = { url: string; init?: RequestInit };
function fakeServer(handler: (body: { methodCalls: [string, Record<string, unknown>, string][] }) => unknown) {
  const calls: Call[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/jmap/session"))
      return new Response(
        JSON.stringify({
          username: "doug@crok.us.com",
          apiUrl: "https://mail.crok.us.com/jmap/",
          downloadUrl: "https://mail.crok.us.com/jmap/download/{accountId}/{blobId}/{name}?accept={type}",
          uploadUrl: "https://mail.crok.us.com/jmap/upload/{accountId}/",
          primaryAccounts: { "urn:ietf:params:jmap:mail": "c" },
          capabilities: { "urn:ietf:params:jmap:core": { maxSizeUpload: 1000 } },
        }),
      );
    return new Response(JSON.stringify(handler(JSON.parse(String(init?.body)))));
  };
  return { calls, f };
}

describe("jmap client", () => {
  it("rebases session URLs onto the tunnel and fills templates", () => {
    assert.equal(rebase("https://mail.crok.us.com/jmap/?a=1", "https://tunnel.x"), "https://tunnel.x/jmap/?a=1");
    assert.equal(fillTemplate("/d/{accountId}/{name}", { accountId: "c", name: "a b.pdf" }), "/d/c/a%20b.pdf");
  });

  it("lists in query order with auth + access headers", async () => {
    const { calls, f } = fakeServer(() => ({
      methodResponses: [
        ["Email/query", { ids: ["2", "1"], total: 2, position: 0 }, "q"],
        [
          "Email/get",
          {
            list: [
              { id: "1", subject: "old", keywords: { $seen: true }, mailboxIds: { a: true }, from: [{ email: "a@x.com" }] },
              { id: "2", subject: "new", keywords: {}, mailboxIds: { a: true }, from: [{ name: "B", email: "b@x.com" }] },
            ],
          },
          "g",
        ],
      ],
    }));
    const c = new JmapClient({ baseUrl: "https://tunnel.x", username: "doug@crok.us.com", secret: "s", headers: { "CF-Access-Client-Id": "i" }, fetch: f });
    const page = await c.list({ mailboxId: "a", search: " panel " });
    assert.deepEqual(page.items.map((m) => [m.id, m.unread]), [["2", true], ["1", false]]);
    assert.equal(page.total, 2);
    assert.equal(calls[1].url, "https://tunnel.x/jmap/");
    const h = calls[1].init?.headers as Record<string, string>;
    assert.match(h.authorization, /^Basic /);
    assert.equal(h["CF-Access-Client-Id"], "i");
    const body = JSON.parse(String(calls[1].init?.body));
    assert.deepEqual(body.methodCalls[0][1].filter, { inMailbox: "a", text: "panel" });
  });

  it("maps 401 to a sign-in error and network failure to unreachable", async () => {
    const c401 = new JmapClient({ baseUrl: "https://t.x", username: "u", secret: "s", fetch: async () => new Response("", { status: 401 }) });
    await assert.rejects(c401.getSession(), (e: unknown) => e instanceof JmapError && e.status === 401);
    const down = new JmapClient({ baseUrl: "https://t.x", username: "u", secret: "s", fetch: async () => { throw new Error("ECONNREFUSED"); } });
    await assert.rejects(down.getSession(), /could not reach/);
  });

  it("refuses oversize uploads before sending", async () => {
    const { f } = fakeServer(() => ({}));
    const c = new JmapClient({ baseUrl: "https://t.x", username: "u", secret: "s", fetch: f });
    await assert.rejects(c.upload(new Uint8Array(2000), "x/y"), /too large/);
  });
});

describe("admin provisioning", () => {
  it("reports a taken name so CROK can try the next one", async () => {
    const f = async () =>
      new Response(
        JSON.stringify({
          methodResponses: [["x:Account/set", { notCreated: { a: { type: "primaryKeyViolation", properties: ["email"] } } }, "c"]],
        }),
      );
    const r = await createMailbox({ baseUrl: "https://t.x", user: "p", secret: "s", fetch: f }, {
      domainId: "b",
      localPart: "doug",
      displayName: "Doug",
      secret: "x",
    });
    assert.deepEqual(r, { ok: false, taken: true, reason: "primaryKeyViolation" });
  });
});
