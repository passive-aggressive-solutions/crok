import sanitizeHtml from "sanitize-html";

/**
 * Server-side HTML sanitizer for received mail. The output is shown in a
 * sandboxed iframe (no scripts, no same-origin) with a strict CSP, so this is
 * the first of two walls, not the only one.
 *
 * Remote images are blocked by default: their src moves to data-blocked-src and
 * a 1x1 transparent placeholder is shown, so opening a message does not tell a
 * sender (tracking pixel) that it was read. `allowRemote` restores them.
 * `cid:` inline images are rewritten through `inline` when given.
 */

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

export type SanitizeResult = { html: string; blockedImages: number };

export function sanitizeMailHtml(
  html: string,
  opts: { allowRemote?: boolean; inline?: (cid: string) => string | null } = {},
): SanitizeResult {
  let blocked = 0;
  const out = sanitizeHtml(html, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      "img",
      "font",
      "center",
      "span",
      "u",
      "s",
      "strike",
      "small",
      "big",
    ],
    allowedAttributes: {
      "*": ["style", "align", "valign", "width", "height", "bgcolor", "color", "dir", "title", "class"],
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt", "width", "height", "data-blocked-src", "style"],
      font: ["face", "size", "color"],
      table: ["border", "cellpadding", "cellspacing", "width", "bgcolor", "align", "role"],
      td: ["colspan", "rowspan", "width", "height", "bgcolor", "align", "valign", "nowrap"],
      th: ["colspan", "rowspan", "width", "height", "bgcolor", "align", "valign", "nowrap"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel", "cid", "data"],
    allowedSchemesByTag: { img: ["http", "https", "cid", "data"], a: ["http", "https", "mailto", "tel"] },
    allowProtocolRelative: false,
    // Styles can carry url(...) beacons; drop any declaration that loads something.
    allowedStyles: undefined,
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, target: "_blank", rel: "noopener noreferrer nofollow" },
      }),
      img: (tagName, attribs) => {
        const src = (attribs.src ?? "").trim();
        if (src.toLowerCase().startsWith("cid:")) {
          const rewritten = opts.inline?.(src.slice(4).replace(/^<|>$/g, "")) ?? null;
          return { tagName, attribs: { ...attribs, src: rewritten ?? PIXEL } };
        }
        if (/^data:image\/(png|gif|jpe?g|webp);/i.test(src)) return { tagName, attribs };
        if (/^https?:/i.test(src)) {
          if (opts.allowRemote) return { tagName, attribs };
          blocked += 1;
          return { tagName, attribs: { ...attribs, src: PIXEL, "data-blocked-src": src } };
        }
        return { tagName, attribs: { ...attribs, src: PIXEL } };
      },
    },
    exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
    nonTextTags: ["style", "script", "textarea", "option", "noscript", "title", "head"],
  });
  // Strip CSS that can fetch (url(), @import, expression()) unless remote content is allowed.
  const cleaned = opts.allowRemote
    ? out
    : out.replace(/style="([^"]*)"/gi, (_m, css: string) => {
        const safe = css
          .split(";")
          .filter((d) => !/url\s*\(|@import|expression\s*\(|behavior\s*:/i.test(d))
          .join(";");
        return `style="${safe}"`;
      });
  return { html: cleaned, blockedImages: blocked };
}

/** Wraps sanitized HTML in a document with a CSP that forbids scripts and (by default) remote loads. */
export function mailFrameDoc(bodyHtml: string, allowRemote: boolean): string {
  const img = allowRemote ? "data: https: http:" : "data:";
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#1d232a;margin:0;padding:12px;word-wrap:break-word}img{max-width:100%;height:auto}blockquote{border-left:3px solid #ccd;margin:0 0 0 4px;padding-left:10px;color:#556}</style></head><body>${bodyHtml}</body></html>`;
}

/** Plain text to safe HTML (links kept as text). */
export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<pre style="white-space:pre-wrap;font:inherit;margin:0">${esc}</pre>`;
}
