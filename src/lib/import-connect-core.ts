/**
 * Live connections on the shared importer.
 * Credentials are sealed before they are stored. Reads return a status only.
 * A connection stays off until an Owner or Admin saves every credential.
 * Pull stages sheets. Commit still happens on the shared importer preview.
 */
import type { Query } from "./accounting-core.ts";
import { connectorFor, registeredConnectors } from "./connectors/registry.ts";
import type { ConnectProvider, ConnectionView, PullSheet, UrlAllow } from "./connectors/types.ts";
import { CONNECT_PROVIDERS } from "./connectors/types.ts";
import { csvCell } from "./csv-safe.ts";
import { openSecret, sealSecret } from "./system-mail-secret.ts";
import { stageShared } from "./shared-import-core.ts";
import { ImportError, assertImportAdmin, type ImportActor } from "./shared-import-meta.ts";

export type { Query };

const PARTNER_PATHS = ["/payments", "/partner", "/dmsa", "/marketplace", "/payroll"];

export function assertPublicUrl(raw: string, allow: UrlAllow): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ImportError("That address is not a public connector URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new ImportError("Connectors only call public https addresses.");
  }
  const host = url.hostname.toLowerCase();
  if (host === "payroll.xero.com" || host.startsWith("partner.") || host.includes(".partner.")) {
    throw new ImportError("Partner-only APIs are not called.");
  }
  if (!allow.hosts.includes(host)) throw new ImportError("That address is not on the public connector list.");
  const path = url.pathname.toLowerCase();
  if (PARTNER_PATHS.some((part) => path.includes(part))) throw new ImportError("Partner-only APIs are not called.");
  const ok = allow.paths.some((prefixRaw) => {
    const prefix = prefixRaw.toLowerCase();
    if (path === prefix) return true;
    if (prefix.endsWith("/")) return path.startsWith(prefix);
    return path.startsWith(`${prefix}/`);
  });
  if (!ok) throw new ImportError("That address is not on the public connector list.");
  return url;
}

export async function publicFetch(
  url: string,
  allow: UrlAllow,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  assertPublicUrl(url, allow);
  const res = await fetchImpl(url, init);
  const text = await res.text();
  if (!res.ok) throw new ImportError(`The connection returned ${res.status}.`);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ImportError("The connection returned something that is not JSON.");
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function toCsv(headers: string[], rows: string[][]): string {
  return [headers, ...rows].map((row) => row.map((value) => csvCell(value)).join(",")).join("\n") + "\n";
}

export function needCred(creds: Record<string, string>, key: string, label: string): string {
  const value = (creds[key] ?? "").trim();
  if (!value) throw new ImportError(`Enter ${label}.`);
  if (value.length > 500) throw new ImportError(`${label} is too long.`);
  if (/[\r\n]/.test(value)) throw new ImportError(`${label} is not valid.`);
  return value;
}

export async function refreshAccessToken(opts: {
  url: string;
  allow: UrlAllow;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Xero wants the client id and secret as Basic auth. Others take them in the body. */
  basic: boolean;
  fetchImpl: typeof fetch;
  /** When the provider rotates the refresh token, it is written back here. */
  creds?: Record<string, string>;
}): Promise<string> {
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: opts.refreshToken });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };
  if (opts.basic) {
    headers.Authorization = `Basic ${Buffer.from(`${opts.clientId}:${opts.clientSecret}`).toString("base64")}`;
  } else {
    body.set("client_id", opts.clientId);
    body.set("client_secret", opts.clientSecret);
  }
  const json = asRecord(
    await publicFetch(opts.url, opts.allow, { method: "POST", headers, body }, opts.fetchImpl),
  );
  const token = String(json.access_token ?? "").trim();
  if (!token) throw new ImportError("The connection did not return an access token.");
  const nextRefresh = String(json.refresh_token ?? "").trim();
  if (nextRefresh && opts.creds) opts.creds.refreshToken = nextRefresh;
  return token;
}

type Stored = { enabled: boolean; secrets_sealed: string; last_error: string; last_pulled_at: string | Date | null };

function when(value: string | Date | null): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function listConnections(q: Query, actor: ImportActor): Promise<ConnectionView[]> {
  assertImportAdmin(actor);
  const rows = await q<Stored & { provider: string }>(
    `select provider, enabled, secrets_sealed, last_error, last_pulled_at
     from shop_import_connections where shop_id = $1`,
    [actor.shopId],
  );
  const byProvider = new Map(rows.map((row) => [row.provider, row]));
  return registeredConnectors().map((adapter) => {
    const row = byProvider.get(adapter.id);
    return {
      provider: adapter.id,
      label: adapter.label,
      enabled: !!row?.enabled && !!row.secrets_sealed,
      configured: !!row?.secrets_sealed,
      lastError: row?.last_error ?? "",
      lastPulledAt: when(row?.last_pulled_at ?? null),
      fields: adapter.fields.map((field) => ({ key: field.key, label: field.label, secret: field.secret })),
    };
  });
}

