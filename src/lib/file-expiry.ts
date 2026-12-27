/**
 * A stored object is deleted by time only when its sidecar is an explicit
 * retention a person configured for that object. `retain <unix seconds>` is
 * that marker (a Sandbox drop's Keep for). Anything else is kept: no sidecar,
 * `none`, a bare timestamp, or text that does not parse.
 */

const RETAIN = /^retain ([1-9][0-9]{0,18})$/;

export type ExpiryMark =
  | { kind: "absent" }
  | { kind: "none" }
  | { kind: "retain"; until: number }
  | { kind: "ambiguous" };

export type VolumeExpiry = { mode: "none" } | { mode: "retain"; until: number };

export function noExpiry(): VolumeExpiry {
  return { mode: "none" };
}

/** Unix seconds for a Keep-for the person chose. Zero and junk are refused. */
export function configuredRetention(untilUnix: number): VolumeExpiry {
  if (!Number.isSafeInteger(untilUnix) || untilUnix <= 0) {
    throw new Error("That retention time is not set.");
  }
  return { mode: "retain", until: untilUnix };
}

export function expirySidecarText(expiry: VolumeExpiry | undefined): string | null {
  if (!expiry || expiry.mode === "none") return null;
  return `retain ${expiry.until}`;
}

/** Classify sidecar text. Blank and unknown text are not a retention. */
export function classifyExpiry(text: string | null | undefined): ExpiryMark {
  if (text == null) return { kind: "absent" };
  const raw = text.trim();
  if (raw === "" || raw === "none") return { kind: "none" };
  const match = RETAIN.exec(raw);
  if (!match) return { kind: "ambiguous" };
  const until = Number(match[1]);
  if (!Number.isSafeInteger(until) || until <= 0) return { kind: "ambiguous" };
  return { kind: "retain", until };
}

/**
 * True when sweep must leave the object in place.
 * A referenced drawing or module file is kept even if the sidecar says retain.
 * Ambiguous metadata is kept.
 */
export function sweepKeeps(mark: ExpiryMark, nowSec: number, referenced: boolean): boolean {
  if (referenced) return true;
  if (mark.kind !== "retain") return true;
  if (!Number.isSafeInteger(nowSec)) return true;
  return mark.until > nowSec;
}
