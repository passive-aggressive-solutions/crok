/**
 * Copy for a failed office-signer fetch in the browser.
 * An HTTP status is the signer's answer (for example 502 when the office container is down).
 * Origin or CORS is mentioned only when the browser hid the response.
 * A clock suffix is device-local text from the caller. A string that says UTC is dropped.
 */

const STATUS_RE = /\b(?:session|office|status)\s+(\d{3})\b/i;
const OPAQUE_RE = /failed to fetch|networkerror|load failed|access-control-allow-origin|\bcors\b|opaque response/i;

/** HTTP status carried by an office fetch error, or null when the browser hid it. */
export function officeHttpStatus(message: string): number | null {
  const match = STATUS_RE.exec(message);
  if (!match?.[1]) return null;
  const code = Number(match[1]);
  if (!Number.isInteger(code) || code < 100 || code > 599) return null;
  return code;
}

/** True when the browser threw a CORS or opaque network error and there is no status. */
export function officeFetchIsOpaque(message: string): boolean {
  return OPAQUE_RE.test(message);
}

function clockSuffix(when: string | undefined): string {
  const text = String(when ?? "").replace(/\s+/g, " ").trim();
  if (!text || /\bUTC\b/i.test(text)) return "";
  return ` at ${text}`;
}

/**
 * User-facing line for a signer failure, or null when this error is something else.
 * `when` is already formatted on the device clock (no time zone name).
 */
export function officeReachDetail(message: string, label = "Office", when?: string): string | null {
  const who = label.trim() || "Office";
  const clock = clockSuffix(when);
  const status = officeHttpStatus(message);
  if (status != null) {
    return `${who} could not open. Office signer returned ${status}${clock}.`;
  }
  if (officeFetchIsOpaque(message)) {
    return `${who} could not reach the office signer. The browser hid the response (origin or CORS)${clock}.`;
  }
  return null;
}
