/**
 * Minimal JMAP (RFC 8620 / RFC 8621) mail client for CROK's ME > Inbox.
 *
 * Server-only in practice (it carries the user's mailbox credential), but it is
 * plain `fetch` with no Node imports so it can be unit-tested with a fake
 * fetch. Stalwart is the target server; nothing here is Stalwart-specific
 * except that the session's absolute URLs are rebased onto `baseUrl`, because
 * Stalwart publishes its public hostname and CROK reaches it through a tunnel.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type JmapConfig = {
  /** e.g. https://mail-api-lab.crok.us.com (no trailing slash needed). */
  baseUrl: string;
  /** Mailbox login, e.g. user@example.com. */
  username: string;
  /** Mailbox password or (preferred) a Stalwart app password. */
  secret: string;
  /** Extra headers on every request, e.g. Cloudflare Access service token. */
  headers?: Record<string, string>;
  fetch?: FetchLike;
  timeoutMs?: number;
};

export type MailSession = {
  accountId: string;
  username: string;
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  maxSizeUpload: number;
};

export type Mailbox = {
  id: string;
  name: string;
  role: string | null;
  parentId: string | null;
  unread: number;
  total: number;
  sortOrder: number;
};

export type Address = { name: string | null; email: string };

export type MessageSummary = {
  id: string;
  threadId: string;
  mailboxIds: string[];
  from: Address[];
  to: Address[];
  subject: string;
  preview: string;
  receivedAt: string;
  size: number;
  unread: boolean;
  flagged: boolean;
  hasAttachment: boolean;
};

export type Attachment = {
  blobId: string;
  name: string;
  type: string;
  size: number;
  inline: boolean;
  cid: string | null;
};

export type MessageDetail = MessageSummary & {
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  messageId: string[];
  references: string[];
  sentAt: string | null;
  text: string;
  html: string | null;
  attachments: Attachment[];
};

export type MessagePage = { items: MessageSummary[]; total: number; position: number };

export class JmapError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

const CORE = "urn:ietf:params:jmap:core";
const MAIL = "urn:ietf:params:jmap:mail";
const SUBMISSION = "urn:ietf:params:jmap:submission";

type Invocation = [string, Record<string, unknown>, string];

function basic(username: string, secret: string): string {
  const raw = `${username}:${secret}`;
  const b64 =
    typeof Buffer !== "undefined" ? Buffer.from(raw, "utf8").toString("base64") : btoa(unescape(encodeURIComponent(raw)));
  return `Basic ${b64}`;
}

/** Keep the path/query of a session URL but force our base origin (tunnel). */
export function rebase(url: string, baseUrl: string): string {
  const base = new URL(baseUrl);
  try {
    const u = new URL(url, base);
    return `${base.origin}${u.pathname}${u.search}`;
  } catch {
    return `${base.origin}${url.startsWith("/") ? "" : "/"}${url}`;
  }
}

/** Fill a JMAP URI template ({accountId}, {blobId}, ...). */
export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_m, key: string) => encodeURIComponent(values[key] ?? ""));
}

const SUMMARY_PROPS = [
  "id",
  "threadId",
  "mailboxIds",
  "from",
  "to",
  "subject",
  "preview",
  "receivedAt",
  "size",
  "keywords",
  "hasAttachment",
];

function addrs(v: unknown): Address[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((a): a is { name?: string | null; email?: string } => !!a && typeof a === "object")
    .map((a) => ({ name: a.name ?? null, email: String(a.email ?? "") }))
    .filter((a) => a.email);
}

function summary(e: Record<string, unknown>): MessageSummary {
  const keywords = (e.keywords ?? {}) as Record<string, boolean>;
  return {
    id: String(e.id),
    threadId: String(e.threadId ?? ""),
    mailboxIds: Object.keys((e.mailboxIds ?? {}) as Record<string, boolean>),
    from: addrs(e.from),
    to: addrs(e.to),
    subject: String(e.subject ?? ""),
    preview: String(e.preview ?? ""),
    receivedAt: String(e.receivedAt ?? ""),
    size: Number(e.size ?? 0),
    unread: !keywords.$seen,
    flagged: !!keywords.$flagged,
    hasAttachment: !!e.hasAttachment,
  };
}