function providerOf(raw: string): ConnectProvider {
  if (!(CONNECT_PROVIDERS as readonly string[]).includes(raw)) throw new ImportError("That connection is not installed.");
  return raw as ConnectProvider;
}

function cleanCreds(adapterFields: { key: string; label: string }[], creds: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const field of adapterFields) clean[field.key] = needCred(creds, field.key, field.label);
  return clean;
}

export async function disconnectConnection(q: Query, actor: ImportActor, providerRaw: string): Promise<void> {
  assertImportAdmin(actor);
  const provider = providerOf(providerRaw);
  connectorFor(provider);
  await q(
    `update shop_import_connections
     set enabled = false, secrets_sealed = '', last_error = '', updated_by = $3, updated_at = now()
     where shop_id = $1 and provider = $2`,
    [actor.shopId, provider, actor.userId],
  );
}

export async function saveConnection(
  q: Query,
  actor: ImportActor,
  providerRaw: string,
  creds: Record<string, string>,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  assertImportAdmin(actor);
  const provider = providerOf(providerRaw);
  const adapter = connectorFor(provider);
  const clean = cleanCreds(adapter.fields, creds);
  const sealed = sealSecret(JSON.stringify(clean), env);
  await q(
    `insert into shop_import_connections (shop_id, provider, enabled, secrets_sealed, last_error, updated_by)
     values ($1, $2, true, $3, '', $4)
     on conflict (shop_id, provider) do update
     set enabled = true, secrets_sealed = excluded.secrets_sealed, last_error = '', updated_by = excluded.updated_by, updated_at = now()`,
    [actor.shopId, provider, sealed, actor.userId],
  );
}

function redact(message: string, creds: Record<string, string>): string {
  let text = message.replace(/\s+/g, " ").trim().slice(0, 300);
  for (const value of Object.values(creds)) {
    if (value.length >= 4) text = text.split(value).join("•••");
  }
  return text || "The connection failed.";
}

export async function pullConnection(
  q: Query,
  actor: ImportActor,
  providerRaw: string,
  opts: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<{ batches: { id: number; kind: string; filename: string }[] }> {
  assertImportAdmin(actor);
  const provider = providerOf(providerRaw);
  const adapter = connectorFor(provider);
  const env = opts.env ?? process.env;
  const row = (await q<Stored>(
    `select enabled, secrets_sealed, last_error, last_pulled_at
     from shop_import_connections where shop_id = $1 and provider = $2`,
    [actor.shopId, provider],
  ))[0];
  if (!row?.enabled || !row.secrets_sealed) {
    throw new ImportError("Save credentials before pulling. This connection is off.");
  }
  let creds: Record<string, string> = {};
  try {
    const parsed = JSON.parse(openSecret(row.secrets_sealed, env)) as unknown;
    const record = asRecord(parsed);
    creds = cleanCreds(adapter.fields, Object.fromEntries(Object.entries(record).map(([k, v]) => [k, String(v ?? "")])));
  } catch (err) {
    if (err instanceof ImportError && /Enter /.test(err.message)) throw err;
    throw new ImportError("Saved credentials could not be read. Enter them again.");
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const priorRefresh = creds.refreshToken ?? "";
  const keepRefresh = async () => {
    if ((creds.refreshToken ?? "") === priorRefresh) return;
    const sealed = sealSecret(JSON.stringify(creds), env);
    await q(
      `update shop_import_connections set secrets_sealed = $3, updated_by = $4, updated_at = now()
       where shop_id = $1 and provider = $2`,
      [actor.shopId, provider, sealed, actor.userId],
    );
  };
  let sheets: PullSheet[] = [];
  try {
    sheets = await adapter.pull(creds, fetchImpl);
    await keepRefresh();
    if (!sheets.length) throw new ImportError("Nothing to import from this connection.");
    const batches: { id: number; kind: string; filename: string }[] = [];
    for (const sheet of sheets) {
      if (!sheet.csv.trim()) continue;
      const id = await stageShared(q, actor, {
        kind: sheet.kind,
        filename: sheet.filename,
        bytes: new TextEncoder().encode(sheet.csv),
        sourceFormat: sheet.sourceFormat,
        options: sheet.options,
      });
      batches.push({ id, kind: sheet.kind, filename: sheet.filename });
    }
    if (!batches.length) throw new ImportError("Nothing to import from this connection.");
    await q(
      `update shop_import_connections set last_pulled_at = now(), last_error = '', updated_at = now()
       where shop_id = $1 and provider = $2`,
      [actor.shopId, provider],
    );
    return { batches };
  } catch (err) {
    await keepRefresh();
    const message = redact(err instanceof Error ? err.message : "The connection failed.", creds);
    await q(
      `update shop_import_connections set last_error = $3, updated_at = now() where shop_id = $1 and provider = $2`,
      [actor.shopId, provider, message],
    );
    throw new ImportError(message);
  }
}
