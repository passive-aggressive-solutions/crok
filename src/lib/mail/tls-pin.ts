import type { PeerCertificate } from "node:tls";

/**
 * Certificate pinning for a mail server with a self-signed certificate
 * (Proton Mail Bridge). Trust on first use: when an admin saves Bridge
 * settings, CROK reads the certificate Bridge presents on the IMAP and SMTP
 * ports and stores its SHA-256 fingerprint with the company mail settings.
 * Every later IMAP or SMTP connection must present that same certificate.
 * The TLS handshake fails on any other certificate, so the mailbox password
 * is never sent to a server that is not the pinned Bridge.
 *
 * Replacing a pin (Bridge reinstalled, new certificate) is "Re-pin
 * certificate" in Mail settings and needs a step-up (mail.repin).
 * Pins are public certificate data, not secrets.
 *
 * This file is shared with the browser bundle (Mail settings shows the pin),
 * so it has no Node imports. Reading certificates is tls-pin.server.ts.
 */

export type PinnedCert = {
  /** Upper-case hex SHA-256 of the DER certificate, colon separated (Node's fingerprint256). */
  sha256: string;
  /** The certificate itself (PEM). Used as the only trust anchor for the connection. */
  pem: string;
};

export type BridgePin = {
  imap: PinnedCert;
  smtp: PinnedCert;
  pinnedAt: string;
  pinnedBy: string;
};

export type Endpoint = { host: string; port: number; security: "tls" | "starttls" };

export const PIN_MISMATCH =
  "Proton Mail Bridge presented a certificate that does not match the one pinned in Mail settings. CROK refused the connection and did not send your password. If Bridge was reinstalled, a company admin can use Re-pin certificate in ME > Company mail.";
export const PIN_MISSING =
  "Proton Mail Bridge's certificate is not pinned yet. A company admin opens ME > Company mail and saves the Bridge settings (or uses Re-pin certificate) before mail can connect.";
export const PIN_REPIN_NEEDED =
  "The Bridge address changed, so its old certificate pin was cleared. A company admin uses Re-pin certificate in ME > Company mail (step-up required) before mail can connect.";

const FP_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** Normalize a SHA-256 fingerprint typed or copied in any common form to AA:BB:… form. */
export function normalizeFingerprint(raw: string): string {
  const hex = String(raw ?? "")
    .replace(/^sha-?256\s*(fingerprint)?\s*=?\s*/i, "")
    .replace(/[^0-9a-f]/gi, "")
    .toUpperCase();
  if (hex.length !== 64) return "";
  return hex.match(/../g)!.join(":");
}

export function isFingerprint(v: unknown): v is string {
  return typeof v === "string" && FP_RE.test(v);
}

const PEM_RE = /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/;

/**
 * A stored pin has a well-formed fingerprint and one PEM certificate. The
 * server builds both from the same certificate (pinFromDer), and the TLS
 * handshake checks the presented certificate against both.
 */
export function validPinnedCert(p: unknown): p is PinnedCert {
  if (!p || typeof p !== "object") return false;
  const c = p as Partial<PinnedCert>;
  return isFingerprint(c.sha256) && typeof c.pem === "string" && c.pem.length < 16_384 && PEM_RE.test(c.pem);
}

export function validBridgePin(p: unknown): p is BridgePin {
  if (!p || typeof p !== "object") return false;
  const b = p as Partial<BridgePin>;
  return validPinnedCert(b.imap) && validPinnedCert(b.smtp);
}

export function fingerprintsMatch(pinned: string, presented: string): boolean {
  const a = normalizeFingerprint(pinned);
  return !!a && a === normalizeFingerprint(presented);
}

/** Error for a presented certificate; undefined when it is the pinned one. */
export function checkPinnedCertificate(pin: PinnedCert, cert: Pick<PeerCertificate, "fingerprint256"> | undefined): Error | undefined {
  if (cert && fingerprintsMatch(pin.sha256, cert.fingerprint256 ?? "")) return undefined;
  const err = new Error(PIN_MISMATCH) as Error & { code?: string };
  err.code = "CROK_MAIL_PIN_MISMATCH";
  return err;
}

/**
 * TLS options for one pinned connection. The pinned certificate is the only
 * trust anchor (a different certificate fails the handshake), and the
 * identity check compares the exact fingerprint instead of the host name
 * (Bridge's certificate names 127.0.0.1, not its LAN address).
 */
export function pinnedTlsOptions(pin: PinnedCert): {
  rejectUnauthorized: true;
  ca: string[];
  checkServerIdentity: (host: string, cert: PeerCertificate) => Error | undefined;
} {
  return {
    rejectUnauthorized: true,
    ca: [pin.pem],
    checkServerIdentity: (_host, cert) => checkPinnedCertificate(pin, cert),
  };
}

/** True when an error from a pinned connection is a certificate failure (not a network or sign-in problem). */
export function isPinFailure(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  const code = String(e?.code ?? "");
  const msg = String(e?.message ?? err ?? "");
  if (code === "CROK_MAIL_PIN_MISMATCH" || msg === PIN_MISMATCH) return true;
  if (/^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|CERT_|ERR_TLS_CERT)/.test(code)) return true;
  return /self[- ]signed certificate|unable to verify|certificate (has expired|is not yet valid|signature failure)|unable to get (local )?issuer/i.test(msg);
}

type PinnableConfig = {
  imapHost: string;
  imapPort: number;
  imapSecurity: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: string;
  provider?: string;
  tlsPin?: BridgePin;
  tlsRepin?: boolean;
};

function sameEndpoints(a: PinnableConfig, b: PinnableConfig): boolean {
  return (
    a.imapHost === b.imapHost &&
    Number(a.imapPort) === Number(b.imapPort) &&
    a.imapSecurity === b.imapSecurity &&
    a.smtpHost === b.smtpHost &&
    Number(a.smtpPort) === Number(b.smtpPort) &&
    a.smtpSecurity === b.smtpSecurity &&
    (a.provider ?? "") === (b.provider ?? "")
  );
}

export type PinPlan = { kind: "keep"; pin: BridgePin } | { kind: "first" } | { kind: "repin-needed" };

/**
 * What a settings save does with the certificate pin.
 * - Same Bridge address as the stored pin: keep the pin.
 * - No pin was ever stored for this company: pin now (trust on first use).
 * - A pin existed and the address changed, or a re-pin is already pending:
 *   no pin until an admin uses Re-pin certificate with a step-up. Saving
 *   again does not quietly pin a new certificate.
 */
export function planPinOnSave(prev: PinnableConfig | null, next: PinnableConfig): PinPlan {
  if (prev && validBridgePin(prev.tlsPin)) {
    return sameEndpoints(prev, next) ? { kind: "keep", pin: prev.tlsPin } : { kind: "repin-needed" };
  }
  if (prev?.tlsRepin) return { kind: "repin-needed" };
  return { kind: "first" };
}

/** Why a pinned provider cannot connect yet, or null when its pin is usable. */
export function pinProblem(cfg: Pick<PinnableConfig, "tlsPin" | "tlsRepin">): string | null {
  if (validBridgePin(cfg.tlsPin)) return null;
  return cfg.tlsRepin ? PIN_REPIN_NEEDED : PIN_MISSING;
}
