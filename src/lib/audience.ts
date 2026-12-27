/** Who a survey or banner is for. Pure. */

export const AUDIENCES = ["all", "role", "department", "people"] as const;
export type Audience = (typeof AUDIENCES)[number];

export type RosterPerson = {
  userId: string;
  name: string;
  role: string;
  department: string;
};

export type AudienceSpec = {
  audience: Audience;
  role: string;
  department: string;
  people: string[];
};

export class NoticeError extends Error {}

const norm = (s: string) => s.trim().toLowerCase();

export function audienceError(spec: AudienceSpec): string | null {
  if (!AUDIENCES.includes(spec.audience)) return "Pick an audience.";
  if (spec.audience === "role" && !spec.role.trim()) return "Pick a role.";
  if (spec.audience === "department" && !spec.department.trim()) return "Pick a department.";
  if (spec.audience === "people" && spec.people.filter(Boolean).length === 0) return "Pick at least one person.";
  return null;
}

export function inAudience(person: Pick<RosterPerson, "userId" | "role" | "department">, spec: AudienceSpec): boolean {
  if (spec.audience === "all") return true;
  if (spec.audience === "role") return person.role === spec.role.trim();
  if (spec.audience === "department") return norm(person.department) === norm(spec.department) && norm(spec.department) !== "";
  return spec.people.includes(person.userId);
}

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export async function loadRoster(q: Query, shopId: string): Promise<RosterPerson[]> {
  const rows = await q<{ user_id: string; name: string; role: string; department: string }>(
    `select e.user_id, e.name, e.role, coalesce(r.department, '') as department
     from employees e
     left join employee_records r on r.employee_id = e.id
     where e.shop_id = $1 and e.active = true and e.user_id is not null and e.user_id <> ''
     order by e.name`,
    [shopId],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    name: (row.name || "").trim() || "Someone",
    role: row.role || "",
    department: row.department || "",
  }));
}

export function personOr(
  roster: readonly RosterPerson[],
  userId: string,
  role: string,
): RosterPerson {
  return roster.find((p) => p.userId === userId) ?? { userId, name: "Someone", role, department: "" };
}
