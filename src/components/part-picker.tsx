import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FitField } from "@/components/fit-field";
import { Label, Select } from "@/components/ui/input";
import { catalogSelectWidth } from "@/lib/catalog-editor";
import { pickerHourText } from "@/lib/catalog-line-hours";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/money";
import { PART_PRICE_LIST } from "@/lib/part-price-sources";
import { listShopCatalogs } from "@/lib/shop-catalogs";
import { catalogSearchQueryKey, pickerEventOutside, type CatalogList } from "@/lib/material-draft";
import { Share2 } from "lucide-react";
import { listParts } from "@/lib/parts";
import type { CatalogPart } from "@/lib/types";

export function PartPicker({
  section,
  partNumber,
  onPartNumber,
  onPick,
  onListChange,
  roomy = false,
  inputClassName,
  inputTestId,
  aside,
  fields,
  fieldFloor,
  lockHeight = false,
}: {
  /** Phone-sized (40px) chips and result rows. */
  roomy?: boolean;
  section: string;
  partNumber: string;
  description: string;
  onPartNumber: (value: string) => void;
  onPick: (part: CatalogPart) => void;
  /** Catalog changed. The line form clears its picked item. */
  onListChange: (list: CatalogList) => void;
  inputClassName?: string;
  inputTestId?: string;
  /** Sits on the catalog row. The estimate Add button uses this. */
  aside?: ReactNode;
  /** Part number's row: description, qty, and the rest. */
  fields?: ReactNode;
  /** Shortest Find material height. The estimate add row passes 44. */
  fieldFloor?: number;
  /** Stay on the class height, the same h-11 as Description and Qty. */
  lockHeight?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [catalogHost, setCatalogHost] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    setCatalogHost(document.getElementById("estimate-catalog-slot"));
  }, []);
  const [needle, setNeedle] = useState("");
  const [catalog, setCatalog] = useState("");
  const catalogsQ = useQuery({
    queryKey: ["shop-catalogs"],
    queryFn: () => listShopCatalogs(),
    staleTime: 60_000,
  });
  const activeCatalogs = (catalogsQ.data ?? []).filter((row) => !row.retiredAt);

  /** Hide results only. Does not pick, type, or switch lists, so the row stays put. */
  function dismissResults() {
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      const target = event.target instanceof Node ? event.target : null;
      if (pickerEventOutside(root.current, target)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const partsQ = useQuery({
    queryKey: [...catalogSearchQueryKey(needle, "parts"), catalog],
    queryFn: () =>
      listParts({
        data: {
          q: needle.trim() || undefined,
          limit: 60,
          catalog: catalog && catalog !== PART_PRICE_LIST ? catalog : undefined,
          priceList: catalog || undefined,
          splitPrices: true,
          activeOnly: catalog === "" || catalog === PART_PRICE_LIST,
        },
      }),
    enabled: open && section === "Material",
  });
  const matches = partsQ.data ?? [];
  useEffect(() => {
    if (partNumber === "" && needle !== "") setNeedle("");
  }, [partNumber, needle]);

  return (
    <div
      ref={root}
      className="relative w-full"
      data-gamepad="part-search"
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        dismissResults();
      }}
    >
      {(() => {
        const catalogControl = (
          <div className={catalogHost ? "flex items-center gap-1.5" : "w-full max-w-[20rem]"}>
            <Label htmlFor={inputTestId ? `${inputTestId}-catalog` : "part-picker-catalog"} className={catalogHost ? "mb-0 whitespace-nowrap text-xs uppercase tracking-wide" : "mb-1 whitespace-nowrap"}>
              Catalog
            </Label>
            <Select
              id={inputTestId ? `${inputTestId}-catalog` : "part-picker-catalog"}
              data-testid="picker-catalog"
              className={cn(roomy && !catalogHost ? "h-10" : undefined, catalogHost ? "h-8 w-auto min-w-[8rem] max-w-[18rem]" : undefined)}
              style={catalogHost ? { width: catalogSelectWidth(catalog || "All") } : undefined}
              value={catalog}
              onChange={(event) => {
                const next = event.target.value;
                if (next === catalog) return;
                setCatalog(next);
                setNeedle("");
                setOpen(true);
                onListChange("parts");
              }}
            >
              <option value="">All</option>
              <option value={PART_PRICE_LIST}>{PART_PRICE_LIST}</option>
              {activeCatalogs.map((row) => (
                <option key={row.name} value={row.name}>
                  {row.name}
                </option>
              ))}
            </Select>
          </div>
        );
        return catalogHost ? createPortal(catalogControl, catalogHost) : <div className="mb-1.5 flex flex-wrap items-end gap-2">{catalogControl}</div>;
      })()}
      <div className={cn("flex flex-wrap gap-2", lockHeight ? "items-center" : "items-start")}>
      <div className="min-w-40 max-w-full flex-1">
      <FitField
        className={inputClassName}
        lockHeight={lockHeight}
        floorPx={fieldFloor}
        placeholder="Find material"
        value={open ? needle : partNumber}
        ariaLabel="Part number"
        testId={inputTestId}
        onFocus={() => {
          setNeedle("");
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          if (event.key !== "Escape" || !open) return;
          event.preventDefault();
          event.stopPropagation();
          dismissResults();
        }}
        onChange={(value) => {
          setNeedle(value);
          onPartNumber(value);
          setOpen(true);
        }}
      />
      {open && (
        <ul className="absolute left-0 z-30 mt-1 max-h-80 w-[min(46rem,calc(100vw-2.5rem))] overflow-auto rounded-sm border border-border bg-surface shadow-lg">
          {partsQ.isPending ? (
            <li className="px-3 py-3 text-sm text-muted">Searching catalog…</li>
          ) : matches.length === 0 ? (
            <li className="px-3 py-3 text-sm text-muted">
              {needle.trim() ? `No match for “${needle.trim()}”.` : "No material yet."}{" "}
              <Link to="/material" className="text-fg underline-offset-4 hover:underline">
                Material
              </Link>
            </li>
          ) : (
            <>
              <li className="sticky top-0 z-10 grid grid-cols-[minmax(8rem,11rem)_5.5rem_minmax(6.5rem,9rem)_minmax(0,1fr)] gap-3 border-b border-border bg-surface px-3 py-1 text-xs text-muted">
                <span>Part</span>
                <span>Price</span>
                <span>List</span>
                <span>Description</span>
              </li>
              {matches.map((p) => (
                <li key={`${p.id}:${p.priceList ?? ""}`}>
                  <button
                    type="button"
                    className={
                      "grid w-full grid-cols-[minmax(8rem,11rem)_5.5rem_minmax(6.5rem,9rem)_minmax(0,1fr)] items-start gap-3 px-3 py-1 text-xs text-left hover:bg-raised" +
                      (roomy ? " min-h-10" : "")
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onPick(p);
                      setNeedle("");
                      setOpen(false);
                    }}
                  >
                    <span className="parts-id-text">
                      <span className="parts-id-number font-mono text-xs text-muted" title={p.partNumber || undefined}>
                        {p.partNumber || "—"}
                        {p.shared ? (
                          <span className="ml-1 inline-flex items-center gap-0.5 text-xs" data-testid="picker-shared" title={p.sourceShopName || "Shared"}>
                            <Share2 className="size-3" aria-hidden />
                            {p.sourceShopName || "Shared"}
                          </span>
                        ) : null}
                      </span>
                      <span className="parts-id-hours text-muted" data-testid="picker-hour-pair" title={pickerHourText(p)}>
                        {pickerHourText(p)}
                      </span>
                    </span>
                    <span className="font-mono text-xs tabular-nums" data-testid="picker-price">
                      {formatMoney(p.estimateCost ?? p.unitCost)}
                    </span>
                    <span className="truncate text-xs text-muted" data-testid="picker-list">
                      {p.priceList || PART_PRICE_LIST}
                    </span>
                    <span className="truncate text-sm">
                      {p.description}
                      {p.mfgPart ? <span className="text-muted"> · {p.mfgPart}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </>
          )}
        </ul>
      )}
      </div>
      {fields}
      {aside}
      </div>
    </div>
  );
}
