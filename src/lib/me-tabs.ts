import { isMailAdmin } from "./mail/settings-core.ts";
import { canOpenScreen, screenByNo, type RoleGrants } from "./screens.ts";

/**
 * Pages under /me, in tab order.
 *
 * Overview is ME home (S-12): widgets, greeting, customize. Kept because it
 * is a homepage, not a tile menu.
 * Inbox (S-430) and Company mail (S-440) are stage "new": owner and developer.
 * Company mail also needs a mail admin. The server still refuses everyone else.
 * My Files (S-420) is open unless a role turns that screen off.
 * Settings (S-13) is each person's own page (time rules, security, appearance).
 *
 * Not tabs: Approvals (/approvals) and Feedback (/feedback) are the Me module
 * but not under /me. Time is /time. There is no separate profile route.
 */
export const ME_TABS = [
  { id: "overview", label: "Overview", path: "/me" },
  { id: "inbox", label: "Inbox", path: "/me/inbox", screenNo: 430 },
  { id: "mail", label: "Company mail", path: "/me/mail-settings", screenNo: 440, adminOnly: true },
  { id: "files", label: "My Files", path: "/me/files", screenNo: 420 },
  { id: "settings", label: "Settings", path: "/me/settings" },
] as const;

export type MeTabId = (typeof ME_TABS)[number]["id"];
export type MeTab = { id: MeTabId; label: string; path: string };

export type MeViewer = {
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  access: Record<string, string>;
  grants: RoleGrants;
  installOps?: boolean;
};

/** Tabs this person may open. Same gates as the screen, plus mail admin for Company mail. */
export function meTabs(my: MeViewer): MeTab[] {
  return ME_TABS.filter((tab) => {
    if (!("screenNo" in tab)) return true;
    const sc = screenByNo(tab.screenNo);
    if (!sc) return false;
    if ("adminOnly" in tab && tab.adminOnly && !isMailAdmin(my)) return false;
    return canOpenScreen(
      {
        isOwner: my.isOwner,
        isDeveloper: my.isDeveloper,
        access: my.access,
        grants: my.grants,
        installOps: my.installOps,
      },
      sc,
    );
  }).map(({ id, label, path }) => ({ id, label, path }));
}

/** Inbox and Company mail open only on the home network or overlay VPN. Off-network they are hidden. */
export function withoutMailTabs<T extends { id: string }>(tabs: T[]): T[] {
  return tabs.filter((tab) => tab.id !== "inbox" && tab.id !== "mail");
}

/** Overview is only /me, never a child such as /me/files. */
export function meTabIsCurrent(tab: Pick<MeTab, "path">, pathname: string): boolean {
  if (tab.path === "/me") return pathname === "/me" || pathname === "/me/";
  return pathname === tab.path || pathname.startsWith(`${tab.path}/`);
}
