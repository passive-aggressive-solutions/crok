/**
 * Read-only listing of Better Auth sessions for `crok admin active-sessions`.
 * The SQL is a single select. It does not revoke sessions or write a row.
 * Last activity is the shop clock (America/New_York). This is the ops list,
 * not the signed-in homepage clock.
 */

export const SHOP_ZONE = "America/New_York";
export const DEFAULT_WINDOW_MINUTES = 30;
export const MAX_WINDOW_MINUTES = 24 * 60;
export const ACTIVE_OTHERS_EXIT = 3;

export type SqlQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type ActiveSession = {
  email: string;
  role: string;
  shop: string;
  lastActivity: string;
  lastActivityAt: string;
  ip: string;
  userAgent: string;
  excluded: boolean;
};

type SessionRow = {
  session_id: string;
  email: string;
  last_activity: string | Date;
  ip: string | null;
  user_agent: string | null;
  role: string | null;
  shop: string | null;
};

/** Unexpired sessions whose last activity falls inside the window. Select only. */
export const ACTIVE_SESSIONS_SQL = `
select
  s.id as session_id,
  lower(u.email) as email,
  s."updatedAt" as last_activity,
  s."ipAddress" as ip,
  s."userAgent" as user_agent,
  coalesce(nullif(btrim(sr.label), ''), nullif(btrim(e.role), ''), '') as role,
  coalesce(nullif(btrim(c.name), ''), nullif(btrim(e.shop_id), ''), '') as shop
from session s
join "user" u on u.id = s."userId"
left join employees e on e.user_id = u.id and e.active = true
left join shop_roles sr on sr.shop_id = e.shop_id and sr.slug = e.role
left join company c on c.id = 1 and c.shop_id = e.shop_id
where s."expiresAt" > now()
  and s."updatedAt" >= now() - ($1::int * interval '1 minute')
order by s."updatedAt" desc, lower(u.email)
`;

export function formatShopEt(instant: string | Date): string {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(d.getTime())) return "";
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
  return `${text.replace(/[\u202f\u00a0]/g, " ")} ET`;
}

/**
 * `--window 30m` (default), `2h`, or a bare minute count.
 * From 1 minute through 24 hours.
 */
export function parseWindow(raw: string): number {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return DEFAULT_WINDOW_MINUTES;
  const match = /^(\d+)(m|h|min|mins|minute|minutes|hour|hours)?$/.exec(text);
  if (!match) throw new Error("Use --window 30m or --window 2h (1 minute through 24 hours).");
  const n = Number(match[1]);
  const unit = match[2] ?? "m";
  const minutes = unit.startsWith("h") ? n * 60 : n;
  if (!Number.isInteger(n) || minutes < 1 || minutes > MAX_WINDOW_MINUTES) {
    throw new Error("Use --window 30m or --window 2h (1 minute through 24 hours).");
  }
  return minutes;
}

export function otherUserCount(sessions: Pick<ActiveSession, "email" | "excluded">[]): number {
  return new Set(sessions.filter((row) => !row.excluded).map((row) => row.email)).size;
}

/** 0 when every active session is excluded or there are none. 3 when someone else is active. */
export function activeSessionExit(sessions: Pick<ActiveSession, "email" | "excluded">[]): 0 | 3 {
  return otherUserCount(sessions) > 0 ? ACTIVE_OTHERS_EXIT : 0;
}

function instantOf(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

export function collapseSessions(rows: SessionRow[], exclude: string[]): ActiveSession[] {
  const skip = new Set(exclude.map((email) => email.trim().toLowerCase()).filter((email) => email.includes("@")));
  const groups = new Map<string, ActiveSession & { roles: Set<string>; shops: Set<string> }>();
  for (const row of rows) {
    const id = String(row.session_id ?? "");
    if (!id) continue;
    const email = String(row.email ?? "").trim().toLowerCase();
    let group = groups.get(id);
    if (!group) {
      const at = instantOf(row.last_activity);
      group = {
        email,
        role: "",
        shop: "",
        lastActivity: formatShopEt(at),
        lastActivityAt: Number.isNaN(at.getTime()) ? "" : at.toISOString(),
        ip: String(row.ip ?? "").trim(),
        userAgent: String(row.user_agent ?? "").trim(),
        excluded: skip.has(email),
        roles: new Set<string>(),
        shops: new Set<string>(),
      };
      groups.set(id, group);
    }
    const role = String(row.role ?? "").trim();
    const shop = String(row.shop ?? "").trim();
    if (role) group.roles.add(role);
    if (shop) group.shops.add(shop);
  }
  return [...groups.values()]
    .map((group) => ({
      email: group.email,
      role: [...group.roles].sort().join(", "),
      shop: [...group.shops].sort().join(", "),
      lastActivity: group.lastActivity,
      lastActivityAt: group.lastActivityAt,
      ip: group.ip,
      userAgent: group.userAgent,
      excluded: group.excluded,
    }))
    .sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : a.email.localeCompare(b.email)));
}

export async function listActiveSessions(q: SqlQuery, windowMinutes: number): Promise<SessionRow[]> {
  return q<SessionRow>(ACTIVE_SESSIONS_SQL, [windowMinutes]);
}

export function formatSessionLine(row: ActiveSession): string {
  const parts = [row.email];
  if (row.role) parts.push(row.role);
  if (row.shop) parts.push(row.shop);
  if (row.lastActivity) parts.push(row.lastActivity);
  if (row.ip) parts.push(row.ip);
  if (row.userAgent) parts.push(row.userAgent);
  if (row.excluded) parts.push("(excluded)");
  return parts.join("  ");
}

export function formatActiveSessions(sessions: ActiveSession[], windowMinutes: number): string {
  const others = otherUserCount(sessions);
  const lines = [`Active sessions, last activity within ${windowMinutes} min. Times are ET.`];
  for (const row of sessions) lines.push(formatSessionLine(row));
  lines.push(others === 0 ? "No other users are active." : `other users: ${others}`);
  return `${lines.join("\n")}\n`;
}

export function activeSessionsJson(sessions: ActiveSession[], windowMinutes: number): string {
  return JSON.stringify({
    windowMinutes,
    otherUsers: otherUserCount(sessions),
    sessions: sessions.map((row) => ({
      email: row.email,
      role: row.role,
      shop: row.shop,
      lastActivity: row.lastActivity,
      lastActivityAt: row.lastActivityAt,
      ip: row.ip || null,
      userAgent: row.userAgent || null,
      excluded: row.excluded,
    })),
  });
}
