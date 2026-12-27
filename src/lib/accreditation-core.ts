import { uploadMaxBytes, uploadMaxLabel } from "./upload-limit.ts";

/**
 * Accreditation logos (ISO 9001, safety, trade certs, etc.) on printed / PDF estimates.
 *
 * - The shop keeps one library. Only Owner / Admin (or a developer) can change it or its defaults.
 * - Admin defaults: which logos are on, and where the strip prints (header or footer).
 * - Each estimate starts from those defaults. An estimate can override the logo picks and/or the
 *   placement; null means "follow the admin default", so "reset to default" just clears both.
 * Pure helpers only, so they can be tested without a database.
 */
export const ACCRED_PLACEMENTS = ["header", "footer"] as const;
export type AccredPlacement = (typeof ACCRED_PLACEMENTS)[number];

export const ACCRED_MAX_BYTES = uploadMaxBytes();
export const ACCRED_MAX_LABEL = uploadMaxLabel();
export const ACCRED_MAX_LOGOS = 24;
export const ACCRED_NAME_MAX = 80;

/** Raster only. SVG is refused because it can carry script. */
export const ACCRED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type AccredType = (typeof ACCRED_TYPES)[number];

export type AccredLogo = {
  id: number;
  name: string;
  src: string;
  sortOrder: number;
  isDefault: boolean;
};

export type AccredDefaults = { placement: AccredPlacement };

export type EstimateAccredOverride = {
  /** null = use the admin default picks. */
  logoIds: number[] | null;
  /** null = use the admin default placement. */
  placement: AccredPlacement | null;
};

export type ResolvedAccred = {
  placement: AccredPlacement;
  logos: AccredLogo[];
  /** True when the estimate follows the admin defaults for both picks and placement. */
  usingDefaults: boolean;
};

export function isPlacement(v: unknown): v is AccredPlacement {
  return v === "header" || v === "footer";
}

/** Detect the real image type from the file's first bytes; the browser-sent type is not trusted. */
export function sniffImageType(buf: Uint8Array): AccredType | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "image/gif";
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** Client-side check before sending; the server checks again. Returns an error message or null. */
export function accredClientError(file: { size: number; type: string }): string | null {
  if (file.size > ACCRED_MAX_BYTES) return `Logo is over ${ACCRED_MAX_LABEL}. Use a smaller image.`;
  if (file.type && !(ACCRED_TYPES as readonly string[]).includes(file.type)) return "Use a PNG, JPG, WebP or GIF image.";
  return null;
}

/** URL the browser loads a logo from. Bytes are never inlined as base64 in API responses. */
export function accredLogoUrl(id: number, version: string): string {
  return `/api/accred-logo?id=${id}&v=${encodeURIComponent(version)}`;
}

/** Validate an upload. Returns the sniffed type or throws a plain message. */
export function validateAccredUpload(buf: Uint8Array): AccredType {
  if (buf.length === 0) throw new Error("That file is empty.");
  if (buf.length > ACCRED_MAX_BYTES) throw new Error(`Logo is over ${ACCRED_MAX_LABEL}. Use a smaller image.`);
  const type = sniffImageType(buf);
  if (!type) throw new Error("Use a PNG, JPG, WebP or GIF image.");
  return type;
}

export function cleanAccredName(raw: string): string {
  const base = String(raw ?? "")
    .replace(/[/\\]/g, "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, ACCRED_NAME_MAX);
  return base || "Accreditation";
}

/** Who can manage the library and defaults: owner, developer, or estimate admin access. */
export function canManageAccred(me: {
  isOwner: boolean;
  isDeveloper: boolean;
  role: string;
  access?: Record<string, string> | null;
}): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  if (me.role === "owner" || me.role === "developer") return true;
  return (me.access?.estimate ?? "none") === "admin";
}

export const ACCRED_ADMIN_ONLY = "Only an owner or an estimate admin can change accreditation logos.";

/** Move one logo up or down; returns the ids in their new order. */
export function moveInOrder(ids: number[], id: number, dir: "up" | "down"): number[] {
  const out = [...ids];
  const i = out.indexOf(id);
  if (i < 0) return out;
  const j = dir === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Parse the stored per-estimate pick list (JSON text). Anything unreadable means "use default". */
export function parseLogoIds(raw: unknown): number[] | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(v)) return null;
  const ids = v.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return [...new Set(ids)];
}

/** What prints on one estimate: library order, estimate picks (or defaults), estimate placement (or default). */
export function resolveEstimateAccred(
  library: AccredLogo[],
  defaults: AccredDefaults,
  override: EstimateAccredOverride,
): ResolvedAccred {
  const ordered = [...library].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const picks = override.logoIds ? new Set(override.logoIds) : null;
  const logos = ordered.filter((l) => (picks ? picks.has(l.id) : l.isDefault) && Boolean(l.src));
  const placement = isPlacement(override.placement) ? override.placement : defaults.placement;
  return {
    placement,
    logos,
    usingDefaults: override.logoIds === null && override.placement === null,
  };
}

/** Read a bytea value from either driver shape (Buffer, Uint8Array, or "\\x…" hex text). */
export function byteaToBuffer(data: unknown): Buffer | null {
  if (data == null) return null;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (typeof data === "string") return data.startsWith("\\x") ? Buffer.from(data.slice(2), "hex") : Buffer.from(data, "binary");
  if (typeof data === "object" && Array.isArray((data as { data?: unknown }).data)) return Buffer.from((data as { data: number[] }).data);
  return null;
}
