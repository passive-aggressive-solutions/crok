/**
 * Module grant for a signed-in person. Same ranks as jobs and CRM:
 * none, view, edit, admin. Owner and the platform developer are full.
 * View can read. Edit and admin can change. Pure, so tests can import it.
 */
import { asLevel, type JobLevel } from "./job-scope-core.ts";

export type ModuleCaller = {
  isOwner: boolean;
  isDeveloper: boolean;
  access?: Record<string, string | undefined> | null;
};

export type ModuleLevel = JobLevel;

/** Same sentence the screen gate uses when a role cannot open a module. */
export const MODULE_OFF = "This screen is off for your role.";

export function moduleLevel(me: ModuleCaller, moduleId: string): ModuleLevel {
  if (me.isOwner || me.isDeveloper) return "admin";
  return asLevel(me.access?.[moduleId]);
}

export function canViewModule(me: ModuleCaller, moduleId: string): boolean {
  const level = moduleLevel(me, moduleId);
  return level === "view" || level === "edit" || level === "admin";
}

export function canEditModule(me: ModuleCaller, moduleId: string): boolean {
  const level = moduleLevel(me, moduleId);
  return level === "edit" || level === "admin";
}

/** Same shape as the job and CRM view-only refusals. */
export function moduleViewOnly(label: string): string {
  return `You can view ${label} but not change it. Ask the owner for ${label} edit access.`;
}

export function assertModuleRead(me: ModuleCaller, moduleId: string, _label: string): void {
  if (!canViewModule(me, moduleId)) throw new Error(MODULE_OFF);
}

export function assertModuleEdit(me: ModuleCaller, moduleId: string, label: string): void {
  if (!canViewModule(me, moduleId)) throw new Error(MODULE_OFF);
  if (!canEditModule(me, moduleId)) throw new Error(moduleViewOnly(label));
}
