import { createMiddleware } from "@tanstack/react-start";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { assertModuleEdit, assertModuleRead, MODULE_OFF, type ModuleCaller } from "@/lib/module-grant-core";
import { canOpenScreen, screenByNo } from "@/lib/screens";

export { MODULE_OFF };

/** Server refusal for a screen the role cannot open. Same rule as the shell. */
export async function assertScreen(userId: string, screenNo: number): Promise<void> {
  const me = await shopAccessFor(userId);
  const screen = screenByNo(screenNo);
  if (!screen) throw new Error(MODULE_OFF);
  const ok = canOpenScreen(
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
  if (!ok) throw new Error(MODULE_OFF);
}

export async function requireModuleRead(userId: string, moduleId: string, label: string): Promise<ModuleCaller> {
  const me = await shopAccessFor(userId);
  assertModuleRead(me, moduleId, label);
  return me;
}

export async function requireModuleEdit(userId: string, moduleId: string, label: string): Promise<ModuleCaller> {
  const me = await shopAccessFor(userId);
  assertModuleEdit(me, moduleId, label);
  return me;
}

function gate(screenNo: number) {
  return createMiddleware({ type: "function" })
    .middleware([authMiddleware])
    .server(async ({ next, context }) => {
      await assertScreen(context.userId, screenNo);
      return next();
    });
}

/**
 * Chat threads, messages, and calls. View may read. None is refused even when a
 * screen grant would otherwise open the page. Writes call requireModuleEdit.
 */
export const chatDataMiddleware = createMiddleware({ type: "function" })
  .middleware([authMiddleware])
  .server(async ({ next, context }) => {
    const me = await shopAccessFor(context.userId);
    const screen = screenByNo(500);
    if (
      !screen ||
      !canOpenScreen(
        {
          isOwner: me.isOwner,
          isDeveloper: me.isDeveloper,
          role: me.role,
          access: me.access,
          grants: me.grants,
          installOps: me.installOps,
        },
        screen,
      )
    ) {
      throw new Error(MODULE_OFF);
    }
    assertModuleRead(me, "chat", "Chat");
    return next();
  });

/** Office documents, slides, and PDF. */
export const appsDataMiddleware = gate(710);
/** The software library under Apps. */
export const softwareDataMiddleware = gate(775);
/** The company map under Apps. */
export const companyMapDataMiddleware = gate(785);
