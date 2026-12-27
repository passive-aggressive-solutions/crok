import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Star } from "lucide-react";
import { useRef, useState } from "react";
import { SaveStatus } from "@/components/save/save-status";
import { TimeZoneSelect } from "@/components/time-zone-select";
import { Button } from "@/components/ui/button";
import { ContextMenu, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog } from "@/components/ui/dialog";
import { menuPointFromKey } from "@/lib/ui/context-menu";
import { Input, Label } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import {
  addOfficeShowsTimeZone,
  jobOfficeChipText,
  jobOfficeMenuItems,
  myJobChipCopy,
  officeShortCodeOk,
  type JobOfficeRow,
} from "@/lib/job-header";
import { OFFICE_CODE_FORMAT } from "@/lib/office-locations-core";
import { createOfficeLocation } from "@/lib/office-locations";
import type { SavePhase } from "@/lib/save-standard";
import { DEFAULT_OFFICE_TIME_ZONE } from "@/lib/time-zones";

/** Star chip on the job title. Click, Enter, or Space adds or removes My jobs. */
export function MyJobChip({ on, pending, onToggle }: { on: boolean; pending: boolean; onToggle: () => void }) {
  const copy = myJobChipCopy(on);
  return (
    <button
      type="button"
      data-testid="my-job-chip"
      aria-pressed={copy.pressed}
      aria-label={copy.ariaLabel}
      title={copy.title}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={onToggle}
      className={cn(
        "inline-flex h-7 w-fit shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium",
        "focus-visible:outline-2 focus-visible:outline-offset-2",
        "[@media(pointer:coarse)]:min-h-11",
        on ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-bg text-muted hover:text-fg",
        pending && "opacity-60",
      )}
    >
      <Star aria-hidden className={cn("size-3", on && "fill-current")} />
      {copy.label}
    </button>
  );
}

/**
 * Compact office chip. Choosing an office saves on change (the caller).
 * View-only is a chip with no menu. Add office is owner or admin, and the
 * server checks that again on create.
 */
export function JobOfficePicker({
  value,
  offices,
  canEdit,
  canManage,
  fallback,
  status,
  onRetry,
  onChange,
}: {
  value: number | null;
  offices: readonly JobOfficeRow[];
  canEdit: boolean;
  canManage: boolean;
  fallback?: { name: string; code?: string | null } | null;
  status: SavePhase;
  onRetry: () => void;
  onChange: (officeId: number | null) => void;
}) {
  const qc = useQueryClient();
  const chipRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<MenuPoint | null>(null);
  const [adding, setAdding] = useState(false);
  const label = jobOfficeChipText(offices, value, fallback);
  const items = jobOfficeMenuItems({ offices, currentId: value, canManage });

  function openMenu() {
    const node = chipRef.current;
    if (!node || !canEdit) return;
    setMenu(menuPointFromKey(node.getBoundingClientRect()));
  }

  const chipClass =
    "inline-flex h-7 w-fit max-w-full items-center gap-1 rounded-full border border-border bg-bg px-2 text-xs focus-visible:outline-2 focus-visible:outline-offset-2 [@media(pointer:coarse)]:min-h-11";

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canEdit ? (
        <button
          ref={chipRef}
          type="button"
          data-testid="job-office-chip"
          className={cn(chipClass, "hover:border-border-strong")}
          aria-label={`Office, ${label}. Change office`}
          aria-haspopup="menu"
          aria-expanded={menu != null}
          title={label}
          onClick={openMenu}
        >
          <span className="text-muted">Office</span>
          <span className="max-w-[16rem] truncate font-medium">{label}</span>
          <ChevronDown aria-hidden className="size-3 text-muted" />
        </button>
      ) : (
        <span data-testid="job-office-chip" className={cn(chipClass, "text-muted")} title={label} aria-label={`Office, ${label}`}>
          <span>Office</span>
          <span className="max-w-[16rem] truncate font-medium text-fg">{label}</span>
        </span>
      )}
      <SaveStatus status={status} onRetry={onRetry} />
      {menu ? (
        <ContextMenu
          x={menu.clientX}
          y={menu.clientY}
          testId="job-office-menu"
          items={items.map((item) => ({
            id: item.id,
            label: item.label,
            hidden: item.hidden,
            icon: item.current ? <Check aria-hidden className="size-3.5" /> : undefined,
            onSelect: () => {
              if (item.kind === "add") {
                setAdding(true);
                return;
              }
              if (!item.selectable) return;
              onChange(item.officeId);
            },
          }))}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {adding ? (
        <AddOfficeDialog
          offices={offices}
          onClose={() => {
            setAdding(false);
            chipRef.current?.focus();
          }}
          onCreated={async (officeId) => {
            await qc.invalidateQueries({ queryKey: ["office-locations"] });
            onChange(officeId);
            setAdding(false);
            chipRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

function AddOfficeDialog({
  offices,
  onClose,
  onCreated,
}: {
  offices: readonly JobOfficeRow[];
  onClose: () => void;
  onCreated: (officeId: number) => Promise<void> | void;
}) {
  const showZone = addOfficeShowsTimeZone(offices);
  const seed = offices.map((office) => String(office.timeZone ?? "").trim()).find(Boolean) || DEFAULT_OFFICE_TIME_ZONE;
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [zone, setZone] = useState(seed);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const codeOk = officeShortCodeOk(code);
  const valid = name.trim().length > 0 && codeOk && !pending;

  async function submit() {
    if (!valid) return;
    setPending(true);
    setError(null);
    try {
      const office = await createOfficeLocation({
        data: {
          name: name.trim(),
          code: code.trim() ? code.trim() : null,
          ...(showZone ? { timeZone: zone } : {}),
        },
      });
      await onCreated(office.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the office");
      setPending(false);
    }
  }

  return (
    <Dialog label="Add office" onClose={onClose}>
      <form
        data-testid="add-office-dialog"
        className="grid w-fit max-w-full gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="text-sm font-medium">Add office</p>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="add-office-name" className="mb-0 text-xs">
              Name
            </Label>
            <Input
              id="add-office-name"
              className="mt-0.5 h-8 w-44 py-0 text-xs"
              value={name}
              disabled={pending}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="add-office-code" className="mb-0 text-xs">
              Short code
            </Label>
            <Input
              id="add-office-code"
              className="mt-0.5 h-8 w-24 py-0 text-xs"
              value={code}
              disabled={pending}
              maxLength={10}
              autoComplete="off"
              aria-invalid={codeOk ? undefined : true}
              title={OFFICE_CODE_FORMAT}
              onChange={(event) => setCode(event.target.value)}
            />
          </div>
        </div>
        {!codeOk ? <p className="text-xs text-danger">{OFFICE_CODE_FORMAT}</p> : null}
        {showZone ? (
          <TimeZoneSelect id="add-office-zone" value={zone} disabled={pending} onChange={setZone} />
        ) : null}
        {error ? (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" className="[@media(pointer:coarse)]:min-h-11" disabled={!valid}>
            Add office
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="[@media(pointer:coarse)]:min-h-11"
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
