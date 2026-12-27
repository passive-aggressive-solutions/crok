/**
 * Options for the Manager dropdown on People.
 * Blank means owners and admins approve. An active manager with a login can be chosen.
 * An active manager with no login is listed and disabled. Nobody is their own manager.
 * The saved manager stays in the list: a select whose value matches no option shows the
 * first row, "Owner / admin".
 */

export type SupervisorPerson = {
  id: number | string;
  name: string;
  userId?: string | null;
  active: boolean;
  isManager?: boolean;
};

export type SupervisorOption = {
  /** String form of the employee id. This is the select value. */
  id: string;
  label: string;
  disabled: boolean;
};

/**
 * One key for an employees.id, whether the driver handed back a number, a numeric
 * string, or a bigint. Null when it is not an id.
 */
function canonicalDigits(text: string): string | null {
  if (!/^[0-9]+$/.test(text)) return null;
  return text.replace(/^0+(?=\d)/, "");
}

export function employeeIdKey(id: number | string | bigint | null | undefined): string | null {
  if (typeof id === "bigint") return canonicalDigits(id.toString());
  if (typeof id === "number")
    return Number.isSafeInteger(id) && id >= 0 ? canonicalDigits(String(id)) : null;
  if (typeof id === "string") return canonicalDigits(id.trim());
  return null;
}

/** Value for the Manager select. Blank is "Owner / admin". */
export function supervisorSelectValue(id: number | string | bigint | null | undefined): string {
  return employeeIdKey(id) ?? "";
}

function hasLogin(userId: string | null | undefined): boolean {
  return Boolean(userId);
}

/**
 * Pickable managers first, then active managers with no login, then a saved
 * supervisor who is no longer a manager (so the current value still has a row).
 */
export function managerPickerOptions(
  emp: { id: number | string },
  people: SupervisorPerson[],
  currentSupervisorId: number | string | bigint | null | undefined,
): SupervisorOption[] {
  const self = employeeIdKey(emp.id);
  const current = employeeIdKey(currentSupervisorId);
  const pickable: SupervisorOption[] = [];
  const noLogin: SupervisorOption[] = [];
  let held: SupervisorOption | null = null;

  for (const person of people) {
    const id = employeeIdKey(person.id);
    if (!id || id === self) continue;
    const isCurrent = id === current;
    if (person.active === true && person.isManager === true && hasLogin(person.userId)) {
      pickable.push({ id, label: person.name, disabled: false });
      continue;
    }
    if (person.active === true && person.isManager === true && !hasLogin(person.userId)) {
      noLogin.push({ id, label: `${person.name} (no login yet)`, disabled: true });
      continue;
    }
    if (isCurrent && person.isManager !== true) {
      held = { id, label: `${person.name} (not a manager)`, disabled: false };
    }
  }

  return held ? [...pickable, ...noLogin, held] : [...pickable, ...noLogin];
}

/** The sentence the server threw, when it sent one. */
export function supervisorSaveError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return "Could not save";
}
