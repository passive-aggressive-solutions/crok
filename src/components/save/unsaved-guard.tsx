import { useBlocker } from "@tanstack/react-router";
import { useCallback } from "react";
import {
  LEAVE_PROMPT,
  acceptNavigationPending,
  consumeAcceptNavigationBypass,
  shouldBlockNavigation,
  unsavedActive,
} from "@/lib/save-standard";

/**
 * One navigation warning for every dirty save bar on the page.
 * The blocker stays registered so an accept handoff is consumed even when
 * nothing is dirty. A clean page returns immediately. A real edit still asks.
 */
export function UnsavedChangesGuard() {
  const enableBeforeUnload = useCallback(
    () => unsavedActive() && !acceptNavigationPending(),
    [],
  );
  const shouldBlockFn = useCallback(() => {
    const handoff = consumeAcceptNavigationBypass();
    if (handoff || !unsavedActive()) return false;
    return shouldBlockNavigation(true, window.confirm(LEAVE_PROMPT));
  }, []);

  useBlocker({
    disabled: false,
    enableBeforeUnload,
    shouldBlockFn,
  });

  return null;
}
