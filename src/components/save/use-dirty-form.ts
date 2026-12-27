import { useEffect, useId } from "react";
import { setUnsavedFlag, valuesEqual } from "@/lib/save-standard";

/** True when `value` differs from the last saved baseline. Registers the leave warning. */
export function useDirtyForm<T>(opts: {
  value: T;
  baseline: T;
  equals?: (a: T, b: T) => boolean;
  /** Turn off the navigate-away warning for a draft that is safe to drop. */
  warn?: boolean;
}): { dirty: boolean } {
  const dirty = !valuesEqual(opts.value, opts.baseline, opts.equals);
  useRegisterUnsaved(Boolean(opts.warn !== false && dirty));
  return { dirty };
}

/** Count this screen as unsaved so the single guard can warn on navigation. */
export function useRegisterUnsaved(on: boolean) {
  const id = useId();
  useEffect(() => {
    setUnsavedFlag(id, on);
    return () => setUnsavedFlag(id, false);
  }, [id, on]);
}