export type SendInput = {
  from: Address;
  to: Address[];
  cc?: Address[];
  bcc?: Address[];
  subject: string;
  text: string;
  inReplyTo?: string[];
  references?: string[];
  attachments?: { blobId: string; name: string; type: string; size: number }[];
};

export class JmapClient {
  private cfg: JmapConfig;
  private f: FetchLike;
  private session: MailSession | null = null;

  constructor(cfg: JmapConfig) {
    this.cfg = cfg;
    this.f = cfg.fetch ?? ((input, init) => fetch(input, init));
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return { authorization: basic(this.cfg.username, this.cfg.secret), ...(this.cfg.headers ?? {}), ...(extra ?? {}) };
  }

  private async http(url: string, init: RequestInit = {}): Promise<Response> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.cfg.timeoutMs ?? 15_000);
    try {
      const res = await this.f(url, { ...init, signal: ctl.signal, redirect: "manual" });
      if (res.status === 401 || res.status === 403) throw new JmapError("The mail server rejected the mailbox sign-in.", 401);
      if (res.status >= 300 && res.status < 400)
        throw new JmapError("The mail server redirected the request (check the tunnel / Access token).", 502);
      return res;
    } catch (err) {
      if (err instanceof JmapError) throw err;
      throw new JmapError("CROK could not reach the mail server.", 503);
    } finally {
      clearTimeout(timer);
    }
  }

  async getSession(): Promise<MailSession> {
    if (this.session) return this.session;
    const res = await this.http(`${this.cfg.baseUrl.replace(/\/$/, "")}/jmap/session`, { headers: this.headers() });
    if (!res.ok) throw new JmapError(`Mail session failed (${res.status}).`, 502);
    const s = (await res.json()) as Record<string, unknown>;
    const primary = (s.primaryAccounts ?? {}) as Record<string, string>;
    const accountId = primary[MAIL];
    if (!accountId) throw new JmapError("This mailbox has no JMAP mail account.", 502);
    const caps = (s.capabilities ?? {}) as Record<string, Record<string, unknown>>;
    this.session = {
      accountId,
      username: String(s.username ?? this.cfg.username),
      apiUrl: rebase(String(s.apiUrl), this.cfg.baseUrl),
      downloadUrl: rebase(String(s.downloadUrl), this.cfg.baseUrl).replace(/%7B/gi, "{").replace(/%7D/gi, "}"),
      uploadUrl: rebase(String(s.uploadUrl), this.cfg.baseUrl).replace(/%7B/gi, "{").replace(/%7D/gi, "}"),
      maxSizeUpload: Number(caps[CORE]?.maxSizeUpload ?? 50_000_000),
    };
    return this.session;
  }

  async call(methodCalls: Invocation[], using: string[] = [CORE, MAIL]): Promise<Invocation[]> {
    const s = await this.getSession();
    const res = await this.http(s.apiUrl, {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ using, methodCalls }),
    });
    if (!res.ok) throw new JmapError(`Mail request failed (${res.status}).`, 502);
    const body = (await res.json()) as { methodResponses?: Invocation[] };
    const out = body.methodResponses ?? [];
    const failed = out.find(([name]) => name === "error");
    if (failed) throw new JmapError(`Mail server error: ${String(failed[1].type ?? "unknown")}`, 502);
    return out;
  }

  private static pick(responses: Invocation[], tag: string): Record<string, unknown> {
    const hit = responses.find(([, , t]) => t === tag);
    if (!hit) throw new JmapError("Mail server sent an incomplete reply.", 502);
    return hit[1];
  }

  async mailboxes(): Promise<Mailbox[]> {
    const { accountId } = await this.getSession();
    const r = await this.call([
      [
        "Mailbox/get",
        { accountId, properties: ["name", "role", "parentId", "unreadEmails", "totalEmails", "sortOrder"] },
        "m",
      ],
    ]);
    const list = (JmapClient.pick(r, "m").list ?? []) as Record<string, unknown>[];
    return list.map((m) => ({
      id: String(m.id),
      name: String(m.name ?? ""),
      role: (m.role as string | null) ?? null,
      parentId: (m.parentId as string | null) ?? null,
      unread: Number(m.unreadEmails ?? 0),
      total: Number(m.totalEmails ?? 0),
      sortOrder: Number(m.sortOrder ?? 0),
    }));
  }

  async list(opts: { mailboxId?: string; search?: string; position?: number; limit?: number }): Promise<MessagePage> {
    const { accountId } = await this.getSession();
    const filter: Record<string, unknown> = {};
    if (opts.mailboxId) filter.inMailbox = opts.mailboxId;
    if (opts.search?.trim()) filter.text = opts.search.trim();
    const r = await this.call([
      [
        "Email/query",
        {
          accountId,
          filter,
          sort: [{ property: "receivedAt", isAscending: false }],
          position: opts.position ?? 0,
          limit: Math.min(Math.max(opts.limit ?? 50, 1), 100),
          calculateTotal: true,
          collapseThreads: false,
        },
        "q",
      ],
      [
        "Email/get",
        { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: SUMMARY_PROPS },
        "g",
      ],
    ]);
    const q = JmapClient.pick(r, "q");
    const list = (JmapClient.pick(r, "g").list ?? []) as Record<string, unknown>[];
    const order = new Map(((q.ids ?? []) as string[]).map((id, i) => [id, i]));
    const items = list.map(summary).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    return { items, total: Number(q.total ?? items.length), position: Number(q.position ?? 0) };
  }

  async get(id: string): Promise<MessageDetail | null> {
    const { accountId } = await this.getSession();
    const r = await this.call([
      [
        "Email/get",
        {
          accountId,
          ids: [id],
          properties: [
            ...SUMMARY_PROPS,
            "cc",
            "bcc",
            "replyTo",
            "messageId",
            "references",
            "sentAt",
            "textBody",
            "htmlBody",
            "attachments",
            "bodyValues",
          ],
          fetchTextBodyValues: true,
          fetchHTMLBodyValues: true,
          maxBodyValueBytes: 1_000_000,
          bodyProperties: ["partId", "blobId", "size", "name", "type", "disposition", "cid"],
        },
        "g",
      ],
    ]);
    const e = ((JmapClient.pick(r, "g").list ?? []) as Record<string, unknown>[])[0];
    if (!e) return null;
    const values = (e.bodyValues ?? {}) as Record<string, { value?: string }>;
    const join = (parts: unknown) =>
      ((parts ?? []) as { partId?: string; type?: string }[])
        .map((p) => (p.partId ? values[p.partId]?.value ?? "" : ""))
        .join("\n");
    const htmlParts = ((e.htmlBody ?? []) as { type?: string }[]).filter((p) => p.type === "text/html");
    const atts = ((e.attachments ?? []) as Record<string, unknown>[]).map((a) => ({
      blobId: String(a.blobId),
      name: String(a.name ?? "attachment"),
      type: String(a.type ?? "application/octet-stream"),
      size: Number(a.size ?? 0),
      inline: a.disposition === "inline" && !!a.cid,
      cid: (a.cid as string | null) ?? null,
    }));
    return {
      ...summary(e),
      cc: addrs(e.cc),
      bcc: addrs(e.bcc),
      replyTo: addrs(e.replyTo),
      messageId: (e.messageId as string[] | null) ?? [],
      references: (e.references as string[] | null) ?? [],
      sentAt: (e.sentAt as string | null) ?? null,
      text: join(e.textBody),
      html: htmlParts.length ? join(htmlParts) : null,
      attachments: atts,
    };
  }

  async setKeywords(ids: string[], patch: { seen?: boolean; flagged?: boolean }): Promise<void> {
    const { accountId } = await this.getSession();
    const update: Record<string, Record<string, boolean | null>> = {};
    for (const id of ids) {
      const p: Record<string, boolean | null> = {};
      if (patch.seen !== undefined) p["keywords/$seen"] = patch.seen ? true : null;
      if (patch.flagged !== undefined) p["keywords/$flagged"] = patch.flagged ? true : null;
      update[id] = p;
    }
    const r = await this.call([["Email/set", { accountId, update }, "s"]]);
    const res = JmapClient.pick(r, "s");
    if (res.notUpdated && Object.keys(res.notUpdated as object).length) throw new JmapError("Could not update the message.");
  }

  async move(ids: string[], mailboxId: string): Promise<void> {
    const { accountId } = await this.getSession();
    const update: Record<string, unknown> = {};
    for (const id of ids) update[id] = { mailboxIds: { [mailboxId]: true } };
    const r = await this.call([["Email/set", { accountId, update }, "s"]]);
    const res = JmapClient.pick(r, "s");
    if (res.notUpdated && Object.keys(res.notUpdated as object).length) throw new JmapError("Could not move the message.");
  }

  async destroy(ids: string[]): Promise<void> {
    const { accountId } = await this.getSession();
    const r = await this.call([["Email/set", { accountId, destroy: ids }, "s"]]);
    const res = JmapClient.pick(r, "s");
    if (res.notDestroyed && Object.keys(res.notDestroyed as object).length) throw new JmapError("Could not delete the message.");
  }

  async upload(bytes: Uint8Array, type: string): Promise<{ blobId: string; size: number; type: string }> {
    const s = await this.getSession();
    if (bytes.byteLength > s.maxSizeUpload) throw new JmapError("That attachment is too large for the mail server.", 413);
    const res = await this.http(fillTemplate(s.uploadUrl, { accountId: s.accountId }), {
      method: "POST",
      headers: this.headers({ "content-type": type || "application/octet-stream" }),
      body: bytes as unknown as BodyInit,
    });
    if (!res.ok) throw new JmapError(`Attachment upload failed (${res.status}).`);
    const j = (await res.json()) as { blobId: string; size: number; type: string };
    return { blobId: j.blobId, size: Number(j.size), type: j.type };
  }

  async download(blobId: string, name: string, type: string): Promise<Uint8Array> {
    const s = await this.getSession();
    const url = fillTemplate(s.downloadUrl, { accountId: s.accountId, blobId, name, type });
    const res = await this.http(url, { headers: this.headers() });
    if (!res.ok) throw new JmapError(`Attachment download failed (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Create the message in Drafts, submit it, and move it to Sent on success. */
  async send(input: SendInput): Promise<{ emailId: string }> {
    const { accountId } = await this.getSession();
    const boxes = await this.mailboxes();
    const drafts = boxes.find((m) => m.role === "drafts");
    const sent = boxes.find((m) => m.role === "sent");
    if (!drafts) throw new JmapError("This mailbox has no Drafts folder.");
    const idr = await this.call([["Identity/get", { accountId }, "i"]], [CORE, MAIL, SUBMISSION]);
    const identities = (JmapClient.pick(idr, "i").list ?? []) as { id: string; email: string }[];
    const identity =
      identities.find((i) => i.email.toLowerCase() === input.from.email.toLowerCase()) ?? identities[0];
    if (!identity) throw new JmapError("This mailbox has no sending identity.");

    const email: Record<string, unknown> = {
      mailboxIds: { [drafts.id]: true },
      keywords: { $draft: true, $seen: true },
      from: [input.from],
      to: input.to,
      subject: input.subject,
      bodyValues: { body: { value: input.text } },
      textBody: [{ partId: "body", type: "text/plain" }],
    };
    if (input.cc?.length) email.cc = input.cc;
    if (input.bcc?.length) email.bcc = input.bcc;
    if (input.inReplyTo?.length) email.inReplyTo = input.inReplyTo;
    if (input.references?.length) email.references = input.references;
    if (input.attachments?.length)
      email.attachments = input.attachments.map((a) => ({
        blobId: a.blobId,
        name: a.name,
        type: a.type,
        size: a.size,
        disposition: "attachment",
      }));

    const onSuccess: Record<string, unknown> = { "keywords/$draft": null };
    if (sent) {
      onSuccess[`mailboxIds/${drafts.id}`] = null;
      onSuccess[`mailboxIds/${sent.id}`] = true;
    }
    const r = await this.call(
      [
        ["Email/set", { accountId, create: { draft: email } }, "e"],
        [
          "EmailSubmission/set",
          {
            accountId,
            create: { sub: { identityId: identity.id, emailId: "#draft" } },
            onSuccessUpdateEmail: { "#sub": onSuccess },
          },
          "s",
        ],
      ],
      [CORE, MAIL, SUBMISSION],
    );
    const created = JmapClient.pick(r, "e");
    const draftId = ((created.created ?? {}) as Record<string, { id: string }>).draft?.id;
    if (!draftId) throw new JmapError("The mail server would not accept that message.", 400);
    const sub = JmapClient.pick(r, "s");
    if (sub.notCreated && Object.keys(sub.notCreated as object).length) {
      const why = (sub.notCreated as Record<string, { description?: string }>).sub?.description;
      throw new JmapError(`The mail server would not send it${why ? `: ${why}` : "."}`, 400);
    }
    return { emailId: draftId };
  }
}
