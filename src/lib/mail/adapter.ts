import type { Address, Mailbox, MessageDetail, MessagePage } from "./jmap";

/**
 * One interface for every mail provider mode, so ME > Inbox renders the same
 * whatever a company uses. Ids are opaque strings chosen by each adapter.
 */
export type ForwardRef = { messageId: string; attachmentId: string; name: string; type: string; size: number };

export type OutgoingMessage = {
  from: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  text: string;
  inReplyTo?: string[];
  references?: string[];
  uploads: { name: string; type: string; bytes: Uint8Array }[];
  forwards: ForwardRef[];
  /** The message this replies to / forwards (adapter id). Graph uses it for native threading. */
  source?: { id: string; kind: "reply" | "replyAll" | "forward" };
};

export interface MailAdapter {
  readonly kind: string;
  /** Throws if the credential or server is wrong. */
  verify(): Promise<void>;
  mailboxes(): Promise<Mailbox[]>;
  /** With `search`, adapters that can search all folders do (JMAP); others search `mailboxId`. */
  list(opts: { mailboxId?: string; search?: string; position?: number; limit?: number }): Promise<MessagePage>;
  get(id: string): Promise<MessageDetail | null>;
  setKeywords(ids: string[], patch: { seen?: boolean; flagged?: boolean }): Promise<void>;
  move(ids: string[], mailboxId: string): Promise<void>;
  destroy(ids: string[]): Promise<void>;
  download(messageId: string, attachmentId: string): Promise<{ bytes: Uint8Array; name: string; type: string }>;
  send(msg: OutgoingMessage): Promise<{ id: string }>;
  close?(): Promise<void>;
}
