import { sanitizeUrl, type LinkCubbyItemType } from "@/lib/link-cubby-core";
import type { LinkCubbyData, LinkCubbyDrawer } from "./types";

export { sanitizeUrl };

/**
 * Persistence seam. The signed-in app passes a server store.
 * Memory is for tests and a provider mounted without a store.
 */
export interface LinkCubbyStore {
  load(): Promise<LinkCubbyData | null> | LinkCubbyData | null;
  save(data: LinkCubbyData): Promise<void> | void;
  /** Ask the server again which shortcuts this person may open. Called when the cabinet opens. */
  refresh?(): Promise<LinkCubbyData | null>;
  /** Ask the server just before an in-app shortcut opens. The address comes back from the server. */
  check?(item: { id: string }): Promise<{ ok: true; url: string } | { ok: false; access: "no_access" | "gone" }>;
}

export class MemoryLinkCubbyStore implements LinkCubbyStore {
  constructor(private data: LinkCubbyData | null = null) {}
  load() {
    return this.data;
  }
  save(d: LinkCubbyData) {
    this.data = d;
  }
}

export const newId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 14);

export function guessType(url: string): LinkCubbyItemType {
  const u = url.toLowerCase();
  if (u.startsWith("mailto:")) return "person";
  if (/\.(png|jpe?g|gif|webp|svg)(\?|$)/.test(u)) return "image";
  if (/\.(mp4|mov|webm)(\?|$)|youtube\.com|youtu\.be|vimeo\.com/.test(u)) return "video";
  if (/\.(pdf|docx?|xlsx?|pptx?|txt|md)(\?|$)|docs\.google/.test(u)) return "doc";
  if (/\.(zip|dwg|dxf|csv|3mf|stl)(\?|$)/.test(u)) return "file";
  if (/estimate/.test(u)) return "estimate";
  if (/project|job/.test(u)) return "project";
  if (/report/.test(u)) return "report";
  return "link";
}

/** One empty drawer. Real accounts start here. Nothing is written until the person adds a link. */
export function emptyLinkCubby(): LinkCubbyData {
  const drawer: LinkCubbyDrawer = { id: newId(), name: "Links", hue: 36, items: [] };
  return { version: 1, updatedAt: Date.now(), drawers: [drawer] };
}

