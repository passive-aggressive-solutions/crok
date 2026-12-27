/**
 * "Bring your own provider" presets for Company mail settings (S-440).
 *
 * Facts below were checked against each provider's own pricing and help pages
 * on PROVIDERS_VERIFIED_ON (see `sources`). Providers change plans often:
 * re-check the sources and bump the date when you edit this file.
 *
 * access:
 *   "imap" - standard IMAP/SMTP exists; the preset prefills the existing
 *            "own server" (imap mode) connector. Each person connects with an
 *            app password, stored sealed like every other mail secret.
 *   "app"  - no server-side IMAP CROK can use (Tuta has no IMAP at all).
 *            CROK stores the company's addresses for display, links out to
 *            the provider, and sends its own system notices through the CROK
 *            relay (Brevo) instead.
 *
 * Proton Mail is "imap" through Proton Mail Bridge. Bridge also runs headless
 * (CLI mode) on a server on the LAN, so a web app like CROK can reach it.
 * Bridge has no public host name: the admin types the Bridge server's LAN
 * address, and Bridge presents a self-signed certificate, so only this
 * provider relaxes host and certificate checks (see bridge below).
 */

export const PROVIDERS_VERIFIED_ON = "2026-12-14";

export type ServerPreset = { host: string; port: number; security: "tls" | "starttls" };

/**
 * Settings for a provider reached through a bridge server on the local network
 * (Proton Mail Bridge). Present only on that provider, so nothing here applies
 * to any other provider or to the plain "own server" IMAP mode.
 */
export type BridgePreset = {
  /** The Bridge server may be on a private LAN address (or loopback). */
  lanHost: true;
  /** Bridge uses its own self-signed certificate. */
  selfSigned: true;
  /** Label for the per-person password field in ME > Inbox. */
  passwordLabel: string;
  /** Short hint under that field. */
  passwordHint: string;
};

export type MailProvider = {
  id: string;
  name: string;
  /** Business / plans page. */
  url: string;
  /** Where people read mail on the web ("Open" link from Inbox). */
  webAppUrl?: string;
  /** Where to sign up. */
  signupUrl: string;
  freeTier: { available: boolean; limits: string };
  customDomain: string;
  access: "imap" | "app";
  imap?: ServerPreset;
  smtp?: ServerPreset;
  /** Set only for a bridge provider (Proton Mail Bridge). */
  bridge?: BridgePreset;
  /** Short note on how people sign in (app passwords etc.). */
  loginNote: string;
  encryption: string;
  /** Anything that limits use with CROK. */
  caveat?: string;
  sources: string[];
};

