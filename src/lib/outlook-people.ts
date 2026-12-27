import { normalizeEmail } from "./shop.ts";

export type ParsedPerson = {
  name: string;
  email: string;
};

const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function decodeMailto(href: string): string {
  try {
    const raw = href.replace(/^mailto:/i, "").split("?")[0] || "";
    return decodeURIComponent(raw).trim();
  } catch {
    return href.replace(/^mailto:/i, "").split("?")[0] || "";
  }
}

function titleFromLocal(email: string): string {
  const local = (email.split("@")[0] || "").replace(/[._+]+/g, " ").trim();
  return local.replace(/\b\w/g, (c) => c.toUpperCase()) || email;
}

function cleanName(raw: string, email: string): string {
  const name = raw.replace(/["'<>[\]()]/g, " ").replace(/\s+/g, " ").trim();
  if (!name || name.toLowerCase() === email.toLowerCase()) return titleFromLocal(email);
  if (/^[^@\s]+@[^@\s]+$/.test(name)) return titleFromLocal(email);
  return name;
}

function takeFromHtml(html: string): ParsedPerson[] {
  const out: ParsedPerson[] = [];
  const re = /<a[^>]+href=["']mailto:([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const email = normalizeEmail(decodeMailto(m[1] || ""));
    if (!email.includes("@")) continue;
    const label = (m[2] || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ");
    out.push({ email, name: cleanName(label, email) });
  }
  return out;
}

function tokensFromText(text: string): string[] {
  const src = text.replace(/\u00a0/g, " ").replace(/\r/g, "");
  if (src.includes(";")) return src.split(";");
  if (/\n/.test(src)) return src.split(/\n+/);
  if (src.includes(",") && (src.match(EMAIL_RE) || []).length > 1) {
    return src.split(/,(?=[^"]*(?:"[^"]*"[^"]*)*$)/);
  }
  return [src];
}

function takeFromText(text: string): ParsedPerson[] {
  const out: ParsedPerson[] = [];
  for (const raw of tokensFromText(text)) {
    const chunk = raw.trim();
    if (!chunk) continue;
    const found = chunk.match(EMAIL_RE) || [];
    if (!found.length) continue;
    const email = normalizeEmail(found[0] || "");
    if (!email.includes("@")) continue;
    const before = chunk.slice(0, chunk.toLowerCase().indexOf(email.toLowerCase()));
    out.push({ email, name: cleanName(before, email) });
  }
  if (out.length) return out;
  const leftover = text.match(EMAIL_RE) || [];
  return leftover.map((e) => {
    const email = normalizeEmail(e);
    return { email, name: titleFromLocal(email) };
  });
}

export function parseOutlookPeople(input: { text?: string; html?: string }): ParsedPerson[] {
  const html = (input.html || "").trim();
  const text = (input.text || "").trim();
  const fromHtml = html ? takeFromHtml(html) : [];
  const fromText = text ? takeFromText(text) : [];
  const rows = fromHtml.length ? fromHtml : fromText;
  const seen = new Set<string>();
  const unique: ParsedPerson[] = [];
  for (const row of rows) {
    if (!row.email.includes("@")) continue;
    if (seen.has(row.email)) continue;
    seen.add(row.email);
    unique.push(row);
  }
  return unique;
}
