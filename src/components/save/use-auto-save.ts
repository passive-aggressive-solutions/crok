import { useEffect, useRef, useState } from "react";
import { AutoSaveController, type AutoSaveMode, type SavePhase } from "@/lib/save-standard";

/**
 * Auto-save for one control or one small value.
 * Toggles, checkboxes, and dropdowns use mode "instant".
 * Text uses mode "text" (800ms) and should also call onBlur / flush.
 */
export function useAutoSave<T>(opts: {
  value: T;
  saved: T;
  onSave: (value: T) => Promise<unknown> | unknown;
  mode?: AutoSaveMode;
  debounceMs?: number;
  enabled?: boolean;
  equals?: (a: T, b: T) => boolean;
}): {
  status: SavePhase;
  error: string | null;
  flush: () => void;
  retry: () => void;
  onBlur: () => void;
} {
  const [, bump] = useState(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const alive = useRef(true);
  const controller = useRef<AutoSaveController<T> | null>(null);
  if (!controller.current) {
    controller.current = new AutoSaveController<T>(
      (fn, ms) => {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      },
      () => {
        if (alive.current) bump((n) => n + 1);
      },
    );
  }
  useEffect(() => () => {
    alive.current = false;
  }, []);

  const { value, saved, mode = "text", debounceMs, enabled = true, equals } = opts;

  useEffect(() => {
    controller.current?.sync({
      value,
      saved,
      mode,
      debounceMs,
      enabled,
      equals,
      save: (next) => optsRef.current.onSave(next),
    });
  }, [value, saved, mode, debounceMs, enabled, equals]);

  useEffect(() => () => controller.current?.flush({
    value: optsRef.current.value,
    saved: optsRef.current.saved,
    enabled: optsRef.current.enabled !== false,
    equals: optsRef.current.equals,
    save: (next) => optsRef.current.onSave(next),
  }), []);

  const flush = () => {
    const o = optsRef.current;
    controller.current?.flush({
      value: o.value,
      saved: o.saved,
      enabled: o.enabled !== false,
      equals: o.equals,
      save: (next) => o.onSave(next),
    });
  };

  const retry = () => {
    const o = optsRef.current;
    controller.current?.retry(o.value, (next) => o.onSave(next));
  };

  return {
    status: controller.current.phase,
    error: controller.current.error,
    flush,
    retry,
    onBlur: flush,
  };
}
