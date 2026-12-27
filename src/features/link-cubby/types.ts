/**
 * Link Cubby data model.
 *
 * An item is only a link (title + url + type) to something the person could
 * already open. Storing a link grants nothing. The server checks the address
 * again on save. Opening the link goes through the page that already checks
 * permission. Link Cubby never stores the target's content.
 */
import type { LinkCubbyItemType as ItemType, LinkCubbyTheme as Theme } from "@/lib/link-cubby-core";
import type { ItemAccess } from "@/lib/link-cubby-targets-core";

export type LinkCubbyItemType = ItemType;
export type LinkCubbyTheme = Theme;

export const ITEM_TYPES: { value: LinkCubbyItemType; label: string }[] = [
  { value: "link", label: "Link" },
  { value: "page", label: "Page" },
  { value: "estimate", label: "Estimate" },
  { value: "project", label: "Project" },
  { value: "doc", label: "Document" },
  { value: "report", label: "Report" },
  { value: "file", label: "File" },
  { value: "image", label: "Image" },
  { value: "video", label: "Video" },
  { value: "person", label: "Person" },
];

export interface LinkCubbyItem {
  id: string;
  title: string;
  /** http(s) URL, mailto:, or an app-relative path such as "/estimates/123". */
  url: string;
  type: LinkCubbyItemType;
  addedAt: number;
  /** Set by the server on load. "no_access" and "gone" rows hold a word, not the real title or address. */
  access?: ItemAccess;
  redacted?: boolean;
  /** Knapsack kind (place, file, screen set, link). Absent on older items. */
  kind?: import("@/lib/link-cubby-core").LinkCubbyKind;
  /** Screen sets: split pane paths and their pins. */
  panes?: string[];
  pins?: boolean[];
}

export interface LinkCubbyDrawer {
  id: string;
  name: string;
  /** Accent hue 0-360 used for the label LED. */
  hue: number;
  items: LinkCubbyItem[];
}

export interface LinkCubbyData {
  version: 1;
  drawers: LinkCubbyDrawer[];
  updatedAt: number;
}

export interface PageRef {
  title: string;
  url: string;
}
