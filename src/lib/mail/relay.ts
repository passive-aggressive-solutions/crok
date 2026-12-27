import { MailSettingsError } from "./settings-core.ts";

/**
 * Outbound relay for CROK-hosted mail, chosen per company. Stalwart hands every
 * outgoing message for the company's domain to this smarthost, because CROK's
 * office line (Spectrum residential, port 25 blocked) cannot deliver directly.
 *
 *   brevo  Brevo free plan, 300 messages/day, smtp-relay.brevo.com:587 STARTTLS
 *   ses    Amazon SES SMTP, email-smtp.<region>.amazonaws.com:587 STARTTLS, ~$0.10 per 1,000
 *   vps    CROK cloud mail server: a ~$5/month VPS running Stalwart/Postfix as smarthost, 587 STARTTLS
 *
 * The SMTP password/key is sealed with the company settings (admin-only, never returned).
 * Phase 1: Admin applies the route in Stalwart from the snippet below (ops/mail/RUNBOOK.md §9c);
 * the secret is pasted there from the provider console, never through chat.
 */

export const RELAY_KINDS = ["brevo", "ses", "vps"] as const;
export type RelayKind = (typeof RELAY_KINDS)[number];

export const RELAY_LABEL: Record<RelayKind, string> = {
  brevo: "Brevo (free, 300/day)",
  ses: "Amazon SES (pay per use)",
  vps: "CROK cloud mail server (~$5/mo VPS)",
};

export type RelayConfig = {
  relay: RelayKind;
  relayHost: string;
  relayPort: number;
  relayUser: string;
  /** SES only, e.g. us-east-1 */
  sesRegion?: string;
  /** VPS only: its public IPv4, for SPF */
  vpsIp?: string;
};

const HOST_RE = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;
const REGION_RE = /^[a-z]{2}-[a-z]+-\d$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function normalizeRelay(c: Record<string, unknown>): RelayConfig {
  const relay = String(c.relay ?? "brevo") as RelayKind;
  if (!RELAY_KINDS.includes(relay)) throw new MailSettingsError("Pick an outbound relay.");
  const user = String(c.relayUser ?? "").trim();
  if (!user || user.length > 254) throw new MailSettingsError("Relay SMTP login is required.");
  if (relay === "brevo") return { relay, relayHost: "smtp-relay.brevo.com", relayPort: 587, relayUser: user };
  if (relay === "ses") {
    const sesRegion = String(c.sesRegion ?? "us-east-1").trim().toLowerCase();
    if (!REGION_RE.test(sesRegion)) throw new MailSettingsError("SES region is not valid (e.g. us-east-1).");
    return { relay, relayHost: `email-smtp.${sesRegion}.amazonaws.com`, relayPort: 587, relayUser: user, sesRegion };
  }
  const relayHost = String(c.relayHost ?? "").trim().toLowerCase();
  if (!HOST_RE.test(relayHost)) throw new MailSettingsError("Cloud mail server hostname is not valid.");
  const relayPort = Number(c.relayPort ?? 587);
  if (![587, 465, 2525].includes(relayPort)) throw new MailSettingsError("Relay port must be 587, 465 or 2525.");
  const vpsIp = String(c.vpsIp ?? "").trim();
  if (!IPV4_RE.test(vpsIp)) throw new MailSettingsError("Cloud mail server public IPv4 is required for SPF.");
  return { relay, relayHost, relayPort, relayUser: user, vpsIp };
}

export type DnsRecord = { type: "TXT" | "CNAME" | "MX"; name: string; value: string; note: string };

/**
 * SPF/DKIM templates for the company mail domain under each relay. Values in
 * <angle brackets> come from the provider console. Only the mail domain's own
 * records: the apex crok.us.com is never touched.
 */
export function relayDnsRecords(domain: string, r: RelayConfig): DnsRecord[] {
  const d = domain.toLowerCase();
  const stalwartDkim: DnsRecord = {
    type: "TXT",
    name: `<selector>._domainkey.${d}`,
    value: "v=DKIM1; k=rsa; p=<Stalwart public key>",
    note: "Stalwart's own DKIM key (Stalwart > Domains > DNS records). Keep it; mail is signed before relaying.",
  };
  const dmarc: DnsRecord = { type: "TXT", name: `_dmarc.${d}`, value: "v=DMARC1; p=none; rua=mailto:dmarc@" + d, note: "Start at p=none; tighten after a clean week." };
  switch (r.relay) {
    case "brevo":
      return [
        { type: "TXT", name: d, value: "v=spf1 include:spf.brevo.com ~all", note: "SPF: allow Brevo to send for this domain." },
        { type: "TXT", name: d, value: "brevo-code:<code from Brevo>", note: "Brevo domain ownership check (Senders, Domains & Dedicated IPs > Domains)." },
        { type: "CNAME", name: `brevo1._domainkey.${d}`, value: "<b1 target from Brevo>", note: "Brevo DKIM 1 (copy exactly from Brevo)." },
        { type: "CNAME", name: `brevo2._domainkey.${d}`, value: "<b2 target from Brevo>", note: "Brevo DKIM 2 (copy exactly from Brevo)." },
        stalwartDkim,
        dmarc,
      ];
    case "ses":
      return [
        { type: "TXT", name: d, value: "v=spf1 include:amazonses.com ~all", note: "SPF: allow SES." },
        ...[1, 2, 3].map((i): DnsRecord => ({
          type: "CNAME",
          name: `<token${i}>._domainkey.${d}`,
          value: `<token${i}>.dkim.amazonses.com`,
          note: `SES Easy DKIM record ${i} (SES > Identities > ${d}).`,
        })),
        { type: "MX", name: `bounce.${d}`, value: `10 feedback-smtp.${r.sesRegion}.amazonses.com`, note: "Optional custom MAIL FROM for SPF alignment." },
        { type: "TXT", name: `bounce.${d}`, value: "v=spf1 include:amazonses.com ~all", note: "Optional custom MAIL FROM SPF." },
        stalwartDkim,
        dmarc,
      ];
    case "vps":
      return [
        { type: "TXT", name: d, value: `v=spf1 ip4:${r.vpsIp} ~all`, note: "SPF: the cloud mail server's IP (set its PTR to its hostname at the VPS provider)." },
        stalwartDkim,
        dmarc,
      ];
  }
}

/**
 * The Stalwart change for this company: a relay route plus a routing rule that
 * sends the company domain's outbound mail through it. The password is never
 * included; Admin pastes it from the provider console.
 */
export function stalwartRelaySnippet(domain: string, r: RelayConfig): string {
  const id = `relay-${domain.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
  return [
    `# Stalwart WebUI: Settings > MTA > Outbound > Routes > Create (id: ${id})`,
    `[queue.route."${id}"]`,
    `type = "relay"`,
    `address = "${r.relayHost}"`,
    `port = ${r.relayPort}`,
    `protocol = "smtp"`,
    `tls.implicit = ${r.relayPort === 465 ? "true" : "false"}`,
    `tls.allow-invalid-certs = false`,
    `auth.username = "${r.relayUser}"`,
    `auth.secret = "<paste SMTP key from ${r.relay === "brevo" ? "Brevo > SMTP & API" : r.relay === "ses" ? "SES > SMTP settings" : "the cloud mail server"}>"`,
    ``,
    `# Settings > MTA > Outbound > Strategy > Route: add this rule ABOVE the default`,
    `[[queue.strategy.route]]`,
    `if = "sender_domain == '${domain.toLowerCase()}'"`,
    `then = "'${id}'"`,
  ].join("\n");
}
