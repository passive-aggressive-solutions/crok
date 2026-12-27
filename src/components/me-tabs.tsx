import { useQuery } from "@tanstack/react-query";
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { cn } from "@/lib/cn";
import { getMailReach } from "@/lib/mail-reach";
import { meTabIsCurrent, meTabs, withoutMailTabs, type MeTab } from "@/lib/me-tabs";
import { useStickyBar } from "@/lib/sticky-obstruction";
import { LEAVE_PROMPT, unsavedActive } from "@/lib/save-standard";
import { useMyAccess } from "@/lib/use-access";

/**
 * One tab bar for every page under /me. Same chrome as Shop desk settings
 * (role=tab, selected border) and the Estimate tab strips (one row that
 * scrolls sideways). Each tab is a real link. A dirty form asks before leaving.
 *
 * `page` sticks under the app header while the document scrolls.
 * `fill` is for AppShell fill. That header is already in the column, and main
 * is the box under it. Sticking to `--app-header` shifts this strip down over
 * the page heading and leaves a gap above the tabs.
 * A split pane does the same: the header sits outside the pane scroller.
 * styles.css zeros the homepage inset there, and in an embedded pane.
 */
export function MeTabs({ dock = "page" }: { dock?: "page" | "fill" }) {
  // Mail tabs show only once the server says this browser is on the home network or overlay VPN.
  const reach = useQuery({ queryKey: ["mail", "reach"], queryFn: () => getMailReach(), staleTime: 60_000, retry: false });
  const all = meTabs(useMyAccess());
  const tabs = reach.data?.onNetwork === true ? all : withoutMailTabs(all);
  const inFill = dock === "fill";
  const barRef = useStickyBar(inFill ? "inline" : "top");
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const router = useRouter();

  function onClick(e: MouseEvent<HTMLAnchorElement>, tab: MeTab) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (meTabIsCurrent(tab, pathname)) {
      e.preventDefault();
      return;
    }
    if (!unsavedActive()) return;
    e.preventDefault();
    if (!window.confirm(LEAVE_PROMPT)) return;
    router.history.push(tab.path, undefined, { ignoreBlocker: true });
  }

  return (
    <div
      ref={barRef}
      role="tablist"
      aria-label="Me"
      data-testid="me-tabs"
      className={cn(
        "mb-2 flex w-full min-w-0 shrink-0 gap-1 overflow-x-auto border-b border-border bg-bg pb-px",
        inFill ? null : "sticky top-[var(--app-header,0px)] z-20",
      )}
    >
      {tabs.map((tab) => {
        const on = meTabIsCurrent(tab, pathname);
        return (
          <Link
            key={tab.id}
            to={tab.path}
            role="tab"
            aria-selected={on}
            data-testid={`me-tab-${tab.id}`}
            onClick={(e) => onClick(e, tab)}
            className={cn(
              "inline-flex h-8 min-h-8 shrink-0 items-center whitespace-nowrap rounded-t-sm border border-b-0 px-3 text-xs font-medium max-sm:h-11 max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-h-11",
              on ? "-mb-px border-border bg-surface text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
