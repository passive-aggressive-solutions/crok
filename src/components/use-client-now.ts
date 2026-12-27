import { useEffect, useState } from "react";

/**
 * Device clock that stays null until after mount.
 * Server render and hydration both see null, so a UTC server time is never
 * written into the page. The first effect paints the browser's own clock.
 */
export function useClientNow(ms: number): Date | null {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = window.setInterval(() => setNow(new Date()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}
