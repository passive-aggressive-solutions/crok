import type { QueryClient } from "@tanstack/react-query";
import { getModuleHold } from "@/lib/dependencies/desk";
import { moduleIdForHold } from "@/lib/dependencies/gate";
import { MODULE_HOLD_STALE_MS, MODULE_HOLD_WAIT_MS, moduleHoldKey } from "@/lib/module-hold-core";

/** One definition for the module open/closed question, shared by the page and the navigation warm-up. */
export function moduleHoldQuery(moduleId: string) {
  return {
    queryKey: moduleHoldKey(moduleId),
    queryFn: () => getModuleHold({ data: { moduleId } }),
    staleTime: MODULE_HOLD_STALE_MS,
    retry: false as const,
  };
}

/**
 * Ask whether the module is open while the click is still loading, so the new
 * screen arrives with its answer instead of showing "Checking this module…".
 * Never throws and never waits longer than MODULE_HOLD_WAIT_MS: if the answer
 * is slow, the screen still opens and asks for itself, as it always did.
 */
export async function warmModuleHold(client: QueryClient, pathname: string): Promise<void> {
  const moduleId = moduleIdForHold(pathname);
  if (!moduleId) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.fetchQuery(moduleHoldQuery(moduleId)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, MODULE_HOLD_WAIT_MS);
      }),
    ]);
  } catch {
    /* the screen asks again and shows its own error */
  } finally {
    clearTimeout(timer);
  }
}
