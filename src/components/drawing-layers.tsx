import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { layerButtonLabel, layerColumnCount, layersNeedFilter, matchLayers } from "@/lib/engineering/layer-visibility";

export type DrawingLayerRow = {
  name: string;
  color: string;
  on: boolean;
  solo: boolean;
};

/**
 * Layers N/M opens a compact list under the button.
 * A checkbox toggles that layer. The name solos it.
 * The grid sizes to the names, and this panel does not add a scroller of its own.
 */
export function DrawingLayers({
  layers,
  onToggle,
  onSolo,
  onAll,
  onNone,
}: {
  layers: readonly DrawingLayerRow[];
  onToggle: (name: string) => void;
  onSolo: (name: string) => void;
  onAll: () => void;
  onNone: () => void;
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  if (layers.length === 0) return null;
  const visible = layers.filter((layer) => layer.on).length;
  const label = layerButtonLabel(visible, layers.length);
  const filtering = layersNeedFilter(layers.length);
  const shown = matchLayers(layers, filtering ? query : "");
  const columns = layerColumnCount(shown.map((layer) => layer.name));

  function close() {
    setPoint(null);
    setQuery("");
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-label={`Layers, ${visible} of ${layers.length} visible`}
        aria-haspopup="dialog"
        aria-expanded={point != null}
        title="Show or hide layers"
        data-testid="drawing-layers-button"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          if (point) {
            close();
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          setPoint({ x: rect.left, y: rect.bottom + 4 });
        }}
      >
        {label}
      </Button>
      {point ? (
        <Popover x={point.x} y={point.y} label="Layers" onClose={close}>
          <div className="flex w-fit flex-wrap items-center gap-2" data-testid="drawing-layers-panel">
            <Button type="button" size="sm" variant="secondary" onClick={onAll}>
              All
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={onNone}>
              None
            </Button>
            {filtering ? (
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Filter layers"
                placeholder="Filter"
                autoComplete="off"
                spellCheck={false}
                className="h-8 w-36 py-0 text-xs"
              />
            ) : null}
          </div>
          {shown.length === 0 ? <p className="text-xs text-muted">No matching layer.</p> : null}
          <div
            role="list"
            aria-label="Drawing layers"
            className="grid w-max max-w-full gap-x-3 gap-y-1"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, max-content))` }}
          >
            {shown.map((layer) => (
              <div key={layer.name} role="listitem" className="flex min-w-0 max-w-full items-center gap-1">
                <input
                  type="checkbox"
                  className="size-3.5 shrink-0"
                  checked={layer.on}
                  aria-label={`${layer.name} visible`}
                  onChange={() => onToggle(layer.name)}
                />
                <button
                  type="button"
                  className={cn(
                    "flex min-w-0 items-center gap-1 rounded-sm px-0.5 text-left text-xs hover:bg-raised",
                    layer.solo && "font-bold underline decoration-fg underline-offset-4",
                  )}
                  aria-pressed={layer.solo}
                  title={layer.solo ? "Restore the other layers" : "Show only this layer"}
                  onClick={() => onSolo(layer.name)}
                >
                  <span
                    aria-hidden="true"
                    className="inline-block size-3 shrink-0 border border-border-strong"
                    style={{ backgroundColor: layer.color }}
                  />
                  <span className="break-words">{layer.name}</span>
                </button>
              </div>
            ))}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
