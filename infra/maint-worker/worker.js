/**
 * CROK scheduled-maintenance Worker. Off by default. Not deployed by merge.
 */
import page from "./page.html";

const ORIGIN_DOWN = new Set([
  502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530,
]);

function htmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Constant-time compare of two strings. Length mismatches still scan. */
export function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const left = enc.encode(String(a ?? ""));
  const right = enc.encode(String(b ?? ""));
  const len = Math.max(left.length, right.length, 1);
  let diff = left.length ^ right.length;
  for (let i = 0; i < len; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

function cookieValue(header, name) {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function isForced(env, hostname) {
  const raw = String(env?.MAINT_FORCE ?? "off").trim();
  if (!raw || raw.toLowerCase() === "off") return false;
  const host = String(hostname || "").toLowerCase();
  return raw.split(",").some((item) => item.trim().toLowerCase() === host);
}

function bypassOk(request, env) {
  const secret = env?.MAINT_BYPASS;
  if (secret == null || secret === "") return false;
  const got = cookieValue(request.headers.get("Cookie") || "", "crok_maint_bypass");
  if (got == null) return false;
  return timingSafeEqual(got, secret);
}

function wantsJson(request) {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return true;
  const accept = request.headers.get("Accept") || "";
  return accept.toLowerCase().includes("application/json");
}

function maintenanceResponse(request, env) {
  const raw = env?.MAINT_ETA;
  const eta = raw == null || String(raw).trim() === "" ? "shortly" : String(raw);
  const headers = {
    "Retry-After": "600",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
  };
  const head = request.method.toUpperCase() === "HEAD";
  if (wantsJson(request)) {
    headers["Content-Type"] = "application/json; charset=utf-8";
    return new Response(head ? null : JSON.stringify({ maintenance: true }), {
      status: 503,
      headers,
    });
  }
  headers["Content-Type"] = "text/html; charset=utf-8";
  const html = String(page).replace(/__ETA__/g, htmlEscape(eta));
  return new Response(head ? null : html, { status: 503, headers });
}

export default {
  async fetch(request, env) {
    const hostname = new URL(request.url).hostname;
    if (isForced(env, hostname) && !bypassOk(request, env)) {
      return maintenanceResponse(request, env);
    }
    try {
      const r = await fetch(request);
      if (ORIGIN_DOWN.has(r.status)) return maintenanceResponse(request, env);
      return r;
    } catch {
      return maintenanceResponse(request, env);
    }
  },
};
