/**
 * Live-connection shapes. No Node APIs, so the import screen can import this.
 */
import type { ImportOptions, SharedFormat, SharedKind } from "../shared-import-meta.ts";

export const CONNECT_PROVIDERS = ["qbo", "xero", "qbtime", "procore", "jobnimbus"] as const;

export type ConnectProvider = (typeof CONNECT_PROVIDERS)[number];

export type ConnectField = { key: string; label: string; secret: boolean };

/** Hosts and path prefixes a connector may call. Anything else is refused. */
export type UrlAllow = { hosts: readonly string[]; paths: readonly string[] };

export type PullSheet = {
  kind: SharedKind;
  filename: string;
  csv: string;
  sourceFormat: SharedFormat;
  options?: ImportOptions;
};

export type ConnectAdapter = {
  id: ConnectProvider;
  label: string;
  allow: UrlAllow;
  fields: ConnectField[];
  pull: (creds: Record<string, string>, fetchImpl: typeof fetch) => Promise<PullSheet[]>;
};

/** What the screen may see. Never the secret, and never the sealed blob. */
export type ConnectionView = {
  provider: ConnectProvider;
  label: string;
  enabled: boolean;
  configured: boolean;
  lastError: string;
  lastPulledAt: string | null;
  fields: ConnectField[];
};
