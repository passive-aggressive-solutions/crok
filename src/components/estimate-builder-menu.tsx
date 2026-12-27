import { useEffect, useRef, useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { placeMenu, type MenuEntry } from "@/lib/estimate-builder-copy";
import { LinkCubbyMenuRows } from "@/features/link-cubby/LinkCubbyMenuRows";

export function BuilderContextMenu({
  x,
  y,
  entries,
  onChoose,
  onClose,
}: {
  x: number;
  y: number;
  entries: readonly MenuEntry[];
  onChoose: (id: MenuEntry["id"]) => void;
  onClose: () => void;
}) {
  const [cursor, setCursor] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = entries.map((entry, index) => (entry.disabled ? -1 : index)).filter((index) => index >= 0);
  const active = enabled.includes(cursor) ? cursor : (enabled[0] ?? 0);

  useEffect(() => {
    itemRefs.current[active]?.focus();
  }, [active]);

  function move(step: number) {
    if (!enabled.length) return;
    const at = Math.max(0, enabled.indexOf(active));
    const next = enabled[(at + step + enabled.length) % enabled.length] ?? enabled[0] ?? 0;
    setCursor(next);
  }

  if (!entries.length) return null;
  return (
    <div
      role="menu"
      aria-label="Builder"
      data-testid="builder-context-menu"
      className="builder-menu"
      style={{ left: x, top: y }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        if (event.key === "ArrowDown") {
          event.preventDefault();
          move(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          move(-1);
        } else if (event.key === "Home") {
          event.preventDefault();
          setCursor(enabled[0] ?? 0);
        } else if (event.key === "End") {
          event.preventDefault();
          setCursor(enabled[enabled.length - 1] ?? 0);
        }
      }}
    >
      {entries.map((entry, index) => (
        <button
          key={entry.id}
          type="button"
          role="menuitem"
          ref={(node) => {
            itemRefs.current[index] = node;
          }}
          disabled={entry.disabled}
          data-testid={`builder-menu-${entry.id}`}
          onClick={() => {
            if (entry.disabled) return;
            onChoose(entry.id);
          }}
        >
          {entry.label}
        </button>
      ))}
      <LinkCubbyMenuRows onDone={onClose} />
    </div>
  );
}

export function BuilderRenameDialog({
  label,
  name,
  x,
  y,
  onCancel,
  onSave,
}: {
  label: string;
  name: string;
  x: number;
  y: number;
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const [value, setValue] = useState(name);
  const spot = typeof window === "undefined" ? { x, y } : placeMenu({ x, y, menuWidth: 280, menuHeight: 140, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
  return (
    <div className="builder-dialog" style={{ left: spot.x, top: spot.y }} role="dialog" aria-label={`Rename ${label}`} data-testid="builder-rename-dialog">
      <p className="text-xs font-semibold">Rename {label}</p>
      <Input
        value={value}
        maxLength={80}
        autoFocus
        aria-label={`${label} name`}
        className="mt-2 h-8"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
          if (event.key === "Enter") onSave(value);
        }}
      />
      <div className="mt-2 flex gap-2">
        <Button type="button" size="sm" disabled={!value.trim()} onClick={() => onSave(value)}>
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function BuilderDeleteDialog({
  title,
  summary,
  needsStep,
  scope,
  x,
  y,
  pending,
  onCancel,
  onDelete,
}: {
  title: string;
  summary: string;
  needsStep: boolean;
  scope: string;
  x: number;
  y: number;
  pending: boolean;
  onCancel: () => void;
  onDelete: (grantId: string) => void;
}) {
  const [grant, setGrant] = useState<string | null>(needsStep ? null : "");
  const ready = !needsStep || grant !== null;
  const spot =
    typeof window === "undefined"
      ? { x, y }
      : placeMenu({
          x,
          y,
          menuWidth: 320,
          menuHeight: needsStep ? 360 : 180,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        });
  return (
    <div
      className="builder-dialog"
      style={{ left: spot.x, top: spot.y }}
      role="dialog"
      aria-label={title}
      data-testid="builder-delete-dialog"
      onKeyDown={(event) => {
        if (event.key === "Escape") onCancel();
      }}
    >
      <p className="text-sm font-semibold">{title}</p>
      <p className="mt-2 text-sm">{summary}</p>
      {needsStep ? (
        <div className="mt-3">
          <MajorStepUp action="builder.area" scope={scope} onGrant={setGrant} idPrefix="builder-area-delete" />
        </div>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="danger"
          disabled={!ready || pending}
          onClick={() => {
            if (!ready) return;
            onDelete(grant ?? "");
          }}
        >
          {pending ? "Deleting…" : "Delete"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
