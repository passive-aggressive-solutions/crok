/**
 * Job header: the My job chip, and the office menu on a field job.
 * Pure. The screen renders this. The office list is every office the shop
 * defined (including archived). Owner and admin are the only people who
 * see Add office. That matches canEditOffices.
 */

export type JobOfficeRow = {
  id: number;
  name: string;
  code?: string | null;
  isMain?: boolean;
  active?: boolean;
  timeZone?: string | null;
};

export type JobOfficeMenuEntry = {
  id: string;
  label: string;
  /** Null clears the job's office. */
  officeId: number | null;
  current: boolean;
  kind: "office" | "none" | "add";
  hidden?: boolean;
  /** Archived offices stay in the list. Only an active one, or the office already on the job, can be chosen. */
  selectable: boolean;
};

/** Closed chip. A main office named "Main office" stays that name, without a second "(Main)". */
export function jobOfficeChipLabel(office: { name: string; code?: string | null } | null): string {
  if (!office || !office.name.trim()) return "No office";
  const code = String(office.code ?? "").trim();
  return code ? `${code} · ${office.name.trim()}` : office.name.trim();
}

export function jobOfficeMenuLabel(office: JobOfficeRow): string {
  const base = jobOfficeChipLabel(office);
  const tags: string[] = [];
  if (office.isMain && !/\bmain\b/i.test(office.name)) tags.push("Main");
  if (office.active === false) tags.push("archived");
  return tags.length ? `${base} · ${tags.join(", ")}` : base;
}

export function jobOfficeChipText(
  offices: readonly JobOfficeRow[],
  currentId: number | null,
  fallback?: { name: string; code?: string | null } | null,
): string {
  if (currentId == null) return "No office";
  const hit = offices.find((office) => office.id === currentId);
  if (hit) return jobOfficeMenuLabel(hit);
  if (fallback?.name?.trim()) return jobOfficeChipLabel(fallback);
  return "No office";
}

/**
 * Every defined office, in the order the shop listed them, then No office,
 * then Add office. Add office is hidden unless this person manages offices.
 */
export function jobOfficeMenuItems(input: {
  offices: readonly JobOfficeRow[];
  currentId: number | null;
  canManage: boolean;
}): JobOfficeMenuEntry[] {
  const offices = input.offices.map((office) => ({
    id: `office-${office.id}`,
    label: jobOfficeMenuLabel(office),
    officeId: office.id,
    current: input.currentId === office.id,
    kind: "office" as const,
    selectable: office.active !== false || input.currentId === office.id,
  }));
  return [
    ...offices,
    {
      id: "office-none",
      label: "No office",
      officeId: null,
      current: input.currentId == null,
      kind: "none",
      selectable: true,
    },
    {
      id: "office-add",
      label: "Add office…",
      officeId: null,
      current: false,
      kind: "add",
      hidden: !input.canManage,
      selectable: input.canManage,
    },
  ];
}

/** The add dialog asks for a time zone when an office on this shop already has one. */
export function addOfficeShowsTimeZone(offices: readonly { timeZone?: string | null }[]): boolean {
  return offices.some((office) => String(office.timeZone ?? "").trim().length > 0);
}

/** Blank is fine. Anything else is the office short-code rule. */
export function officeShortCodeOk(code: string): boolean {
  const value = code.trim();
  return value.length === 0 || /^[A-Za-z0-9-]{1,10}$/.test(value);
}

export function myJobChipCopy(on: boolean): { label: string; ariaLabel: string; title: string; pressed: boolean } {
  const action = on ? "Remove from my jobs" : "Add to my jobs";
  return { label: "My job", ariaLabel: action, title: action, pressed: on };
}
