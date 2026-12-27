import type { MailAdapter, OutgoingMessage } from "../adapter";
import type { FetchLike, Address, Mailbox, MessageDetail, MessagePage, MessageSummary } from "../jmap";

/**
 * Microsoft 365 mail through Microsoft Graph (v1.0). Chosen over IMAP/SMTP
 * with XOAUTH2 because it is plain stateless HTTPS,
 * needs no per-mailbox "SMTP AUTH" switch (off by default in M365), threads
 * replies/forwards natively, and has server-side search and folder counts.
 *
 * Errors: 401 -> one forced token refresh and retry; 429/503/504 -> honour
 * Retry-After (wait up to 8 s, max 2 retries) then surface "busy, try in N s";
 * 403 -> permission/consent message.
 * Docs: https://learn.microsoft.com/graph/api/resources/mail-api-overview
 *       https://learn.microsoft.com/graph/throttling
 */

/** Graph accepts inline fileAttachment bodies up to 3 MB; bigger ones need an upload session. */
export const GRAPH_INLINE_MAX = 3 * 1024 * 1024;

export class GraphError extends Error {
  status: number;
  code: string;
  retryAfter?: number;
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export type GraphConfig = {
  token: (force?: boolean) => Promise<string>;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
};

const WELL_KNOWN: [string, string][] = [
  ["inbox", "inbox"],
  ["drafts", "drafts"],
  ["sentitems", "sent"],
  ["archive", "archive"],
  ["junkemail", "junk"],
  ["deleteditems", "trash"],
];

const SUMMARY_SELECT = "id,conversationId,parentFolderId,from,toRecipients,subject,bodyPreview,receivedDateTime,isRead,flag,hasAttachments";

type Rcpt = { emailAddress?: { name?: string; address?: string } };
const addr = (r: Rcpt | undefined): Address | null =>
  r?.emailAddress?.address ? { name: r.emailAddress.name || null, email: r.emailAddress.address.toLowerCase() } : null;
const addrs = (l: Rcpt[] | undefined): Address[] => (l ?? []).map(addr).filter((a): a is Address => !!a);
const rcpts = (l: Address[]) => l.map((a) => ({ emailAddress: { address: a.email, ...(a.name ? { name: a.name } : {}) } }));

function summary(m: Record<string, unknown>): MessageSummary {
  const from = addr(m.from as Rcpt);
  return {
    id: String(m.id),
    threadId: String(m.conversationId ?? m.id),
    mailboxIds: m.parentFolderId ? [String(m.parentFolderId)] : [],
    from: from ? [from] : [],
    to: addrs(m.toRecipients as Rcpt[]),
    subject: String(m.subject ?? ""),
    preview: String(m.bodyPreview ?? ""),
    receivedAt: String(m.receivedDateTime ?? ""),
    size: 0,
    unread: !m.isRead,
    flagged: (m.flag as { flagStatus?: string } | undefined)?.flagStatus === "flagged",
    hasAttachment: !!m.hasAttachments,
  };
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export class GraphAdapter implements MailAdapter {
  readonly kind = "graph";
  private cfg: GraphConfig;
  private f: FetchLike;
  private base: string;
  private sleep: (ms: number) => Promise<void>;
  constructor(cfg: GraphConfig) {
    this.cfg = cfg;
    this.f = cfg.fetch ?? ((i, init) => fetch(i, init));
    this.base = cfg.baseUrl ?? "https://graph.microsoft.com/v1.0";
    this.sleep = cfg.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async req(path: string, init: RequestInit & { json?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
    let forced = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.cfg.token(forced);
      const { json, headers, ...rest } = init;
      const res = await this.f(path.startsWith("http") ? path : `${this.base}${path}`, {
        ...rest,
        headers: {
          authorization: `Bearer ${token}`,
          ...(json !== undefined ? { "content-type": "application/json" } : {}),
          ...(headers ?? {}),
        },
        body: json !== undefined ? JSON.stringify(json) : rest.body,
      }).catch(() => {
        throw new GraphError(503, "unreachable", "CROK could not reach Microsoft 365.");
      });
      if (res.ok) return res;
      if (res.status === 401 && !forced) {
        forced = true;
        continue;
      }
      if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < 2) {
        const wait = Number(res.headers.get("retry-after") ?? 2);
        if (wait <= 8) {
          await this.sleep(Math.max(1, wait) * 1000);
          continue;
        }
      }
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      const code = body.error?.code ?? String(res.status);
      if (res.status === 429 || res.status === 503 || res.status === 504) {
        const s = Number(res.headers.get("retry-after") ?? 30) || 30;
        throw new GraphError(429, "throttled", `Microsoft 365 is busy. Try again in ${s} seconds.`, s);
      }
      if (res.status === 401) throw new GraphError(401, code, "Your Microsoft sign-in expired. Connect again from ME > Inbox.");
      if (res.status === 403)
        throw new GraphError(403, code, "Microsoft 365 refused access. Your admin may need to grant CROK the Mail permissions (admin consent).");
      if (res.status === 404) throw new GraphError(404, code, "That item is gone.");
      throw new GraphError(res.status, code, `Microsoft 365 error: ${body.error?.message ?? code}`.slice(0, 300));
    }
  }

  private async json<T>(path: string, init?: RequestInit & { json?: unknown; headers?: Record<string, string> }): Promise<T> {
    const res = await this.req(path, init);
    if (res.status === 202 || res.status === 204) return {} as T;
    return (await res.json()) as T;
  }

  async verify() {
    await this.json("/me?$select=id,mail,userPrincipalName");
  }

  async me(): Promise<{ id: string; mail: string; upn: string; name: string }> {
    const m = await this.json<{ id: string; mail?: string; userPrincipalName?: string; displayName?: string }>(
      "/me?$select=id,mail,userPrincipalName,displayName",
    );
    return { id: m.id, mail: (m.mail || m.userPrincipalName || "").toLowerCase(), upn: m.userPrincipalName ?? "", name: m.displayName ?? "" };
  }

  async mailboxes(): Promise<Mailbox[]> {
    const [list, ...known] = await Promise.all([
      this.json<{ value: Record<string, unknown>[] }>(
        "/me/mailFolders?$top=100&$select=id,displayName,parentFolderId,unreadItemCount,totalItemCount",
      ),
      ...WELL_KNOWN.map(([wk]) => this.json<{ id: string }>(`/me/mailFolders/${wk}?$select=id`).catch(() => null)),
    ]);
    const roleById = new Map<string, string>();
    known.forEach((k, i) => k?.id && roleById.set(k.id, WELL_KNOWN[i][1]));
    return list.value.map((m, i) => ({
      id: String(m.id),
      name: String(m.displayName ?? ""),
      role: roleById.get(String(m.id)) ?? null,
      parentId: null,
      unread: Number(m.unreadItemCount ?? 0),
      total: Number(m.totalItemCount ?? 0),
      sortOrder: i,
    }));
  }

  async list(opts: { mailboxId?: string; search?: string; position?: number; limit?: number }): Promise<MessagePage> {
    const top = Math.min(Math.max(opts.limit ?? 50, 1), 100);
    const q = opts.search?.trim();
    if (q) {
      // $search covers all folders; Graph does not allow $skip/$orderby/$count with it.
      const r = await this.json<{ value: Record<string, unknown>[] }>(
        `/me/messages?$search=${encodeURIComponent(`"${q.replace(/"/g, "")}"`)}&$top=${top}&$select=${SUMMARY_SELECT}`,
      );
      const items = r.value.map(summary);
      return { items, total: items.length, position: 0 };
    }
    const folder = opts.mailboxId ? encodeURIComponent(opts.mailboxId) : "inbox";
    const pos = opts.position ?? 0;
    const r = await this.json<{ value: Record<string, unknown>[]; "@odata.count"?: number }>(
      `/me/mailFolders/${folder}/messages?$top=${top}&$skip=${pos}&$orderby=receivedDateTime desc&$count=true&$select=${SUMMARY_SELECT}`,
    );
    const items = r.value.map(summary);
    return { items, total: Number(r["@odata.count"] ?? pos + items.length), position: pos };
  }

