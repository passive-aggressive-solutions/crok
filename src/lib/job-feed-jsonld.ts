/**
 * schema.org JobPosting crawl rules. Pure: no network.
 * A board token is an https careers page or sitemap. The crawler honors
 * robots.txt, skips aggregator hosts, and keeps a short summary plus the
 * original job URL.
 */
import { createHash } from "node:crypto";
import { hostBlocked, httpsUrl, type RawListing, emptyRaw } from "./job-feed-core.ts";

const HOME = /kentucky|tennessee|\bky\b|\btn\b|nashville|louisville|knoxville|memphis|chattanooga|lexington|hopkinsville|owensboro|paducah|clarksville|murfreesboro|kingsport|cookeville|oak-ridge|oak ridge/i;

export function jsonLdExternalId(pageUrl: string): string {
  return `j${createHash("sha256").update(pageUrl).digest("hex").slice(0, 24)}`;
}

/** Job and sitemap links from one fetched document. Same host only. */
export function discoverUrls(body: string, pageUrl: string): { sitemaps: string[]; pages: string[] } {
  const base = new URL(pageUrl);
  if (looksLikeSitemap(body)) {
    const locs = sitemapLocs(body);
    const sitemaps: string[] = [];
    const pages: string[] = [];
    for (const loc of locs) {
      const abs = absoluteUrl(loc, base);
      if (!abs || !sameHost(abs, base) || hostBlocked(abs.hostname)) continue;
      if (/\.xml(\?|$)/i.test(abs.pathname) || /sitemap/i.test(abs.pathname)) sitemaps.push(abs.toString());
      else pages.push(abs.toString());
    }
    return { sitemaps, pages };
  }
  const pages: string[] = [];
  for (const href of htmlHrefs(body)) {
    const abs = absoluteUrl(href, base);
    if (!abs || !sameHost(abs, base) || hostBlocked(abs.hostname)) continue;
    if (!/^https:$/.test(abs.protocol)) continue;
    if (/\.(css|js|png|jpe?g|gif|svg|ico|pdf|zip)$/i.test(abs.pathname)) continue;
    if (/job|career|opening|position/i.test(abs.pathname + abs.search)) pages.push(abs.toString());
  }
  return { sitemaps: [], pages };
}

/** KY/TN-looking URLs first, then the rest. Caps the list. */
export function rankJobUrls(urls: string[], cap: number): string[] {
  const seen = new Set<string>();
  const home: string[] = [];
  const rest: string[] = [];
  for (const url of urls) {
    if (seen.has(url)) continue;
    seen.add(url);
    if (HOME.test(url)) home.push(url);
    else rest.push(url);
  }
  return [...home, ...rest].slice(0, cap);
}

export function jobPostingsFromHtml(html: string, pageUrl: string, employerName: string): RawListing[] {
  const out: RawListing[] = [];
  for (const node of jsonLdNodes(html)) {
    const types = nodeTypes(node);
    if (!types.includes("jobposting")) continue;
    const listing = postingToRaw(node, pageUrl, employerName);
    if (listing) out.push(listing);
  }
  return out;
}

function looksLikeSitemap(body: string): boolean {
  const t = body.trimStart().slice(0, 300).toLowerCase();
  return t.includes("<urlset") || t.includes("<sitemapindex");
}

function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) => decodeXml(m[1] ?? ""));
}

function htmlHrefs(html: string): string[] {
  return [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => decodeXml(m[1] ?? ""));
}

function absoluteUrl(href: string, base: URL): URL | null {
  const raw = href.trim();
  if (!raw || raw.startsWith("#") || raw.startsWith("mailto:") || raw.startsWith("javascript:")) return null;
  try {
    return new URL(raw, base);
  } catch {
    return null;
  }
}

function sameHost(url: URL, base: URL): boolean {
  return url.hostname.toLowerCase() === base.hostname.toLowerCase();
}

function decodeXml(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function jsonLdNodes(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const text = (match[1] ?? "").trim();
    if (!text) continue;
    try {
      collect(JSON.parse(text), out);
    } catch {
      /* one bad block does not drop the page */
    }
  }
  return out;
}

function collect(value: unknown, out: Record<string, unknown>[]): void {
  if (!value) return;
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out);
    return;
  }
  if (typeof value !== "object") return;
  const node = value as Record<string, unknown>;
  out.push(node);
  if (Array.isArray(node["@graph"])) collect(node["@graph"], out);
}

function nodeTypes(node: Record<string, unknown>): string[] {
  const t = node["@type"];
  const list = Array.isArray(t) ? t : [t];
  return list.filter((item) => typeof item === "string").map((item) => item.toLowerCase());
}

function postingToRaw(node: Record<string, unknown>, pageUrl: string, employerName: string): RawListing | null {
  const apply = httpsUrl(typeof node.url === "string" ? node.url : pageUrl) ?? httpsUrl(pageUrl);
  if (!apply) return null;
  const title = textField(node.title) || textField(node.name);
  if (!title) return null;
  const org = asRecord(node.hiringOrganization);
  const place = asRecord(node.jobLocation);
  const address = asRecord(place?.address);
  const salary = asRecord(node.baseSalary);
  const value = asRecord(salary?.value);
  return emptyRaw({
    externalId: jsonLdExternalId(apply),
    title,
    employer: textField(org?.name) || employerName,
    locationText: [textField(address?.addressLocality), textField(address?.addressRegion)].filter(Boolean).join(", "),
    city: textField(address?.addressLocality),
    region: textField(address?.addressRegion),
    country: textField(address?.addressCountry),
    remote: /telecommute/i.test(textField(node.jobLocationType)),
    postedAt: textField(node.datePosted) || null,
    summary: textField(node.description),
    category: textField(node.occupationalCategory),
    applyUrl: apply,
    payMin: numberField(value?.minValue ?? value?.value),
    payMax: numberField(value?.maxValue ?? value?.value),
    payUnit: unitField(textField(value?.unitText)),
    showPay: value != null,
  });
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function textField(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

function numberField(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function unitField(v: string): RawListing["payUnit"] {
  const t = v.toUpperCase();
  if (t.includes("HOUR")) return "hour";
  if (t.includes("WEEK")) return "week";
  if (t.includes("MONTH")) return "month";
  if (t.includes("YEAR")) return "year";
  return "";
}
