/**
 * Hidden "sample sites" page (/lab/sites). Pure helpers, no I/O, so node --test can import them.
 *
 * Only the software owner may open it. Everyone else, signed in or not, gets a plain 404 so the
 * route does not show that it exists. The site files are never in a public folder: they are bundled
 * into the server build and served only through the owner-gated route handler.
 */

/**
 * Accounts that may open the page: the comma-separated CROK_ADMIN_EMAIL list.
 * Empty or unset means nobody, so the page stays hidden unless an install configures it.
 */
export function labSitesAllowedEmails(): string[] {
  const raw = typeof process !== "undefined" ? process.env?.CROK_ADMIN_EMAIL ?? "" : "";
  return raw.split(",").map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
}

/** The page, and the prefix of every file. */
export const LAB_SITES_PATH = "/lab/sites";

export type LabVariant = { id: string; title: string; blurb: string };

export const LAB_VARIANTS: readonly LabVariant[] = [
  {
    id: "sample",
    title: "Sample Controls Integration Co.",
    blurb: "The generic build: 13 pages, made-up company, placeholder content.",
  },
  {
    id: "preview",
    title: "Northline Integration (find-and-replace preview)",
    blurb: "The same files after one find-and-replace pass with Northline's public business details.",
  },
  {
    id: "concept",
    title: "Northline Controls v2 (concept site)",
    blurb: "A full replacement concept for Northline's controls division: services, edge AI lab, parts catalog, projects, careers.",
  },
];

/** The two Northline versions the gallery switch flips between: the current-site clone and the v2 concept. */
export const LAB_NORTHLINE_SWITCH: readonly { id: string; label: string }[] = [
  { id: "preview", label: "Current site" },
  { id: "concept", label: "v2 concept" },
];

/** One line on the gallery page: how fast the sample came together. */
export const LAB_SPEED_NOTE = "Built in 6 min 41 s on 2026-12-12";

/** Exact (trimmed, case-insensitive) match on the software owner's email. */
export function isLabSitesOwner(email: string | null | undefined): boolean {
  if (typeof email !== "string") return false;
  const who = email.trim().toLowerCase();
  return who.includes("@") && labSitesAllowedEmails().includes(who);
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
};

/** Photos and the favicon set (img/, icons/), stored in the repo as base64 text ("img/hero-1280.webp.b64") and served as bytes under the plain name. */
const IMAGE_TYPES: Record<string, string> = {
  webp: "image/webp",
  jpg: "image/jpeg",
  png: "image/png",
  ico: "image/vnd.microsoft.icon",
};

/** A bundled path ("/lab-sites/concept/img/a.webp.b64") to its served key ("concept/img/a.webp"). */
export function labKeyFromBundlePath(path: string): string {
  return path.replace(/^\/?lab-sites\//, "").replace(/\.b64$/, "");
}

function base64Bytes(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text.replace(/\s+/g, ""));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Headers on every site file. Forms are inert: nothing may be posted anywhere. */
export const LAB_SITE_HEADERS: Record<string, string> = {
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'none'; base-uri 'self'; frame-ancestors 'self'",
};

export type LabSiteResult =
  | { status: 200; headers: Record<string, string>; body: string | Uint8Array<ArrayBuffer> }
  | { status: 302; headers: Record<string, string>; body: "" }
  | { status: 404; headers: Record<string, string>; body: string };

/** Loaders keyed by file name inside lab-sites, for example "sample/index.html". Photo loaders return base64 text. */
export type LabFiles = Record<string, () => Promise<string>>;

/** The plain 404 every denied or unknown request gets. */
export function notFound(): LabSiteResult {
  return {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
    body: "Not found",
  };
}

/**
 * The part of the URL path after /lab/sites/, with its trailing slash kept. The router's splat param drops that
 * slash, and it decides between "directory" and "file without a slash", so the path is read from the request.
 */
export function labRestFromPath(pathname: string): string {
  const prefix = LAB_SITES_PATH + "/";
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
}

/**
 * Turn the part of the URL after /lab/sites/ into a file key, or null. Directories map to index.html.
 * Rejects anything that is not plain: dot segments, dotfiles, backslashes, encoded slashes, control characters.
 */
export function labFileKey(rest: string): { key: string; redirect?: string } | null {
  let path = rest;
  try {
    path = decodeURIComponent(rest);
  } catch {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f]/.test(path)) return null;
  const trailing = path.endsWith("/");
  const clean = path.split("/").filter((p) => p !== "");
  if (clean.length === 0) return null;
  for (const p of clean) {
    if (p === "." || p === ".." || p.startsWith(".")) return null;
  }
  const variant = clean[0]!;
  if (!LAB_VARIANTS.some((v) => v.id === variant)) return null;
  const last = clean[clean.length - 1]!;
  const hasExt = /\.[a-z0-9]+$/i.test(last);
  if (!hasExt && !trailing) {
    return { key: "", redirect: LAB_SITES_PATH + "/" + clean.map(encodeURIComponent).join("/") + "/" };
  }
  const key = hasExt ? clean.join("/") : clean.join("/") + "/index.html";
  return { key };
}

/**
 * The whole decision for one request: owner only, known variant, known file. Anything else is a plain 404.
 * `email` is the signed-in user's email as read from the database on the server, never from the request.
 */
export async function serveLabSite(input: { email: string | null | undefined; rest: string; files: LabFiles }): Promise<LabSiteResult> {
  if (!isLabSitesOwner(input.email)) return notFound();
  const found = labFileKey(input.rest);
  if (!found) return notFound();
  if (found.redirect) return { status: 302, headers: { location: found.redirect, "cache-control": "no-store" }, body: "" };
  return labFileResponse(found.key, input.files);
}

/** One known file by key ("concept/index.html"), with the site headers. A plain 404 for an unknown key or type. */
export async function labFileResponse(key: string, files: LabFiles): Promise<LabSiteResult> {
  const load = Object.prototype.hasOwnProperty.call(files, key) ? files[key] : undefined;
  if (!load) return notFound();
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  const image = IMAGE_TYPES[ext];
  if (image) {
    const bytes = base64Bytes(await load());
    return { status: 200, headers: { ...LAB_SITE_HEADERS, "content-type": image }, body: bytes };
  }
  const type = TYPES[ext];
  if (!type) return notFound();
  const body = await load();
  return { status: 200, headers: { ...LAB_SITE_HEADERS, "content-type": type }, body };
}

/** Where the easter egg sends the owner. Returned by the server only for the owner, so other users never receive it. */
export function labEggTargetFor(email: string | null | undefined): string | null {
  return isLabSitesOwner(email) ? LAB_SITES_PATH : null;
}

/** An address no route matches. The gate middleware sends denied gallery requests here. */
export const LAB_NOWHERE_PATH = "/__crok_not_found__";

/** The gallery page itself (not the site files under it). */
export function isLabGalleryPath(pathname: string): boolean {
  return pathname === LAB_SITES_PATH || pathname === LAB_SITES_PATH + "/";
}

/**
 * Where the gate middleware sends a request for the gallery: unchanged (null) for the owner, otherwise an address
 * that does not exist, so the answer is exactly the plain 404 an unknown address gets.
 */
export function labGalleryRewrite(pathname: string, owner: boolean): string | null {
  if (!isLabGalleryPath(pathname) || owner) return null;
  return LAB_NOWHERE_PATH;
}