  async get(id: string): Promise<MessageDetail | null> {
    const enc = encodeURIComponent(id);
    const [m, atts] = await Promise.all([
      this.json<Record<string, unknown>>(
        `/me/messages/${enc}?$select=${SUMMARY_SELECT},ccRecipients,bccRecipients,replyTo,internetMessageId,sentDateTime,body`,
        { headers: { Prefer: 'outlook.body-content-type="html"' } },
      ),
      this.json<{ value: Record<string, unknown>[] }>(`/me/messages/${enc}/attachments?$select=id,name,contentType,size,isInline`),
    ]).catch((e) => {
      if (e instanceof GraphError && e.status === 404) return [null, null] as const;
      throw e;
    });
    if (!m || !atts) return null;
    const body = (m.body ?? {}) as { contentType?: string; content?: string };
    const html = body.contentType === "html" ? String(body.content ?? "") : null;
    return {
      ...summary(m),
      cc: addrs(m.ccRecipients as Rcpt[]),
      bcc: addrs(m.bccRecipients as Rcpt[]),
      replyTo: addrs(m.replyTo as Rcpt[]),
      messageId: m.internetMessageId ? [String(m.internetMessageId)] : [],
      references: [],
      sentAt: (m.sentDateTime as string | null) ?? null,
      text: html ? htmlToText(html) : String(body.content ?? ""),
      html,
      attachments: atts.value
        .filter((a) => a["@odata.type"] === undefined || a["@odata.type"] === "#microsoft.graph.fileAttachment")
        .map((a) => ({
          blobId: String(a.id),
          name: String(a.name ?? "attachment"),
          type: String(a.contentType ?? "application/octet-stream"),
          size: Number(a.size ?? 0),
          inline: !!a.isInline,
          cid: null,
        })),
    };
  }

