import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useAutoSave } from "@/components/save/use-auto-save";
import { readStored } from "@/lib/legacy-keys";
import { getMenuPin, setMenuPin } from "@/lib/nav-pins";
import {
  NAV_MENU_PIN_STORAGE_KEY,
  chooseMenuPinSource,
  readMenuPinJson,
  resolveMenuPin,
} from "@/lib/nav-rail";
import type { SavePhase } from "@/lib/save-standard";

function writeLocalMenuPin(pinned: boolean) {
  try {
    localStorage.setItem(NAV_MENU_PIN_STORAGE_KEY, pinned ? "1" : "0");
  } catch {
    /* private mode: the server copy still saves when sign-in is on */
  }
}

/**
 * Keep the left menu open. A saved row in user_prefs wins across devices.
 * Until that row exists, this browser's copy is used. No choice yet means
 * the menu stays collapsed. The toggle saves itself.
 */
export function useNavMenuPin(server: boolean): {
  pinned: boolean;
  ready: boolean;
  toggle: () => void;
  status: SavePhase;
  retry: () => void;
} {
  const qc = useQueryClient();
  const [local, setLocal] = useState<boolean | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [draft, setDraft] = useState<boolean | null>(null);

  useEffect(() => {
    setLocal(readMenuPinJson(readStored(localStorage, NAV_MENU_PIN_STORAGE_KEY)));
    setHydrated(true);
  }, []);

  const q = useQuery({
    queryKey: ["nav-menu-pin"],
    queryFn: () => getMenuPin(),
    enabled: server,
    staleTime: 60_000,
    retry: false,
  });

  const stored = !hydrated ? null : chooseMenuPinSource(server && q.isSuccess ? q.data : null, local);
  const saved = resolveMenuPin(stored);
  const pinned = draft ?? saved;
  const ready = hydrated && (!server || q.isSuccess || q.isError);

  const auto = useAutoSave({
    value: pinned,
    saved,
    mode: "instant",
    enabled: server && ready,
    onSave: async (next) => {
      writeLocalMenuPin(next);
      const result = await setMenuPin({ data: { pinned: next } });
      qc.setQueryData(["nav-menu-pin"], result);
      setLocal(next);
      setDraft((cur) => (cur === next ? null : cur));
    },
  });

  function toggle() {
    const next = !(draft ?? saved);
    if (!server) {
      writeLocalMenuPin(next);
      setLocal(next);
      setDraft(null);
      return;
    }
    setDraft(next);
  }

  return {
    pinned: hydrated ? pinned : false,
    ready,
    toggle,
    status: server ? auto.status : "idle",
    retry: auto.retry,
  };
}
