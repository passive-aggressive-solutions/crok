import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useAutoSave } from "@/components/save/use-auto-save";
import { readStored } from "@/lib/legacy-keys";
import { getNavPins, setNavPins } from "@/lib/nav-pins";
import {
  NAV_PINS_STORAGE_KEY,
  choosePinSource,
  pinsEqual,
  readPinJson,
  resolvePins,
  togglePin,
} from "@/lib/nav-rail";
import type { SavePhase } from "@/lib/save-standard";

function writeLocalPins(ids: readonly string[]) {
  try {
    localStorage.setItem(NAV_PINS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    /* private mode: the server copy still saves when sign-in is on */
  }
}

/**
 * Pins for the icon rail. A saved row in user_prefs wins across devices.
 * Until that row exists, this browser's copy is used. No choice yet means
 * every module the person can see stays pinned. The toggle saves itself.
 */
export function useNavPins(visibleIds: readonly string[], server: boolean): {
  pins: string[];
  toggle: (id: string) => void;
  status: SavePhase;
  retry: () => void;
} {
  const visibleKey = visibleIds.join("\0");
  const ids = useMemo(() => (visibleKey ? visibleKey.split("\0") : []), [visibleKey]);
  const qc = useQueryClient();
  const [local, setLocal] = useState<string[] | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [draft, setDraft] = useState<string[] | null>(null);

  useEffect(() => {
    setLocal(readPinJson(readStored(localStorage, NAV_PINS_STORAGE_KEY)));
    setHydrated(true);
  }, []);

  const q = useQuery({
    queryKey: ["nav-pins"],
    queryFn: () => getNavPins(),
    enabled: server,
    staleTime: 60_000,
    retry: false,
  });

  const stored = !hydrated
    ? null
    : choosePinSource(server && q.isSuccess ? q.data : null, local);
  const saved = useMemo(() => resolvePins(stored, ids), [stored, ids]);
  const pins = useMemo(() => resolvePins(draft ?? stored, ids), [draft, stored, ids]);

  const auto = useAutoSave({
    value: pins,
    saved,
    mode: "instant",
    enabled: server && hydrated && (q.isSuccess || q.isError),
    equals: pinsEqual,
    onSave: async (next) => {
      writeLocalPins(next);
      const result = await setNavPins({ data: { ids: next } });
      qc.setQueryData(["nav-pins"], result);
      setLocal(next);
      setDraft((cur) => (cur && pinsEqual(cur, next) ? null : cur));
    },
  });

  function toggle(id: string) {
    const next = togglePin(draft ?? stored ?? saved, id, ids);
    if (!server) {
      writeLocalPins(next);
      setLocal(next);
      setDraft(null);
      return;
    }
    setDraft(next);
  }

  return {
    pins,
    toggle,
    status: server ? auto.status : "idle",
    retry: auto.retry,
  };
}