  async setKeywords(ids: string[], patch: { seen?: boolean; flagged?: boolean }) {
    const json: Record<string, unknown> = {};
    if (patch.seen !== undefined) json.isRead = patch.seen;
    if (patch.flagged !== undefined) json.flag = { flagStatus: patch.flagged ? "flagged" : "notFlagged" };
    for (const id of ids) await this.req(`/me/messages/${encodeURIComponent(id)}`, { method: "PATCH", json });
  }

  async move(ids: string[], mailboxId: string) {
    for (const id of ids) await this.req(`/me/messages/${encodeURIComponent(id)}/move`, { method: "POST", json: { destinationId: mailboxId } });
  }

  async destroy(ids: string[]) {
    // Graph DELETE moves to Deleted Items' recoverable store; Inbox "delete" in the UI moves to Trash first.
    for (const id of ids) await this.req(`/me/messages/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  async download(messageId: string, attachmentId: string) {
    const a = await this.json<{ name?: string; contentType?: string; contentBytes?: string; "@odata.type"?: string }>(
      `/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    );
    if (!a.contentBytes) throw new GraphError(400, "notFile", "That attachment can't be downloaded here (it is an Outlook item or link).");
    return { bytes: new Uint8Array(Buffer.from(a.contentBytes, "base64")), name: a.name ?? "attachment", type: a.contentType ?? "application/octet-stream" };
  }

  private fileAttachment(name: string, type: string, bytes: Uint8Array) {
    if (bytes.byteLength > GRAPH_INLINE_MAX) throw new GraphError(413, "tooLarge", `${name} is over 3 MB; large Microsoft 365 attachments are not supported yet.`);
    // Inline fileAttachment JSON is limited to ~3 MB per request.
    // TODO(mail-graph): larger files need an upload session (POST /me/messages/{id}/attachments/createUploadSession).
    return { "@odata.type": "#microsoft.graph.fileAttachment", name, contentType: type || "application/octet-stream", contentBytes: Buffer.from(bytes).toString("base64") };
  }

  async send(msg: OutgoingMessage) {
    const message = {
      subject: msg.subject,
      body: { contentType: "Text", content: msg.text },
      toRecipients: rcpts(msg.to),
      ccRecipients: rcpts(msg.cc),
      bccRecipients: rcpts(msg.bcc),
    };
    if (!msg.source) {
      const attachments = msg.uploads.map((u) => this.fileAttachment(u.name, u.type, u.bytes));
      for (const fw of msg.forwards) {
        const d = await this.download(fw.messageId, fw.attachmentId);
        attachments.push(this.fileAttachment(d.name, d.type, d.bytes));
      }
      await this.req("/me/sendMail", { method: "POST", json: { message: { ...message, attachments }, saveToSentItems: true } });
      return { id: "" };
    }
    // Reply / reply-all / forward: create Outlook's own draft so the thread and headers are right,
    // replace its body with what the person wrote (which already quotes the original), then send.
    const action = msg.source.kind === "reply" ? "createReply" : msg.source.kind === "replyAll" ? "createReplyAll" : "createForward";
    const draft = await this.json<{ id: string }>(`/me/messages/${encodeURIComponent(msg.source.id)}/${action}`, { method: "POST", json: {} });
    const did = encodeURIComponent(draft.id);
    try {
      await this.req(`/me/messages/${did}`, { method: "PATCH", json: message });
      if (msg.source.kind === "forward") {
        // createForward copies every original attachment; drop the ones the person removed.
        const keep = new Set(msg.forwards.map((f) => f.name));
        const on = await this.json<{ value: { id: string; name: string; isInline?: boolean }[] }>(`/me/messages/${did}/attachments?$select=id,name,isInline`);
        for (const a of on.value) if (!a.isInline && !keep.has(a.name)) await this.req(`/me/messages/${did}/attachments/${encodeURIComponent(a.id)}`, { method: "DELETE" });
      }
      for (const u of msg.uploads) await this.req(`/me/messages/${did}/attachments`, { method: "POST", json: this.fileAttachment(u.name, u.type, u.bytes) });
      await this.req(`/me/messages/${did}/send`, { method: "POST" });
    } catch (e) {
      await this.req(`/me/messages/${did}`, { method: "DELETE" }).catch(() => undefined);
      throw e;
    }
    return { id: draft.id };
  }
}
