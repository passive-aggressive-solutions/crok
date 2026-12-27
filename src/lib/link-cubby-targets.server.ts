/**
 * Server side of Link Cubby shortcuts: the access rules, one person at a time.
 * Estimates and proposals follow the job page rule (job-scope.ts). Screens
 * follow the shell rule (screens.ts canOpenScreen).
 */
import { shopAccessFor } from "@/lib/access";
import { getSql } from "@/lib/db";
import { estimateReadScope } from "@/lib/job-scope";
import { resolveDrawers, resolveItems, type ResolvedItem, type TargetDeps } from "@/lib/link-cubby-targets-core";
import type { StoredDrawer, StoredItem } from "@/lib/link-cubby-core";
import { canOpenScreen, screenForPath } from "@/lib/screens";

async function depsFor(userId: string): Promise<TargetDeps> {
  const [me, scope] = await Promise.all([shopAccessFor(userId), estimateReadScope(userId)]);
  return {
    canSeeEstimates: () => scope.sees,
    pageAllowed(pathname, search) {
      const screen = screenForPath(pathname, search);
      if (!screen) return null;
      return canOpenScreen(
        {
          isOwner: me.isOwner,
          isDeveloper: me.isDeveloper,
          role: me.role,
          access: me.access,
          grants: me.grants,
          installOps: me.installOps,
        },
        screen,
      );
    },
    async estimateTitles(refs) {
      const out = new Map<string, string>();
      const wanted = refs.map((r) => r.trim()).filter(Boolean).slice(0, 500);
      if (!wanted.length) return out;
      const ids = wanted.filter((r) => /^\d{1,9}$/.test(r)).map(Number);
      const sql = await getSql();
      const rows = await sql.query<{ id: number; number: string | null; estimate_number: string | null; name: string | null }>(
        `select id, number, estimate_number, name
           from projects
          where user_id = $1
            and (number = any($2::text[]) or estimate_number = any($2::text[]) or id = any($3::int[]))`,
        [scope.dataUserId, wanted, ids],
      );
      for (const row of rows) {
        const label = [row.number || row.estimate_number || "", (row.name ?? "").trim()].filter(Boolean).join(" ").slice(0, 110);
        const title = label || "Estimate";
        for (const key of [row.number, row.estimate_number, String(row.id)]) {
          if (key && wanted.includes(key) && !out.has(key)) out.set(key, title);
        }
      }
      return out;
    },
  };
}

/** The drawers as this person may see them right now. */
export async function resolveForUser(userId: string, drawers: StoredDrawer[]): Promise<StoredDrawer[]> {
  const items = drawers.flatMap((d) => d.items);
  if (!items.length) return drawers;
  const found = await resolveItems(items, await depsFor(userId));
  return resolveDrawers(drawers, found);
}

/** One shortcut, asked again at the moment it is opened. */
export async function resolveOne(userId: string, item: StoredItem): Promise<ResolvedItem | null> {
  const found = await resolveItems([item], await depsFor(userId));
  return found.get(item.id) ?? null;
}

/**
 * CROK-wide place search for the Knapsack tray: screens this person may open,
 * plus jobs/estimates in their estimate read scope, by name. Nothing they
 * can't open is returned.
 */
export async function searchPlacesForUser(userId: string, query: string) {
  const { rankPlaces, PLACE_QUERY_MAX } = await import("@/lib/link-cubby-saucer-core");
  const { SCREENS } = await import("@/lib/screens");
  const q = query.trim().slice(0, PLACE_QUERY_MAX);
  if (q.length < 2) return [];
  const [deps, scope] = await Promise.all([depsFor(userId), estimateReadScope(userId)]);
  let jobs: { id: number; label: string }[] = [];
  if (scope.sees) {
    const sql = await getSql();
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await sql.query<{ id: number; number: string | null; estimate_number: string | null; name: string | null }>(
      `select id, number, estimate_number, name
         from projects
        where user_id = $1
          and (name ilike $2 or number ilike $2 or estimate_number ilike $2)
        order by id desc
        limit 8`,
      [scope.dataUserId, like],
    );
    jobs = rows.map((r) => ({ id: r.id, label: [r.number || r.estimate_number || "", (r.name ?? "").trim()].filter(Boolean).join(" ") }));
  }
  return rankPlaces(q, SCREENS, (s) => deps.pageAllowed(s.path, "") === true, jobs);
}
