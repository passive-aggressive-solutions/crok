import type { Address, MessageDetail } from "./jmap";

/** Pure helpers for compose / reply / forward and mailbox addressing. */

export const MAX_RECIPIENTS = 50;

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export function isEmail(s: string): boolean {
  return EMAIL_RE.test(s.trim());
}

/** Parse "Ann <ann@x.com>, bob@y.com" into addresses. Throws on a bad one. */
export function parseAddressList(input: string): Address[] {
  const out: Address[] = [];
  for (const raw of input.split(/[,;\n]/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = part.match(/^(.*)<([^>]+)>$/);
    const email = (m ? m[2] : part).trim();
    const name = m ? m[1].trim().replace(/^"|"$/g, "") || null : null;
    if (!isEmail(email)) throw new Error(`"${part}" is not an email address.`);
    out.push({ name, email: email.toLowerCase() });
  }
  if (out.length > MAX_RECIPIENTS) throw new Error(`Up to ${MAX_RECIPIENTS} recipients per message.`);
  return out;
}

export function formatAddress(a: Address): string {
  return a.name ? `${a.name} <${a.email}>` : a.email;
}

export function formatAddressList(list: Address[]): string {
  return list.map(formatAddress).join(", ");
}

function prefixed(subject: string, prefix: "Re" | "Fwd"): string {
  const s = subject.trim();
  const re = prefix === "Re" ? /^re:/i : /^(fwd?|fw):/i;
  return re.test(s) ? s : `${prefix}: ${s}`;
}

function quote(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
}

export type ComposeDraft = {
  to: string;
  cc: string;
  subject: string;
  text: string;
  inReplyTo: string[];
  references: string[];
  /** Attachments carried over on forward (blob ids on the same server). */
  forwardAttachments: { messageId: string; blobId: string; name: string; type: string; size: number }[];
  /** The original message, so providers with native reply/forward (Microsoft Graph) keep the thread. */
  source?: { id: string; kind: "reply" | "replyAll" | "forward" };
};

export const EMPTY_DRAFT: ComposeDraft = {
  to: "",
  cc: "",
  subject: "",
  text: "",
  inReplyTo: [],
  references: [],
  forwardAttachments: [],
};

function when(m: MessageDetail): string {
  const d = new Date(m.sentAt || m.receivedAt);
  return Number.isNaN(d.getTime()) ? "" : d.toUTCString();
}

export function replyDraft(m: MessageDetail, me: string, all = false): ComposeDraft {
  const self = me.toLowerCase();
  const primary = m.replyTo.length ? m.replyTo : m.from;
  const to = primary.filter((a) => a.email.toLowerCase() !== self);
  const cc = all
    ? [...m.to, ...m.cc].filter(
        (a) => a.email.toLowerCase() !== self && !to.some((t) => t.email.toLowerCase() === a.email.toLowerCase()),
      )
    : [];
  const who = m.from[0] ? formatAddress(m.from[0]) : "someone";
  return {
    to: formatAddressList(to.length ? to : primary),
    cc: formatAddressList(cc),
    subject: prefixed(m.subject, "Re"),
    text: `\n\nOn ${when(m)}, ${who} wrote:\n${quote(m.text)}`,
    inReplyTo: m.messageId,
    references: [...m.references, ...m.messageId],
    forwardAttachments: [],
    source: { id: m.id, kind: all ? "replyAll" : "reply" },
  };
}

export function forwardDraft(m: MessageDetail): ComposeDraft {
  const header = [
    "---------- Forwarded message ----------",
    `From: ${formatAddressList(m.from)}`,
    `Date: ${when(m)}`,
    `Subject: ${m.subject}`,
    `To: ${formatAddressList(m.to)}`,
    m.cc.length ? `Cc: ${formatAddressList(m.cc)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    to: "",
    cc: "",
    subject: prefixed(m.subject, "Fwd"),
    text: `\n\n${header}\n\n${m.text}`,
    inReplyTo: [],
    references: [],
    forwardAttachments: m.attachments
      .filter((a) => !a.inline)
      .map(({ blobId, name, type, size }) => ({ messageId: m.id, blobId, name, type, size })),
    source: { id: m.id, kind: "forward" },
  };
}

export type AddressScheme = "first.last" | "username";

function slug(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .replace(/\.{2,}/g, ".");
}

/**
 * Local part for a new CROK mailbox. "first.last" uses the display name
 * (Pat Smith -> pat.smith); "username" uses the sign-in email's local part.
 * Falls back to the other source when one is empty. Max 64 chars (RFC 5321).
 */
export function mailboxLocalPart(user: { name?: string | null; email?: string | null }, scheme: AddressScheme): string {
  const fromName = (() => {
    const words = slug(user.name ?? "").split(".").filter(Boolean);
    if (!words.length) return "";
    return words.length === 1 ? words[0] : `${words[0]}.${words[words.length - 1]}`;
  })();
  const fromEmail = slug((user.email ?? "").split("@")[0] ?? "");
  const pick = scheme === "first.last" ? fromName || fromEmail : fromEmail || fromName;
  return pick.slice(0, 64).replace(/\.+$/, "");
}

/** Next free local part: pat.smith, pat.smith2, pat.smith3 ... */
export function uniqueLocalPart(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const c = `${base}${i}`;
    if (!taken.has(c)) return c;
  }
  throw new Error("No free mailbox name.");
}
