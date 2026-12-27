import { lookup } from "node:dns/promises";
import { MailSettingsError, isBlockedBridgeAddress, isPrivateAddress } from "./settings-core.ts";
import { allowsLanHost } from "./providers.ts";

/**
 * Opt-in for a mail server on a private network or with a self-signed certificate.
 * Set MAIL_LAB_INSECURE=true only for that host. Leave it unset for public mail.
 */
export function labInsecure(): boolean {
  return process.env.MAIL_LAB_INSECURE === "true";
}

async function resolveHost(host: string): Promise<{ address: string }[]> {
  return lookup(host, { all: true }).catch(() => {
    throw new MailSettingsError(`Could not find the server ${host}.`);
  });
}

export async function assertBridgeHost(host: string): Promise<void> {
  const addrs = await resolveHost(host);
  if (!addrs.length || addrs.some((a) => isBlockedBridgeAddress(a.address)))
    throw new MailSettingsError(`${host} points at an address CROK will not connect to.`);
}

/** Refuse IMAP/SMTP hosts that resolve to private/loopback/metadata addresses (SSRF). */
export async function assertPublicHost(host: string): Promise<void> {
  if (labInsecure()) return;
  const addrs = await lookup(host, { all: true }).catch(() => {
    throw new MailSettingsError(`Could not find the server ${host}.`);
  });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address)))
    throw new MailSettingsError(
      `${host} points at a private network address; CROK only connects to public mail servers.`,
    );
}

/**
 * Host check for saving company IMAP/SMTP settings. Mirrors adapterFor: only a
 * bridge provider (Proton Mail Bridge) may point at a LAN address, checked with
 * assertBridgeHost. Every other provider must use a public mail server.
 */
export async function assertSavedMailHosts(
  provider: string | undefined | null,
  imapHost: string,
  smtpHost: string,
): Promise<void> {
  const checkHost = allowsLanHost(provider) ? assertBridgeHost : assertPublicHost;
  await Promise.all([checkHost(imapHost), checkHost(smtpHost)]);
}
