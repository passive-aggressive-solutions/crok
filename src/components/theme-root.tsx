import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { applyPalette, paletteFor } from "@/lib/theme";
import { getUserTheme } from "@/lib/user-theme";

export function ThemeRoot({ lockGraphite = false }: { lockGraphite?: boolean }) {
  const q = useQuery({
    queryKey: ["user-theme"],
    queryFn: () => getUserTheme(),
    staleTime: 60_000,
  });
  useEffect(() => {
    if (lockGraphite) {
      applyPalette(paletteFor("1"), false, false);
      return;
    }
    if (!q.data) return;
    applyPalette(paletteFor(q.data.slot, q.data.custom), true, q.data.colorBlind);
  }, [q.data, lockGraphite]);
  return null;
}
