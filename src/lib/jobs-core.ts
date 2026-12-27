/**
 * Job payloads. Pure checks so the worker and the app agree, and so a row in
 * the queue cannot carry an SMTP password or name a different shop's secret.
 * shopId "" means install-wide env mail (no row in system_mail_settings).
 */

const SECRET_KEYS = ["password", "pass", "smtp", "smtppass", "password_sealed", "authorization", "secret"];

export type MailChannel = "system" | "careers" | "demo";

export type MailAttachment = { filename: string; content: string; contentType: string };

export type MailJob = {
  shopId: string;
  channel: MailChannel;
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  from?: string;
  icalEvent?: { method: string; content: string };
  attachments?: MailAttachment[];
  /** recruit_message.id, updated by the worker. Always with the same shopId. */
  messageId?: number;
};

export type OllamaPath =
  | "/api/chat"
  | "/api/generate"
  | "/api/embed"
  | "/api/embeddings"
  | "/v1/chat/completions"
  | "/v1/completions"
  | "/v1/embeddings";

export type OllamaJob = {
  shopId: string;
  userId: string;
  path: OllamaPath;
  body: Record<string, unknown>;
};

function obj(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Job payload is empty.");
  return raw as Record<string, unknown>;
}

function rejectSecrets(o: Record<string, unknown>): void {
  for (const key of Object.keys(o)) {
    if (SECRET_KEYS.includes(key.toLowerCase())) throw new Error("Job payload must not carry a secret.");
  }
}

function text(v: unknown, label: string, max: number): string {
  if (typeof v !== "string") throw new Error(`${label} is missing.`);
  const t = v.trim();
  if (!t || t.length > max) throw new Error(`${label} is missing.`);
  if (/[\r\n]/.test(t) && label !== "text" && label !== "subject") throw new Error(`${label} is not valid.`);
  return label === "subject" || label === "text" ? v.slice(0, max) : t;
}

export function shopQueue(shopId: string): string {
  const id = shopId.trim() || "install";
  return `shop:${id}`.slice(0, 128);
}

export function parseMailJob(raw: unknown): MailJob {
  const o = obj(raw);
  rejectSecrets(o);
  const channel = o.channel;
  if (channel !== "system" && channel !== "careers" && channel !== "demo") throw new Error("Mail job channel is not valid.");
  const shopId = typeof o.shopId === "string" ? o.shopId.trim().slice(0, 80) : "";
  const to = text(o.to, "to", 320);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new Error("Mail job recipient is not an email.");
  const subject = text(o.subject, "subject", 400).replace(/[\r\n]/g, " ");
  const body = text(o.text, "text", 20_000);
  const job: MailJob = { shopId, channel, to, subject, text: body };
  if (typeof o.replyTo === "string" && o.replyTo.trim()) job.replyTo = o.replyTo.trim().slice(0, 320);
  if (typeof o.from === "string" && o.from.trim()) job.from = o.from.trim().slice(0, 320);
  if (typeof o.messageId === "number" && Number.isInteger(o.messageId) && o.messageId > 0) job.messageId = o.messageId;
  if (o.icalEvent && typeof o.icalEvent === "object") {
    const ev = o.icalEvent as Record<string, unknown>;
    if (typeof ev.method === "string" && typeof ev.content === "string") {
      job.icalEvent = { method: ev.method.slice(0, 20), content: ev.content.slice(0, 100_000) };
    }
  }
  if (Array.isArray(o.attachments)) {
    job.attachments = o.attachments.slice(0, 3).map((a) => {
      const row = obj(a);
      return {
        filename: text(row.filename, "filename", 200),
        content: typeof row.content === "string" ? row.content.slice(0, 200_000) : "",
        contentType: typeof row.contentType === "string" ? row.contentType.slice(0, 120) : "application/octet-stream",
      };
    });
  }
  return job;
}

const OLLAMA_PATHS = new Set<OllamaPath>([
  "/api/chat",
  "/api/generate",
  "/api/embed",
  "/api/embeddings",
  "/v1/chat/completions",
  "/v1/completions",
  "/v1/embeddings",
]);

export function parseOllamaJob(raw: unknown): OllamaJob {
  const o = obj(raw);
  rejectSecrets(o);
  const shopId = typeof o.shopId === "string" ? o.shopId.trim() : "";
  if (!shopId) throw new Error("AI job is missing its shop.");
  const userId = typeof o.userId === "string" ? o.userId.trim() : "";
  if (!userId) throw new Error("AI job is missing its user.");
  if (typeof o.path !== "string" || !OLLAMA_PATHS.has(o.path as OllamaPath)) throw new Error("AI job path is not allowed.");
  if (!o.body || typeof o.body !== "object" || Array.isArray(o.body)) throw new Error("AI job body is missing.");
  return { shopId: shopId.slice(0, 80), userId: userId.slice(0, 80), path: o.path as OllamaPath, body: o.body as Record<string, unknown> };
}
