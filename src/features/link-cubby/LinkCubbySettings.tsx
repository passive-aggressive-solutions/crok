import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationStatus } from "@/components/save/save-status";
import { loadLinkCubby, saveLinkCubbyPrefs, type LinkCubbyRow } from "@/lib/link-cubby";
import { useEffect, useState } from "react";
import { readSaucerPrefs, syncSaucerPrefs, writeSaucerPrefs } from "./saucer-prefs";
import type { SaucerPrefs } from "@/lib/link-cubby-saucer-core";
import { LINK_CUBBY_QUERY } from "./LinkCubbyHost";

/** Workspace setting: right-click menu, sounds, classic cabinet. Saves on change. */
export function LinkCubbySettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: LINK_CUBBY_QUERY, queryFn: () => loadLinkCubby() });
  const save = useMutation({
    mutationFn: (patch: { menuOn?: boolean }) =>
      saveLinkCubbyPrefs({ data: { revision: q.data?.revision ?? 0, ...patch } }),
    onSuccess: (next) => {
      if (!next.ok) return;
      qc.setQueryData<LinkCubbyRow>(LINK_CUBBY_QUERY, (cur) =>
        cur
          ? { ...cur, theme: next.theme, menuOn: next.menuOn, revision: next.revision }
          : {
              found: true,
              revision: next.revision,
              theme: next.theme,
              menuOn: next.menuOn,
              drawers: [],
              updatedAt: null,
            },
      );
    },
  });
  const [kprefs, setKprefs] = useState<SaucerPrefs>(readSaucerPrefs);
  useEffect(() => {
    void syncSaucerPrefs().then(setKprefs);
  }, []);
  const setK = (next: SaucerPrefs) => {
    setKprefs(next);
    writeSaucerPrefs(next);
  };
  const menuOn = q.data?.menuOn !== false;
  const pending = q.isPending || save.isPending;

  return (
    <section className="mt-6 max-w-3xl rounded-xl border border-border bg-surface p-4" data-help="opt-link-cubby" data-testid="link-cubby-settings">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold tracking-tight">Knapsack</h2>
        <MutationStatus pending={save.isPending} error={save.isError || (save.data != null && !save.data.ok)} success={save.isSuccess && save.data?.ok === true} onRetry={() => save.mutate({ menuOn })} />
      </div>
      <p className="mt-1 max-w-xl text-sm text-muted">
        Your own shortcuts to places, files and screen sets you can already open. Saving a link does not grant access. Alt+C opens it.
      </p>
      <label className="mt-3 flex min-h-10 w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={menuOn}
          disabled={pending}
          data-testid="link-cubby-menu-toggle"
          onChange={(event) => save.mutate({ menuOn: event.target.checked })}
        />
        Right-click menu
      </label>
      <p className="mt-1 text-xs text-muted">Off hides the menu. Shift+right-click always keeps the browser menu.</p>
      <label className="mt-3 flex min-h-10 w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={kprefs.muted}
          data-testid="knapsack-mute-toggle"
          onChange={(event) => setK({ ...kprefs, muted: event.target.checked })}
        />
        Mute Knapsack sounds
      </label>
      <label className="mt-1 flex min-h-10 w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={kprefs.ui === "cabinet"}
          data-testid="knapsack-classic-toggle"
          onChange={(event) => setK({ ...kprefs, ui: event.target.checked ? "cabinet" : "saucer" })}
        />
        Use the classic cabinet (until the next release)
      </label>
    </section>
  );
}
