/**
 * Platform-level mail switches (server env). Company-level choices (provider
 * mode, hosts, domain) live in mail_settings, per company. Defaults are OFF:
 * with MAIL_ENABLED unset, ME > Inbox and Mail settings show "not switched on"
 * and no server function touches the database or the network.
 *
 *   MAIL_ENABLED=true
 *   MAIL_CREDENTIAL_KEY=<base64 of 32 random bytes>   (openssl rand -base64 32)
 *   # CROK-hosted mode (optional; without these the "CROK-hosted" choice is hidden)
 *   MAIL_JMAP_URL=https://mail-api-lab.crok.us.com        (Cloudflare Tunnel -> Stalwart)
 *   MAIL_HOSTED_BASE_DOMAIN=crok.us.com               (companies get <name>.crok.us.com)
 *   MAIL_ACCESS_CLIENT_ID / MAIL_ACCESS_CLIENT_SECRET (Cloudflare Access service token)
 *   MAIL_ADMIN_USER / MAIL_ADMIN_SECRET               (Stalwart provisioning account)
 *   MAIL_CF_API_TOKEN / MAIL_CF_ZONE_ID              (Email Routing Rules Edit on crok.us.com; per-mailbox rules)
 */

export type MailConfig = {
  enabled: boolean;
  key: string;
  jmapUrl: string;
  hostedBase: string;
  accessId: string;
  accessSecret: string;
  adminUser: string;
  adminSecret: string;
};

export function readMailConfig(env: Record<string, string | undefined>): MailConfig {
  const v = (k: string) => (env[k] ?? "").trim();
  return {
    enabled: v("MAIL_ENABLED").toLowerCase() === "true",
    key: v("MAIL_CREDENTIAL_KEY"),
    jmapUrl: v("MAIL_JMAP_URL").replace(/\/+$/, ""),
    hostedBase: (v("MAIL_HOSTED_BASE_DOMAIN") || "crok.us.com").toLowerCase(),
    accessId: v("MAIL_ACCESS_CLIENT_ID"),
    accessSecret: v("MAIL_ACCESS_CLIENT_SECRET"),
    adminUser: v("MAIL_ADMIN_USER"),
    adminSecret: v("MAIL_ADMIN_SECRET"),
  };
}

/** Why the feature cannot run at all, or null when it can. */
export function mailConfigProblem(c: MailConfig): string | null {
  if (!c.enabled) return "disabled";
  if (!c.key) return "MAIL_CREDENTIAL_KEY is not set.";
  return null;
}

/** Can this install offer CROK-hosted mail? */
export function hostedProblem(c: MailConfig): string | null {
  if (!c.jmapUrl) return "CROK-hosted mail is not set up on this install.";
  if (!/^https:\/\//.test(c.jmapUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(c.jmapUrl))
    return "MAIL_JMAP_URL must be an https:// URL (plain http only for localhost testing).";
  return null;
}

/** Cloudflare Access service-token headers (sent only when both halves are set). */
export function accessHeaders(c: MailConfig): Record<string, string> {
  return c.accessId && c.accessSecret
    ? { "CF-Access-Client-Id": c.accessId, "CF-Access-Client-Secret": c.accessSecret }
    : {};
}
