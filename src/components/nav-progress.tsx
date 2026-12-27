import { useEffect, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { NAV_PROGRESS_DELAY_MS } from "@/lib/module-hold-core";

/**
 * A thin bar at the top while a click is still loading its screen. It waits
 * NAV_PROGRESS_DELAY_MS first, so a fast click never shows it and cannot
 * flash. The old screen stays put underneath; the bar is the only sign of loading.
 */
export function NavProgress() {
  const loading = useRouterState({ select: (s) => s.isLoading });
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!loading) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), NAV_PROGRESS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  if (!shown) return null;
  return (
    <div
      role="progressbar"
      aria-label="Loading"
      data-testid="nav-progress"
      className="crok-nav-progress"
    />
  );
}
