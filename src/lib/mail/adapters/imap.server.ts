import { assertLiveSideEffect } from "../../demo/demo.server.ts";
import { ImapFlow, type ListResponse, type MessageStructureObject } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import type { MailAdapter, OutgoingMessage } from "../adapter";
import type { Address, Mailbox, MessageDetail, MessagePage, MessageSummary } from "../jmap";
import { PIN_MISMATCH, isPinFailure, pinnedTlsOptions, type PinnedCert } from "../tls-pin.ts";

/**
 * Generic IMAP + SMTP adapter (imapflow, nodemailer, mailparser). Works with
 * most hosts: cPanel/Dovecot, Fastmail, Zoho, IONOS, GoDaddy, Proton Bridge,
 * Stalwart, and (with an app password or XOAUTH2 token) Microsoft 365 / Gmail.
 *
 * Ids: mailbox id = IMAP path; message id = encodeURIComponent(path) + ":" + UID;
 * attachment id = index in the parsed message.
 * One short-lived connection per server call.
 */

export type ImapAuth = { user: string; pass: string } | { user: string; accessToken: string };

export type ImapAdapterConfig = {
  imap: { host: string; port: number; security: "tls" | "starttls" };
  smtp: { host: string; port: number; security: "tls" | "starttls" };
  auth: ImapAuth;
  /** Tests/lab only. Production always verifies certificates. */
  allowSelfSigned?: boolean;
  /**
   * Pinned certificates (Proton Mail Bridge). When set, each connection
   * accepts only that exact certificate, and allowSelfSigned is ignored.
   */
  pin?: { imap: PinnedCert; smtp: PinnedCert };
  timeoutMs?: number;
};

/**
 * TLS certificate check: verified unless the caller allows a self-signed certificate.
 * A pinned certificate wins over both: only that exact certificate is accepted.
 */
export function tlsOptions(allowSelfSigned: boolean | undefined, pin?: PinnedCert): ReturnType<typeof pinnedTlsOptions> | { rejectUnauthorized: boolean } {
  if (pin) return pinnedTlsOptions(pin);
  return { rejectUnauthorized: !allowSelfSigned };
}

const ROLE_BY_USE: Record<string, string> = {
  "\\Inbox": "inbox",
  "\\Sent": "sent",
  "\\Drafts": "drafts",
  "\\Trash": "trash",
  "\\Junk": "junk",
  "\\Archive": "archive",
};

export function messageId(path: string, uid: number): string {
  return `${encodeURIComponent(path)}:${uid}`;
}
export function parseMessageId(id: string): { path: string; uid: number } {
  const i = id.lastIndexOf(":");
  const uid = Number(id.slice(i + 1));
  if (i < 1 || !Number.isInteger(uid) || uid < 1) throw new Error("Bad message id.");
  return { path: decodeURIComponent(id.slice(0, i)), uid };
}

function roleOf(box: ListResponse): string | null {
  if (box.path.toUpperCase() === "INBOX") return "inbox";
  return (box.specialUse && ROLE_BY_USE[box.specialUse]) || null;
}

function hasAttachment(s: MessageStructureObject | undefined): boolean {
  if (!s) return false;
  if (s.disposition === "attachment") return true;
  return (s.childNodes ?? []).some(hasAttachment);
}

function envAddrs(list: { name?: string; address?: string }[] | undefined): Address[] {
  return (list ?? []).filter((a) => a.address).map((a) => ({ name: a.name || null, email: String(a.address).toLowerCase() }));
}
function parsedAddrs(v: AddressObject | AddressObject[] | undefined): Address[] {
  const objs = Array.isArray(v) ? v : v ? [v] : [];
  return objs.flatMap((o) => o.value).filter((a) => a.address).map((a) => ({ name: a.name || null, email: String(a.address).toLowerCase() }));
}
function refs(v: string | string[] | undefined): string[] {
  return Array.isArray(v) ? v : v ? v.split(/\s+/).filter(Boolean) : [];
}

export class ImapAdapter implements MailAdapter {
  readonly kind = "imap";
  private cfg: ImapAdapterConfig;
  constructor(cfg: ImapAdapterConfig) {
    this.cfg = cfg;
  }

