/**
 * Software owner's "Show non-CROK guests" switch. Off by default, kept on this device only.
 * The server ignores the flag for anyone who is not the software owner.
 */
import { useCallback, useEffect, useState } from "react";

const KEY = "crok.showNonCrokGuests";
const EVENT = "crok:show-non-crok-guests";

function readPref(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function useShowNonCrokGuests(): [boolean, (next: boolean) => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    setOn(readPref());
    const sync = () => setOn(readPref());
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const set = useCallback((next: boolean) => {
    try {
      if (next) window.localStorage.setItem(KEY, "1");
      else window.localStorage.removeItem(KEY);
    } catch {
      /* private mode: the switch still works for this page */
    }
    setOn(next);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [on, set];
}
