/**
 * Core system mail: pure config resolution. No I/O so node --test can import it.
 *
 * Channels:
 *  - "system": auth (reset/verify), approvals, notifications, test send. Settings from the DB
 *    (owner/admin, CROKPIT-free) or SYSTEM_SMTP_* env.
 *  - "demo":   demo sign-in links. DEMO_MAIL_TRANSPORT/DEMO_SMTP_* exactly as before; else console.
 *  - "careers": careers confirmations + Recruit candidate mail. CAREERS_MAIL_TRANSPORT/CAREERS_SMTP_*
 *    exactly as before. It never falls back to the system sender: careers sending stays off until
 *    those settings are deliberately set.
 * Brevo is only a preset (host/port), not a dependency.
 */
export type MailChannel = "system" | "demo" | "careers";
export type Env = Record<string, string | undefined>;

export type SmtpConfig = { host: string; port: number; user?: string; pass?: string; from: string };
export type ResolvedMail =
  | { mode: "smtp"; smtp: SmtpConfig; source: "db" | "env" }
  | { mode: "console" }
  | { mode: "off"; reason: string };

export type StoredSettings = {
  host: string; port: number; username: string; password: string; fromAddress: string; enabled: boolean;
};

export const SMTP_PRESETS = {
  brevo: { label: "Brevo", host: "smtp-relay.brevo.com", port: 587 },
  ses: { label: "Amazon SES (us-east-1)", host: "email-smtp.us-east-1.amazonaws.com", port: 587 },
  gmail: { label: "Google Workspace", host: "smtp-relay.gmail.com", port: 587 },
  m365: { label: "Microsoft 365", host: "smtp.office365.com", port: 587 },
  custom: { label: "Other / own server", host: "", port: 587 },
} as const;
export type SmtpPreset = keyof typeof SMTP_PRESETS;

const v = (env: Env, k: string) => env[k]?.trim() || undefined;

/** Console mail is a lab stand-in. A production install and NODE_ENV=production stay off. */
function consoleOk(env: Env): boolean {
  if (["1", "true", "on", "yes"].includes(String(env.CROK_INSTALL ?? "").trim().toLowerCase())) return false;
  if ((env.NODE_ENV ?? "").trim() === "production") return false;
  return true;
}
const port = (raw: string | undefined, d = 587) => {
  const n = Number(raw ?? d);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : d;
};

export function resolveMail(channel: MailChannel, env: Env, stored?: StoredSettings | null): ResolvedMail {
  if (channel === "demo") {
    if (v(env, "DEMO_MAIL_TRANSPORT") !== "smtp") return { mode: "console" };
    return {
      mode: "smtp", source: "env",
      smtp: {
        host: v(env, "DEMO_SMTP_HOST") ?? SMTP_PRESETS.brevo.host,
        port: port(v(env, "DEMO_SMTP_PORT")),
        user: v(env, "DEMO_SMTP_USER"),
        pass: v(env, "DEMO_SMTP_USER") ? v(env, "DEMO_SMTP_PASS") ?? "" : undefined,
        from: v(env, "DEMO_MAIL_FROM") ?? "CROK Demo <demo@crok.us.com>",
      },
    };
  }
  if (channel === "careers") {
    const t = v(env, "CAREERS_MAIL_TRANSPORT");
    if (t === "smtp") {
      if (!v(env, "CAREERS_SMTP_USER") || !v(env, "CAREERS_SMTP_PASS")) return { mode: "off", reason: "Candidate email isn't set up yet (the CAREERS_SMTP mail settings are missing)." };
      return {
        mode: "smtp", source: "env",
        smtp: {
          host: v(env, "CAREERS_SMTP_HOST") ?? SMTP_PRESETS.brevo.host,
          port: port(v(env, "CAREERS_SMTP_PORT")),
          user: v(env, "CAREERS_SMTP_USER"), pass: v(env, "CAREERS_SMTP_PASS"),
          from: v(env, "CAREERS_MAIL_FROM") ?? "CROK Careers <careers@crok.us.com>",
        },
      };
    }
    if (t === "console" && consoleOk(env)) return { mode: "console" };
    return { mode: "off", reason: "Candidate email isn't set up yet (the CAREERS_SMTP mail settings are missing)." };
  }
  // system
  if (stored && stored.enabled && stored.host && stored.fromAddress) {
    return {
      mode: "smtp", source: "db",
      smtp: { host: stored.host, port: port(String(stored.port)), user: stored.username || undefined, pass: stored.username ? stored.password : undefined, from: stored.fromAddress },
    };
  }
  if (v(env, "SYSTEM_SMTP_HOST") && v(env, "SYSTEM_MAIL_FROM")) {
    return {
      mode: "smtp", source: "env",
      smtp: {
        host: v(env, "SYSTEM_SMTP_HOST")!, port: port(v(env, "SYSTEM_SMTP_PORT")),
        user: v(env, "SYSTEM_SMTP_USER"), pass: v(env, "SYSTEM_SMTP_USER") ? v(env, "SYSTEM_SMTP_PASS") ?? "" : undefined,
        from: v(env, "SYSTEM_MAIL_FROM")!,
      },
    };
  }
  if (v(env, "SYSTEM_MAIL_TRANSPORT") === "console" && consoleOk(env)) return { mode: "console" };
  return { mode: "off", reason: "System mail isn't set up yet. An owner or admin can set it in Settings > System mail." };
}

/** Nodemailer transport options for a resolved SMTP config (465 = implicit TLS, else STARTTLS required). */
export function transportOptions(s: SmtpConfig) {
  return {
    host: s.host,
    port: s.port,
    secure: s.port === 465,
    requireTLS: s.port !== 465,
    auth: s.user ? { user: s.user, pass: s.pass ?? "" } : undefined,
  };
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
/** Accepts "a@b.c" or "Name <a@b.c>". */
export function validFrom(from: string): boolean {
  const f = from.trim();
  const m = /<([^>]+)>\s*$/.exec(f);
  return EMAIL.test(m ? m[1] : f) && !/[\r\n]/.test(f);
}
export function validHost(host: string): boolean {
  return /^[a-z0-9.-]{1,253}$/i.test(host.trim()) && host.includes(".");
}
