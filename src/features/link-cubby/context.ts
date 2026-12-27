import { createContext, useContext } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { eventKeepsBrowserMenu } from "@/lib/ui/context-menu";
import type { LinkCubbyData, LinkCubbyItem, LinkCubbyItemType, LinkCubbyTheme, PageRef } from "./types";

export interface LinkCubbyApi {
  /** Overlay visibility. */
  isOpen: boolean;
  open(drawerId?: string): void;
  close(): void;
  toggle(): void;

  status: "loading" | "ready";
  data: LinkCubbyData;
  /** Which drawer is slid open (only one at a time). */
  openDrawerId: string | null;
  setOpenDrawer(id: string | null): void;

  addLink(
    drawerId: string,
    link: { title: string; url: string; type?: LinkCubbyItemType; kind?: LinkCubbyItem["kind"]; panes?: string[]; pins?: boolean[] },
  ): LinkCubbyItem | null;
  addCurrentPage(drawerId?: string): LinkCubbyItem | null;
  removeItem(drawerId: string, itemId: string): void;
  moveItem(itemId: string, toDrawerId: string): void;
  renameDrawer(drawerId: string, name: string): void;
  addDrawer(name?: string): string | null;
  removeDrawer(drawerId: string): void;
  /** Opens an item via the host's `onOpenLink` (server must re-check permissions). */
  openLink(item: LinkCubbyItem): void;

  theme: LinkCubbyTheme;
  setTheme(t: LinkCubbyTheme): void;
  /** Open the glass context menu at a point, e.g. from a custom trigger. */
  showContextMenu(x: number, y: number, target?: PageRef): void;
  /** Id of the drawer links get added to by default (last one used). */
  lastDrawerId: string | null;
  toast(message: string): void;
}

export const LinkCubbyContext = createContext<LinkCubbyApi | null>(null);

export function useLinkCubby(): LinkCubbyApi {
  const c = useContext(LinkCubbyContext);
  if (!c) throw new Error("useLinkCubby() must be used inside <LinkCubbyProvider>");
  return c;
}

/**
 * For hosts that want the Cubby menu only on part of the UI (provider prop
 * `contextMenu="manual"`):  <div {...useLinkCubbyContextMenu()}>…</div>
 * Shift+right-click still gets the native browser menu.
 */
export function useLinkCubbyContextMenu() {
  const { showContextMenu } = useLinkCubby();
  return {
    onContextMenu: (e: ReactMouseEvent) => {
      if (eventKeepsBrowserMenu(e)) return;
      e.preventDefault();
      const a = (e.target as HTMLElement).closest?.("a[href]") as HTMLAnchorElement | null;
      showContextMenu(e.clientX, e.clientY, a ? { title: a.textContent?.trim() || a.href, url: a.href } : undefined);
    },
  };
}
