import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { MutationStatus } from "@/components/save/save-status";
import { Popover } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { getShopSwitcher, setActiveShop } from "@/lib/shop-switch";
import type { ShopChoice } from "@/lib/shop-switch-core";

function shopLabel(shop: ShopChoice): string {
  const name = shop.name.trim();
  if (!name || name === shop.shopId) return shop.shopId;
  return `${name} · ${shop.shopId}`;
}

/** Header control. Hidden unless this person may switch shops. The shop name is text. */
export function ShopSwitcher({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["shop-switcher"], queryFn: () => getShopSwitcher(), staleTime: 15_000 });
  const last = useRef("");
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState("");
  const set = useMutation({
    mutationFn: (shopId: string) => setActiveShop({ data: { shopId } }),
    onSuccess: async (next) => {
      setError("");
      setPoint(null);
      qc.setQueryData(["shop-switcher"], next);
      await qc.invalidateQueries();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not switch shops"),
  });
  const data = q.data;
  if (!data?.canSwitch || data.shops.length === 0) return null;
  const current = data.shops.find((shop) => shop.current) ?? data.shops[0]!;
  const label = shopLabel(current);
  const many = data.shops.length > 1;
  const textClass = cn(
    "block min-w-0 truncate text-left text-xs font-medium",
    compact ? "max-w-[7rem] text-inherit" : "max-w-[14rem] text-fg",
  );
  return (
    <div className="flex min-w-0 items-center gap-1" data-testid="shop-switcher">
      {many ? (
        <button
          type="button"
          className={cn(
            "min-w-0 rounded-sm px-2",
            compact ? "h-11 hover:bg-white/10" : "h-8 border border-border bg-surface",
          )}
          aria-haspopup="dialog"
          aria-expanded={point != null}
          title={label}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setError("");
            setPoint({ x: rect.left, y: rect.bottom + 4 });
          }}
        >
          <span data-testid="shop-switcher-name" className={textClass}>
            {label}
          </span>
        </button>
      ) : (
        <span data-testid="shop-switcher-name" title={label} className={cn(textClass, compact ? "px-2" : "px-1 text-xs")}>
          {label}
        </span>
      )}
      <MutationStatus
        pending={set.isPending}
        error={set.isError}
        success={set.isSuccess}
        onRetry={() => {
          if (last.current) set.mutate(last.current);
        }}
      />
      {point && many ? (
        <Popover x={point.x} y={point.y} label="Shops" onClose={() => setPoint(null)}>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Shop</p>
          <div className="flex w-fit flex-col gap-1">
            {data.shops.map((shop) => {
              const text = shopLabel(shop);
              return (
                <button
                  key={shop.shopId}
                  type="button"
                  className="flex w-fit items-center gap-2 rounded-sm px-1 py-1 text-left text-sm hover:bg-raised"
                  data-testid={`shop-switch-${shop.shopId}`}
                  disabled={set.isPending}
                  onClick={() => {
                    if (shop.current) {
                      setPoint(null);
                      return;
                    }
                    last.current = shop.shopId;
                    set.mutate(shop.shopId);
                  }}
                >
                  <span>{text}</span>
                  {shop.current ? <span className="text-xs text-muted">Current</span> : null}
                </button>
              );
            })}
          </div>
          {error ? <p className="max-w-[18rem] text-xs text-danger">{error}</p> : null}
        </Popover>
      ) : null}
    </div>
  );
}
