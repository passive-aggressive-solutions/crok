import { isMailAdmin } from "./mail/settings-core.ts";
import { canOpenScreen, screenByNo, type RoleGrants } from "./screens.ts";

export type MeLink = { screenNo: number; label: string; path: string };

/** Shortcuts on the ME home screen. adminOnly links also need a mail admin. */
const ME_LINKS: (MeLink & { adminOnly?: boolean })[] = [
  { screenNo: 430, label: "Inbox", path: "/me/inbox" },
  { screenNo: 440, label: "Company mail", path: "/me/mail-settings", adminOnly: true },
];

/** The ME home links this viewer may open, gated the same way as the app shell. */
export function meHomeLinks(my: {
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  access: Record<string, string>;
  grants: RoleGrants;
  installOps?: boolean;
}): MeLink[] {
  return ME_LINKS.filter((l) => {
    const sc = screenByNo(l.screenNo);
    if (!sc) return false;
    if (l.adminOnly && !isMailAdmin(my)) return false;
    return canOpenScreen(
      { isOwner: my.isOwner, isDeveloper: my.isDeveloper, access: my.access, grants: my.grants, installOps: my.installOps },
      sc,
    );
  }).map(({ screenNo, label, path }) => ({ screenNo, label, path }));
}
