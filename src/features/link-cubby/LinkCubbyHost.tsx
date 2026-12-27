import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { loadLinkCubby, saveLinkCubbyPrefs, type LinkCubbyRow } from "@/lib/link-cubby";
import { cleanPagePath, LINK_CUBBY_SHORTCUT } from "@/lib/link-cubby-core";
import { screenForPath } from "@/lib/screens";
import { eventKeepsBrowserMenu } from "@/lib/ui/context-menu";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { LinkCubbyProvider } from "./LinkCubbyProvider";
import { useLinkCubbyGlass } from "./glass";
import { createServerLinkCubbyStore, type ServerLinkCubbyStore } from "./server-store";
import type { LinkCubbyItem, LinkCubbyTheme } from "./types";

export const LINK_CUBBY_QUERY = ["link-cubby"] as const;

function pageTitle(): string {
  const raw = typeof document === "undefined" ? "" : document.title;
  const title = raw.replace(/\s+[·|—–-]\s*CROK\s*$/i, "").trim();
  return title || "This page";
}

function currentPage() {
  if (typeof location === "undefined") return { title: "This page", url: "/" };
  const url = cleanPagePath(`${location.pathname}${location.search}${location.hash}`);
  let title = pageTitle();
  // Most screens share the bare title "CROK". Name the link from the screen instead.
  if (title === "This page" || /^CROK$/i.test(title)) title = screenForPath(location.pathname, location.search)?.label ?? title;
  return { title, url };
}

/** The split panes are frames of the top page. Only the top document gets a cabinet. */
function isTopDocument(): boolean {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

function openPointer(router: ReturnType<typeof useRouter>, item: LinkCubbyItem) {
  // Rows saved from a split pane hold ?embed. Drop it so the page opens whole.
  const url = cleanPagePath(item.url);
  if (url.startsWith("/") && !url.startsWith("//")) {
    router.history.push(url);
    return;
  }
  if (url.startsWith("mailto:")) {
    window.location.assign(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

function ReadyHost({ children, seed }: { children: ReactNode; seed: LinkCubbyRow }) {
  const router = useRouter();
  const qc = useQueryClient();
  const glass = useLinkCubbyGlass();
  const storeRef = useRef<ServerLinkCubbyStore | null>(null);
  if (!storeRef.current) storeRef.current = createServerLinkCubbyStore(seed);
  const store = storeRef.current;

  useEffect(() => {
    if (seed.revision > store.revision()) store.setRevision(seed.revision);
  }, [seed.revision, store]);

  useEffect(() => {
    const onCtx = (event: MouseEvent) => {
      if (!eventKeepsBrowserMenu(event)) return;
      event.stopPropagation();
    };
    document.addEventListener("contextmenu", onCtx, true);
    return () => document.removeEventListener("contextmenu", onCtx, true);
  }, []);

  const onThemeChange = useCallback(
    (theme: LinkCubbyTheme) => {
      if (theme === seed.theme) return;
      void saveLinkCubbyPrefs({ data: { revision: store.revision(), theme } }).then((next) => {
        if (!next.ok) return;
        store.setRevision(next.revision);
        qc.setQueryData<LinkCubbyRow>(LINK_CUBBY_QUERY, (cur) =>
          cur ? { ...cur, theme: next.theme, menuOn: next.menuOn, revision: next.revision } : cur,
        );
      });
    },
    [qc, seed.theme, store],
  );

  const onOpenLink = useCallback((item: LinkCubbyItem) => openPointer(router, item), [router]);

  return (
    <LinkCubbyProvider
      store={store}
      initialTheme={seed.theme}
      contextMenu={seed.menuOn ? "global" : "off"}
      shortcut={LINK_CUBBY_SHORTCUT}
      glass={glass}
      onThemeChange={onThemeChange}
      onOpenLink={onOpenLink}
      getCurrentPage={currentPage}
    >
      {children}
    </LinkCubbyProvider>
  );
}

/** Link Cubby for a signed-in person. Signed-out pages render the children alone. */
export function LinkCubbyHost({ children }: { children: ReactNode }) {
  const { user } = useCurrentUserState();
  const q = useQuery({
    queryKey: LINK_CUBBY_QUERY,
    queryFn: () => loadLinkCubby(),
    enabled: Boolean(user),
    staleTime: 30_000,
  });
  if (!user || !q.data || !isTopDocument()) return <>{children}</>;
  return <ReadyHost seed={q.data}>{children}</ReadyHost>;
}