  private async withClient<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    const { imap, auth } = this.cfg;
    const c = new ImapFlow({
      host: imap.host,
      port: imap.port,
      secure: imap.security === "tls",
      doSTARTTLS: imap.security === "starttls" ? true : undefined,
      auth: "accessToken" in auth ? { user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass },
      logger: false,
      tls: tlsOptions(this.cfg.allowSelfSigned, this.cfg.pin?.imap),
      connectionTimeout: this.cfg.timeoutMs ?? 15_000,
      greetingTimeout: this.cfg.timeoutMs ?? 15_000,
      socketTimeout: 60_000,
    });
    try {
      await c.connect();
    } catch (e) {
      const msg = String((e as { authenticationFailed?: boolean; message?: string })?.message ?? e);
      // A pinned server that shows another certificate fails the TLS handshake, before any sign-in is sent.
      if (this.cfg.pin && (isPinFailure(e) || isPinFailure((e as { cause?: unknown })?.cause))) throw new Error(PIN_MISMATCH);
      if ((e as { authenticationFailed?: boolean })?.authenticationFailed || /auth/i.test(msg))
        throw new Error("The mail server rejected the mailbox sign-in.");
      throw new Error("CROK could not reach the mail server.");
    }
    try {
      return await fn(c);
    } finally {
      await c.logout().catch(() => c.close());
    }
  }

  async verify() {
    await this.withClient(async () => undefined);
  }

  async mailboxes(): Promise<Mailbox[]> {
    return this.withClient(async (c) => {
      const boxes = await c.list({ statusQuery: { messages: true, unseen: true } });
      return boxes
        .filter((b) => !b.flags?.has("\\Noselect") && !b.flags?.has("\\NonExistent"))
        .map((b, i) => ({
          id: b.path,
          name: b.name,
          role: roleOf(b),
          parentId: b.parentPath || null,
          unread: b.status?.unseen ?? 0,
          total: b.status?.messages ?? 0,
          sortOrder: i,
        }));
    });
  }

  async list(opts: { mailboxId?: string; search?: string; position?: number; limit?: number }): Promise<MessagePage> {
    const path = opts.mailboxId || "INBOX";
    const position = opts.position ?? 0;
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
    return this.withClient(async (c) => {
      const lock = await c.getMailboxLock(path, { readOnly: true });
      try {
        const q = opts.search?.trim();
        const found = await c.search(q ? { or: [{ subject: q }, { from: q }, { to: q }, { body: q }] } : { all: true }, { uid: true });
        const uids = (found || []).sort((a, b) => b - a);
        const page = uids.slice(position, position + limit);
        const items: MessageSummary[] = [];
        if (page.length) {
          for await (const m of c.fetch(page, { uid: true, envelope: true, flags: true, bodyStructure: true, size: true, internalDate: true }, { uid: true })) {
            const env = m.envelope;
            items.push({
              id: messageId(path, m.uid),
              threadId: messageId(path, m.uid),
              mailboxIds: [path],
              from: envAddrs(env?.from),
              to: envAddrs(env?.to),
              subject: env?.subject ?? "",
              preview: "",
              receivedAt: new Date(m.internalDate ?? env?.date ?? 0).toISOString(),
              size: m.size ?? 0,
              unread: !m.flags?.has("\\Seen"),
              flagged: !!m.flags?.has("\\Flagged"),
              hasAttachment: hasAttachment(m.bodyStructure),
            });
          }
        }
        const order = new Map(page.map((u, i) => [messageId(path, u), i]));
        items.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
        return { items, total: uids.length, position };
      } finally {
        lock.release();
      }
    });
  }

  private async parsed(c: ImapFlow, id: string): Promise<{ p: ParsedMail; flags: Set<string>; date: Date; size: number } | null> {
    const { path, uid } = parseMessageId(id);
    const lock = await c.getMailboxLock(path, { readOnly: true });
    try {
      const m = await c.fetchOne(String(uid), { uid: true, source: true, flags: true, internalDate: true, size: true }, { uid: true });
      if (!m || !m.source) return null;
      return { p: await simpleParser(m.source), flags: m.flags ?? new Set(), date: new Date(m.internalDate ?? 0), size: m.size ?? 0 };
    } finally {
      lock.release();
    }
  }

  async get(id: string): Promise<MessageDetail | null> {
    return this.withClient(async (c) => {
      const r = await this.parsed(c, id);
      if (!r) return null;
      const { p } = r;
      const { path } = parseMessageId(id);
      return {
        id,
        threadId: id,
        mailboxIds: [path],
        from: parsedAddrs(p.from),
        to: parsedAddrs(p.to),
        cc: parsedAddrs(p.cc),
        bcc: parsedAddrs(p.bcc),
        replyTo: parsedAddrs(p.replyTo),
        subject: p.subject ?? "",
        preview: (p.text ?? "").slice(0, 200),
        receivedAt: r.date.toISOString(),
        sentAt: p.date ? p.date.toISOString() : null,
        size: r.size,
        unread: !r.flags.has("\\Seen"),
        flagged: r.flags.has("\\Flagged"),
        hasAttachment: p.attachments.some((a) => a.contentDisposition !== "inline"),
        messageId: p.messageId ? [p.messageId] : [],
        references: refs(p.references),
        text: p.text ?? "",
        html: typeof p.html === "string" ? p.html : null,
        attachments: p.attachments.map((a, i) => ({
          blobId: String(i),
          name: a.filename || `attachment-${i + 1}`,
          type: a.contentType || "application/octet-stream",
          size: a.size,
          inline: a.contentDisposition === "inline" && !!a.cid,
          cid: a.cid ?? null,
        })),
      };
    });
  }

  private async byMailbox(ids: string[], fn: (c: ImapFlow, path: string, uids: number[]) => Promise<void>) {
    const groups = new Map<string, number[]>();
    for (const id of ids) {
      const { path, uid } = parseMessageId(id);
      groups.set(path, [...(groups.get(path) ?? []), uid]);
    }
    await this.withClient(async (c) => {
      for (const [path, uids] of groups) {
        const lock = await c.getMailboxLock(path);
        try {
          await fn(c, path, uids);
        } finally {
          lock.release();
        }
      }
    });
  }

  async setKeywords(ids: string[], patch: { seen?: boolean; flagged?: boolean }) {
    await this.byMailbox(ids, async (c, _p, uids) => {
      const range = uids.join(",");
      if (patch.seen === true) await c.messageFlagsAdd(range, ["\\Seen"], { uid: true });
      if (patch.seen === false) await c.messageFlagsRemove(range, ["\\Seen"], { uid: true });
      if (patch.flagged === true) await c.messageFlagsAdd(range, ["\\Flagged"], { uid: true });
      if (patch.flagged === false) await c.messageFlagsRemove(range, ["\\Flagged"], { uid: true });
    });
  }

  async move(ids: string[], mailboxId: string) {
    await this.byMailbox(ids, async (c, path, uids) => {
      if (path !== mailboxId) await c.messageMove(uids.join(","), mailboxId, { uid: true });
    });
  }

  async destroy(ids: string[]) {
    await this.byMailbox(ids, async (c, _p, uids) => {
      await c.messageDelete(uids.join(","), { uid: true });
    });
  }

  async download(id: string, attachmentId: string) {
    return this.withClient(async (c) => {
      const r = await this.parsed(c, id);
      const a = r?.p.attachments[Number(attachmentId)];
      if (!a) throw new Error("That attachment is not on this message.");
      return { bytes: new Uint8Array(a.content), name: a.filename || "attachment", type: a.contentType || "application/octet-stream" };
    });
  }

  async send(msg: OutgoingMessage) {
    const attachments: { filename: string; content: Buffer; contentType: string }[] = [];
    for (const f of msg.forwards) {
      const d = await this.download(f.messageId, f.attachmentId);
      attachments.push({ filename: d.name, content: Buffer.from(d.bytes), contentType: d.type });
    }
    for (const u of msg.uploads) attachments.push({ filename: u.name, content: Buffer.from(u.bytes), contentType: u.type || "application/octet-stream" });
    const fmt = (a: Address) => (a.name ? { name: a.name, address: a.email } : a.email);
    const mail = {
      from: fmt(msg.from),
      to: msg.to.map(fmt),
      cc: msg.cc.map(fmt),
      bcc: msg.bcc.map(fmt),
      subject: msg.subject,
      text: msg.text,
      inReplyTo: msg.inReplyTo?.[0],
      references: msg.references,
      attachments,
    };
    const raw = await new MailComposer(mail).compile().build();
    assertLiveSideEffect("Sending mail");
    const { smtp, auth } = this.cfg;
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.security === "tls",
      requireTLS: smtp.security === "starttls",
      auth: "accessToken" in auth ? { type: "OAuth2", user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass },
      tls: tlsOptions(this.cfg.allowSelfSigned, this.cfg.pin?.smtp),
      connectionTimeout: this.cfg.timeoutMs ?? 15_000,
    });
    const envelope = { from: msg.from.email, to: [...msg.to, ...msg.cc, ...msg.bcc].map((a) => a.email) };
    let info;
    try {
      info = await transport.sendMail({ envelope, raw });
    } catch (e) {
      if (this.cfg.pin && isPinFailure(e)) throw new Error(PIN_MISMATCH);
      throw new Error(`The mail server would not send it: ${String((e as Error).message).slice(0, 200)}`);
    }
    // Keep a copy in Sent (most generic hosts do not do this for SMTP submissions).
    await this.withClient(async (c) => {
      const boxes = await c.list();
      const sent = boxes.find((b) => b.specialUse === "\\Sent") ?? boxes.find((b) => /^sent( items| messages)?$/i.test(b.name));
      if (sent) await c.append(sent.path, raw, ["\\Seen"]);
    }).catch(() => undefined);
    return { id: String(info.messageId ?? "") };
  }
}