export const MAIL_PROVIDERS: readonly MailProvider[] = [
  {
    id: "proton",
    name: "Proton Mail",
    url: "https://proton.me/business",
    signupUrl: "https://proton.me/mail/pricing",
    webAppUrl: "https://mail.proton.me",
    freeTier: { available: true, limits: "1 address, 500 MB (up to 1 GB), 150 messages/day; no custom domain; no Bridge" },
    customDomain: "Paid plans only (Mail Plus: 1 domain; Unlimited: 3; business plans more)",
    access: "imap",
    // Bridge listens on its own server; the admin enters that server's LAN address.
    imap: { host: "", port: 1143, security: "starttls" },
    smtp: { host: "", port: 1025, security: "starttls" },
    bridge: {
      lanHost: true,
      selfSigned: true,
      passwordLabel: "Bridge password from `info` in Bridge CLI",
      passwordHint:
        "Use the Bridge password that Proton Mail Bridge generated (shown by `info` in the Bridge CLI), not your Proton account password. CROK stores it encrypted.",
    },
    loginNote:
      "Each person connects with their Proton address and the Bridge password from `info` in the Bridge CLI (not the Proton account password).",
    encryption:
      "Zero-access encryption at rest; end-to-end between Proton users and with PGP. Bridge decrypts on its own server and talks IMAP/SMTP over STARTTLS.",
    caveat:
      "Needs a paid Proton plan and a self-hosted Proton Mail Bridge server that CROK can reach (Bridge runs headless in CLI mode, for example in a container on your network). Enter that server's address; the defaults are IMAP 1143 and SMTP 1025, both STARTTLS.",
    sources: ["https://proton.me/mail/pricing", "https://proton.me/support/proton-plans", "https://proton.me/support/imap-smtp-and-pop3-setup"],
  },
  {
    id: "tuta",
    name: "Tuta (Tutanota)",
    url: "https://tuta.com/business",
    signupUrl: "https://tuta.com/pricing",
    webAppUrl: "https://app.tuta.com",
    freeTier: { available: true, limits: "1 GB, 1 extra address; no custom domain" },
    customDomain: "Paid plans only (Revolutionary/Essential: 3 domains; higher plans more)",
    access: "app",
    loginNote: "Use Tuta's web, mobile or desktop apps.",
    encryption: "End-to-end encrypted mail, contacts and calendar (quantum-safe), open-source clients.",
    caveat: "No IMAP, POP3 or SMTP on any plan, by design.",
    sources: ["https://tuta.com/pricing", "https://tuta.com/security", "https://tuta.com/business"],
  },
  {
    id: "zoho",
    name: "Zoho Mail",
    url: "https://www.zoho.com/mail/zohomail-pricing.html",
    signupUrl: "https://www.zoho.com/mail/zohomail-pricing.html",
    freeTier: { available: true, limits: "Up to 5 users, 5 GB each, 1 custom domain; web and mobile only (no IMAP); not offered in every region" },
    customDomain: "Yes, including the free plan",
    access: "imap",
    imap: { host: "imappro.zoho.com", port: 993, security: "tls" },
    smtp: { host: "smtppro.zoho.com", port: 465, security: "tls" },
    loginNote: "Full address plus an app-specific password. Admin must allow IMAP. EU/IN data centers use zoho.eu / zoho.in hosts.",
    encryption: "TLS in transit, encryption at rest; S/MIME on Mail Premium and up.",
    caveat: "The free plan has no IMAP, so CROK Inbox needs a paid plan (Mail Lite and up).",
    sources: ["https://www.zoho.com/mail/zohomail-pricing.html", "https://www.zoho.com/mail/help/imap-access.html"],
  },
  {
    id: "infomaniak",
    name: "Infomaniak",
    url: "https://www.infomaniak.com/en/hosting/service-mail",
    signupUrl: "https://www.infomaniak.com/en/free-email",
    freeTier: { available: true, limits: "1 address @ik.me/@ikmail.com/@etik.com, 20 GB; selected countries incl. US; phone number required" },
    customDomain: "Paid Mail Service, or one free address with a domain managed by Infomaniak",
    access: "imap",
    imap: { host: "mail.infomaniak.com", port: 993, security: "tls" },
    smtp: { host: "mail.infomaniak.com", port: 587, security: "starttls" },
    loginNote: "Full address plus a password generated for the address (not the Infomaniak account password).",
    encryption: "TLS in transit; data hosted in Switzerland.",
    sources: ["https://www.infomaniak.com/en/free-email", "https://www.infomaniak.com/en/support/faq/2427/sync-your-emails-across-all-your-devices"],
  },
  {
    id: "mailbox-org",
    name: "mailbox.org",
    url: "https://mailbox.org/en/business/",
    signupUrl: "https://mailbox.org/en/prices/",
    freeTier: { available: false, limits: "No free plan. Light €1/mo (2 GB, no custom domain); Standard from €3/mo" },
    customDomain: "Standard and Premium plans",
    access: "imap",
    imap: { host: "imap.mailbox.org", port: 993, security: "tls" },
    smtp: { host: "smtp.mailbox.org", port: 465, security: "tls" },
    loginNote: "Full address plus mailbox password, or a Mail app password when 2FA is on.",
    encryption: "TLS in transit; optional PGP and encrypted 'Guard' mailbox; hosted in Germany.",
    sources: ["https://mailbox.org/en/prices/", "https://kb.mailbox.org/en/private/e-mail/e-mail-configuration/"],
  },
  {
    id: "fastmail",
    name: "Fastmail",
    url: "https://www.fastmail.com/business/",
    signupUrl: "https://www.fastmail.com/pricing/",
    freeTier: { available: false, limits: "No free plan; 30-day free trial, no card needed" },
    customDomain: "Individual, Duo, Family and Business Standard/Professional (not Basic)",
    access: "imap",
    imap: { host: "imap.fastmail.com", port: 993, security: "tls" },
    smtp: { host: "smtp.fastmail.com", port: 465, security: "tls" },
    loginNote: "Full address plus an app password (Settings > Privacy & Security). Basic plans have no IMAP.",
    encryption: "TLS in transit, encryption at rest; no end-to-end encryption.",
    sources: ["https://www.fastmail.help/hc/en-us/articles/1500000278342-Server-names-and-ports", "https://www.fastmail.com/pricing/"],
  },
  {
    id: "startmail",
    name: "StartMail",
    url: "https://www.startmail.com/business",
    signupUrl: "https://www.startmail.com/pricing",
    freeTier: { available: false, limits: "No free plan; 7-day trial (payment details required)" },
    customDomain: "Personal: 1 domain; Business: unlimited",
    access: "imap",
    imap: { host: "imap.startmail.com", port: 993, security: "tls" },
    smtp: { host: "smtp.startmail.com", port: 465, security: "tls" },
    loginNote: "Turn on IMAP in StartMail settings and use a device-specific password.",
    encryption: "Built-in PGP; password-protected messages; hosted in the Netherlands.",
    sources: ["https://support.startmail.com/hc/en-us/articles/360006596718-Server-addresses", "https://www.startmail.com/pricing"],
  },
  {
    id: "posteo",
    name: "Posteo",
    url: "https://posteo.de/en",
    signupUrl: "https://posteo.de/en/signup",
    freeTier: { available: false, limits: "No free plan; €1/mo, 4 GB" },
    customDomain: "No (Posteo addresses only)",
    access: "imap",
    imap: { host: "posteo.de", port: 993, security: "tls" },
    smtp: { host: "posteo.de", port: 465, security: "tls" },
    loginNote: "Full Posteo address plus password or app password.",
    encryption: "Encrypted storage option, PGP/S-MIME support; hosted in Germany.",
    caveat: "No custom domains, so best for individuals rather than a company domain.",
    sources: ["https://posteo.de/en/help/how-do-i-set-up-posteo-in-an-email-client-pop3-imap-and-smtp", "https://posteo.de/en/site/faq"],
  },
];

/** The generic choice: any other host with IMAP/SMTP. */
export const OTHER_PROVIDER_ID = "other";

export function getProvider(id: string | undefined | null): MailProvider | undefined {
  return MAIL_PROVIDERS.find((p) => p.id === id);
}

export function appProviders(): MailProvider[] {
  return MAIL_PROVIDERS.filter((p) => p.access === "app");
}

/** The provider is reached through a bridge server on the local network. */
export function isBridgeProvider(id: string | undefined | null): boolean {
  return !!getProvider(id)?.bridge;
}

/**
 * May the IMAP/SMTP adapter accept a self-signed certificate for this stored
 * provider? True only for a bridge provider (Proton Mail Bridge) or when the
 * install-wide lab switch is on. Every other provider keeps full verification.
 */
export function allowSelfSignedFor(provider: string | undefined | null, labInsecure = false): boolean {
  return labInsecure || getProvider(provider)?.bridge?.selfSigned === true;
}

/** May this stored provider point at a private LAN address? Only a bridge provider. */
export function allowsLanHost(provider: string | undefined | null): boolean {
  return getProvider(provider)?.bridge?.lanHost === true;
}
