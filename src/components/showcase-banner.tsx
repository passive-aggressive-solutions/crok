import { useQuery } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { getShowcaseBanner } from "@/lib/showcase";

/** Compact read-only indicator rendered in AppShell for active showcase sessions. */
export function ShowcaseBanner() {
  const q = useQuery({
    queryKey: ["showcase-banner"],
    queryFn: () => getShowcaseBanner(),
    staleTime: 30_000,
  });
  const data = q.data;
  if (!data?.active) return null;
  const company = data.shopName && data.shopName !== data.shopId ? `${data.shopName} (${data.shopId})` : data.shopId;
  return (
    <div
      data-testid="showcase-banner"
      className="flex items-center justify-center gap-2 border-b border-border bg-raised px-3 py-1 text-xs text-fg"
    >
      <Eye aria-hidden className="size-3.5 shrink-0 text-primary" />
      <span className="font-medium">Showcase mode (read-only)</span>
      <span className="text-muted">·</span>
      <span className="truncate">{company}</span>
      {data.label ? (
        <>
          <span className="text-muted">·</span>
          <span className="truncate text-muted">{data.label}</span>
        </>
      ) : null}
      <span className="hidden text-muted sm:inline">· Changes are disabled</span>
    </div>
  );
}
