import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useAutoSave } from "@/components/save/use-auto-save";
import { SaveStatus } from "@/components/save/save-status";
import { myAccess } from "@/lib/access";
import { cn } from "@/lib/cn";
import { getCompanyDesktopDefault, setCompanyDesktopDefault } from "@/lib/desktop-company";
import type { DesktopStyle } from "@/lib/desktop-style";

/**
 * Desktop new people start on. Business owner and the software owner account.
 * One choice, saved when it changes. People who already picked a style stay there.
 */
export function DesktopCompanyDefault() {
  const qc = useQueryClient();
  const access = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const owner = Boolean(access.data?.isOwner);
  const q = useQuery({
    queryKey: ["company-desktop"],
    queryFn: () => getCompanyDesktopDefault(),
    enabled: owner,
  });
  const [draft, setDraft] = useState<DesktopStyle | null>(null);
  useEffect(() => {
    if (q.data) setDraft(q.data.style);
  }, [q.data]);
  const saved = q.data?.style ?? "classic";
  const save = useAutoSave({
    value: draft ?? saved,
    saved,
    mode: "instant",
    enabled: owner && draft != null && q.data?.canEdit === true,
    onSave: async (style) => {
      const next = await setCompanyDesktopDefault({ data: { style } });
      qc.setQueryData(["company-desktop"], next);
    },
  });
  if (!owner) return null;
  return (
    <section
      className="mt-4 w-fit max-w-full rounded-xl border border-border bg-surface px-3 py-2"
      data-testid="desktop-company-default"
      data-help="homeset-desktop"
    >
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-medium">Desktop for new people</h2>
        <SaveStatus status={save.status} onRetry={save.retry} />
      </div>
      <p className="mt-1 max-w-md text-sm text-muted">
        People who join after this change start here. People already on a desk keep the style they use. Classic stays the start until you change it.
      </p>
      <div role="radiogroup" aria-label="Desktop for new people" className="mt-2 flex w-fit gap-1">
        {(["classic", "mint"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={(draft ?? saved) === id}
            data-testid={`desktop-company-${id}`}
            className={cn(
              "h-9 rounded-sm border-b-2 px-3 text-sm",
              (draft ?? saved) === id ? "border-fg bg-raised font-medium" : "border-transparent text-muted",
            )}
            onClick={() => setDraft(id)}
            disabled={draft == null}
          >
            {id === "classic" ? "Classic" : "Mint"}
          </button>
        ))}
      </div>
    </section>
  );
}
