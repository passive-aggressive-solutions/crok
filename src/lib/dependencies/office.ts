/**
 * ONLYOFFICE lines for Diagnostics. The signer check is the session endpoint.
 * The editor is three more lines: document server /healthcheck, the api.js
 * URL the browser loads, and the callback URL the document server is given.
 */
import { officeApiSrc } from "../office.ts";
import { officePublicOrigin, officeSessionReachable } from "../../../scripts/office-health.mjs";
import { CHECK_TIMEOUT_MS, SLOW_MS, type DepState } from "./effect.ts";

type FetchLike = (url: string, init?: RequestInit) => Promise<{
  status?: number;
  headers?: { get?: (name: string) => string | null };
  body?: {
    getReader?: () => { read: () => Promise<{ value?: Uint8Array }>; cancel: () => Promise<void> };
    cancel?: () => Promise<void>;
  } | null;
}>;

export const OFFICE_HEALTH_PATH = "/healthcheck";
export const OFFICE_CALLBACK_PATH = "/crok/callback";
export const OFFICE_SESSION_PATH = "/crok/session";

export type OfficeLine = {
  id: "office_healthcheck" | "office_api" | "office_callback" | "office_signer";
  state: DepState;
  latencyMs: number | null;
  detail: string;
};

function withLatency(state: DepState, latencyMs: number | null, detail: string): { state: DepState; detail: string } {
  if ((state === "up" || state === "degraded") && latencyMs != null) {
    const slow = state === "up" && latencyMs > SLOW_MS;
    const next = slow ? "degraded" : state;
    const pace = slow ? `${detail.replace(/\.$/, "")} and slow, ${latencyMs} ms.` : `${detail.replace(/\.$/, "")} in ${latencyMs} ms.`;
    return { state: next, detail: pace };
  }
  return { state, detail };
}

export function classifyHealthcheck(status: number | null, latencyMs: number | null): Pick<OfficeLine, "state" | "detail"> {
  if (status === 200) return withLatency("up", latencyMs, "Document server healthcheck returned 200.");
  if (status == null) return { state: "down", detail: "Document server healthcheck did not answer." };
  return { state: "down", detail: `Document server healthcheck returned ${status}.` };
}

export function classifyApiScript(
  status: number | null,
  latencyMs: number | null,
  contentType: string,
  head: string,
): Pick<OfficeLine, "state" | "detail"> {
  if (status == null) return { state: "down", detail: "The editor script did not answer." };
  if (status >= 300 && status < 400) return { state: "degraded", detail: `Editor script api.js answered ${status}.` };
  const type = contentType.toLowerCase();
  const html = type.includes("html") || head.trimStart().startsWith("<");
  const script = type.includes("javascript") || type.includes("ecmascript");
  if (status === 200 && html) return { state: "down", detail: "The editor script URL returned a page instead of api.js." };
  if (status === 200 && !script && !head.trim()) return { state: "down", detail: "The editor script answered 200 with an empty body." };
  if (status === 200) return withLatency("up", latencyMs, "Editor script api.js returned 200.");
  return { state: "down", detail: `Editor script api.js returned ${status}.` };
}

export function classifyCallback(status: number | null, latencyMs: number | null): Pick<OfficeLine, "state" | "detail"> {
  if (status == null) return { state: "down", detail: "The callback URL the document server uses did not answer." };
  if (!officeSessionReachable(status)) return { state: "down", detail: `The callback URL the document server uses returned ${status}.` };
  return withLatency("up", latencyMs, `The callback URL the document server uses answered ${status}.`);
}

export function classifySigner(status: number | null, latencyMs: number | null): Pick<OfficeLine, "state" | "detail"> {
  if (status == null) return { state: "down", detail: "Office signer did not answer." };
  if (!officeSessionReachable(status)) return { state: "down", detail: `Office signer returned ${status}.` };
  return withLatency("up", latencyMs, `Office signer answered ${status}.`);
}

export function officeCheckUrls(origin: string): { healthcheck: string; api: string; callback: string; signer: string } {
  const base = origin.replace(/\/$/, "");
  return {
    healthcheck: `${base}${OFFICE_HEALTH_PATH}`,
    api: officeApiSrc(base),
    callback: `${base}${OFFICE_CALLBACK_PATH}`,
    signer: `${base}${OFFICE_SESSION_PATH}`,
  };
}

async function timed(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
  redirect: "manual" | "follow",
): Promise<{ status: number | null; latencyMs: number; contentType: string; head: string }> {
  const started = Date.now();
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect,
      credentials: "omit",
      headers: { accept: "*/*" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let head = "";
    const body = res.body;
    try {
      if (body && typeof body.getReader === "function") {
        const reader = body.getReader();
        const chunk = await reader.read();
        if (chunk.value) head = new TextDecoder().decode(chunk.value.slice(0, 64));
        await reader.cancel();
      } else {
        await body?.cancel?.();
      }
    } catch {
      /* status is enough */
    }
    const contentType = res.headers?.get?.("content-type") ?? "";
    return { status: typeof res.status === "number" ? res.status : null, latencyMs: Date.now() - started, contentType, head };
  } catch {
    return { status: null, latencyMs: Date.now() - started, contentType: "", head: "" };
  }
}

function missed(detail: string): OfficeLine[] {
  const line = (id: OfficeLine["id"], state: DepState): OfficeLine => ({ id, state, latencyMs: null, detail });
  return [
    line("office_healthcheck", "down"),
    line("office_api", "down"),
    line("office_signer", "down"),
    line("office_callback", "unchecked"),
  ];
}

/** Four lines. Callback is unchecked when there is no office address to call. */
export async function probeOfficeLines(
  env: Record<string, string | undefined>,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<OfficeLine[]> {
  const origin = officePublicOrigin(env);
  if (!origin.ok) {
    return missed("The office address is not a usable URL.");
  }
  const urls = officeCheckUrls(origin.origin);
  const [health, api, callback, signer] = await Promise.all([
    timed(urls.healthcheck, fetchImpl, timeoutMs, "manual"),
    timed(urls.api, fetchImpl, timeoutMs, "manual"),
    timed(urls.callback, fetchImpl, timeoutMs, "manual"),
    timed(urls.signer, fetchImpl, timeoutMs, "manual"),
  ]);
  const healthLine = classifyHealthcheck(health.status, health.latencyMs);
  const apiLine = classifyApiScript(api.status, api.latencyMs, api.contentType, api.head);
  const callbackLine = classifyCallback(callback.status, callback.latencyMs);
  const signerLine = classifySigner(signer.status, signer.latencyMs);
  return [
    { id: "office_healthcheck", latencyMs: health.status == null ? null : health.latencyMs, ...healthLine },
    { id: "office_api", latencyMs: api.status == null ? null : api.latencyMs, ...apiLine },
    { id: "office_callback", latencyMs: callback.status == null ? null : callback.latencyMs, ...callbackLine },
    { id: "office_signer", latencyMs: signer.status == null ? null : signer.latencyMs, ...signerLine },
  ];
}
