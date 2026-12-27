import { useCallback, useRef } from "react";
import { pushEggClick } from "@/lib/lab-egg-core";
import { labEggTarget } from "@/lib/lab-sites";

/**
 * Click handler for the hidden hotspot.
 * Five clicks, within the shared EGG_TIMING window, ask the server where to go. The server answers only for the
 * software owner; for everyone else nothing visible happens.
 */
export function useLabEgg(): () => void {
  const times = useRef<number[]>([]);
  const busy = useRef(false);
  return useCallback(() => {
    const next = pushEggClick(times.current, Date.now());
    times.current = next.times;
    if (!next.fired || busy.current) return;
    busy.current = true;
    void labEggTarget()
      .then((r) => {
        if (r.path) window.location.assign(r.path);
      })
      .catch(() => undefined)
      .finally(() => {
        busy.current = false;
      });
  }, []);
}
