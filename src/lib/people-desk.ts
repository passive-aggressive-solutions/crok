/** People on CROKPIT: the roster and the employee record, one screen. */

export const DESK_PANES = ["employees", "roles", "modules", "pid", "lock", "log", "settings", "showcase"] as const;
export type DeskPane = (typeof DESK_PANES)[number];

export type DeskSearch = {
  pane?: DeskPane;
  section?: "record" | "import" | "org";
};

export type PeopleSection = "directory" | "record" | "import" | "org";

/** Old Human Resources link. The desk route sends it to the Record tab. */
export function legacyEmployeesPane(pane: unknown): boolean {
  return pane === "employees";
}

export function peopleSection(value: unknown): PeopleSection {
  if (value === "record") return "record";
  if (value === "import") return "import";
  if (value === "org") return "org";
  return "directory";
}

/** Search for /desk. People is the default pane, so it is omitted. */
export function deskSearch(raw: Record<string, unknown>): DeskSearch {
  if (raw.pane === "pockets") return { pane: "modules" };
  if (legacyEmployeesPane(raw.pane)) return { pane: "employees" };
  const pane = DESK_PANES.find((item) => item === raw.pane && item !== "employees");
  const section = raw.section === "record" || raw.section === "import" || raw.section === "org" ? raw.section : undefined;
  if (pane) return { pane };
  if (section) return { section };
  return {};
}

/** How wide a field is on the People forms. */
export type FieldWidth = "narrow" | "medium" | "wide";

export const FIELD_WIDTH: Record<FieldWidth, string> = {
  narrow: "col-span-1 sm:col-span-3 sm:max-w-[10.5rem]",
  medium: "col-span-1 sm:col-span-5",
  wide: "col-span-1 sm:col-span-12",
};
