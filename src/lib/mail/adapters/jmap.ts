import type { MailAdapter, OutgoingMessage } from "../adapter";
import { JmapClient, type JmapConfig } from "../jmap";

/** CROK-hosted Stalwart (and any JMAP server). Thin wrapper over JmapClient. */
export class JmapAdapter implements MailAdapter {
  readonly kind = "jmap";
  private c: JmapClient;
  constructor(cfg: JmapConfig) {
    this.c = new JmapClient(cfg);
  }
  async verify() {
    await this.c.getSession();
  }
  mailboxes() {
    return this.c.mailboxes();
  }
  list(opts: { mailboxId?: string; search?: string; position?: number; limit?: number }) {
    // JMAP searches every folder at once.
    return this.c.list(opts.search?.trim() ? { ...opts, mailboxId: undefined } : opts);
  }
  get(id: string) {
    return this.c.get(id);
  }
  setKeywords(ids: string[], patch: { seen?: boolean; flagged?: boolean }) {
    return this.c.setKeywords(ids, patch);
  }
  move(ids: string[], mailboxId: string) {
    return this.c.move(ids, mailboxId);
  }
  destroy(ids: string[]) {
    return this.c.destroy(ids);
  }
  async download(messageId: string, attachmentId: string) {
    const m = await this.c.get(messageId);
    const att = m?.attachments.find((a) => a.blobId === attachmentId);
    if (!att) throw new Error("That attachment is not on this message.");
    return { bytes: await this.c.download(att.blobId, att.name, att.type), name: att.name, type: att.type };
  }
  async send(msg: OutgoingMessage) {
    const attachments: { blobId: string; name: string; type: string; size: number }[] = [];
    for (const f of msg.forwards) {
      // Blob ids on the same account can be reused directly; confirm it belongs to the source message.
      const m = await this.c.get(f.messageId);
      if (!m?.attachments.some((a) => a.blobId === f.attachmentId)) throw new Error("A forwarded attachment is gone.");
      attachments.push({ blobId: f.attachmentId, name: f.name, type: f.type, size: f.size });
    }
    for (const u of msg.uploads) {
      const up = await this.c.upload(u.bytes, u.type);
      attachments.push({ blobId: up.blobId, name: u.name, type: u.type || up.type, size: up.size });
    }
    const r = await this.c.send({ ...msg, attachments });
    return { id: r.emailId };
  }
}
