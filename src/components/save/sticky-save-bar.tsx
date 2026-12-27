import { Check } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { useRegisterUnsaved } from "@/components/save/use-dirty-form";
import { canCommitSave, isSaveShortcut, saveShortcutStack } from "@/lib/save-standard";
import { useStickyBar } from "@/lib/sticky-obstruction";
import { cn } from "@/lib/cn";

/** Wide screens park Save beside Search. Phones park it in the bottom action bar. */
function usePageSaveSlot(active: boolean) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [phone, setPhone] = useState(false);
  useLayoutEffect(() => {
    if (!active) return;
    const query = window.matchMedia("(min-width: 768px)");
    const pick = () => {
      const wide = query.matches;
      setPhone(!wide);
      setSlot(document.getElementById(wide ? "estimate-save-desktop" : "estimate-save-phone"));
    };
    pick();
    query.addEventListener("change", pick);
    return () => query.removeEventListener("change", pick);
  }, [active]);
  return { slot: active ? slot : null, phone: active && phone };
}

/**
 * The one Save control for a multi-field or consequential form.
 * On a wide screen the bar renders in the app header, beside Search, so it stays on screen.
 * Below 768px that same bar is the fixed bottom action bar, above the safe area,
 * so it never sits under the header. Dialogs stay above it.
 * Pass home="local" for an inline row, a dialog, or an add-line save that stays with its fields.
 * Dimmed until something changed, primary while there are unsaved changes.
 */
export function StickySaveBar({
  dirty,
  pending = false,
  valid = true,
  error = null,
  onSave,
  onDiscard,
  saveLabel = "Save",
  discardLabel = "Discard",
  edge = "top",
  home = "header",
  warn = true,
  shortcut = true,
  help,
  className,
  extra,
}: {
  dirty: boolean;
  pending?: boolean;
  valid?: boolean;
  error?: string | null;
  onSave: () => void;
  onDiscard?: () => void;
  saveLabel?: string;
  discardLabel?: string;
  edge?: "top" | "bottom" | "inline";
  /** Header slot beside Search, or left with the fields. */
  home?: "header" | "local";
  warn?: boolean;
  shortcut?: boolean;
  help?: string;
  className?: string;
  extra?: ReactNode;
}) {
  const enabled = canCommitSave({ dirty, pending, valid });
  useRegisterUnsaved(warn && dirty);
  const barEdge = home === "header" ? "inline" : edge;
  const barRef = useStickyBar(barEdge === "top" || barEdge === "bottom" ? barEdge : "inline");
  const { slot, phone } = usePageSaveSlot(home === "header");
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    if (!shortcut) return;
    const run = () => {
      if (enabledRef.current) onSaveRef.current();
    };
    const pop = saveShortcutStack.push(run);
    const onKey = (e: KeyboardEvent) => {
      if (!isSaveShortcut(e) || saveShortcutStack.top() !== run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      pop();
      window.removeEventListener("keydown", onKey);
    };
  }, [shortcut]);

  const stick =
    barEdge === "top"
      ? "glass-bar sticky top-[var(--app-header,0px)] z-20 -mx-3 border-b border-border px-3 sm:-mx-4 sm:px-4"
      : barEdge === "bottom"
        ? "glass-bar sticky bottom-0 z-20 border-t border-border"
        : "";
  const justSaved = useSavedMark(pending, dirty);

  const bar = (
    <div
      ref={barRef}
      role="region"
      aria-label="Save"
      data-help={help}
      data-testid={phone ? "phone-save-actions" : undefined}
      className={cn(
        "flex items-center gap-2",
        phone ? "w-full flex-col px-3 py-2" : "flex-wrap",
        !phone && (home === "header" ? "py-0" : "py-2"),
        !phone && stick,
        !phone && className,
      )}
    >
      <div className={cn("flex items-center gap-2", phone && "w-full")}>
        <Button
          type="button"
          size={phone ? "md" : "sm"}
          variant={dirty && valid ? "primary" : "secondary"}
          disabled={!enabled}
          aria-keyshortcuts="Control+S Meta+S"
          className={phone ? "min-h-11 min-w-11 flex-1" : undefined}
          onClick={onSave}
        >
          {pending ? "Saving…" : saveLabel}
        </Button>
        {justSaved ? <Check className="save-check size-4 shrink-0 text-ok" aria-label="Saved" /> : null}
        {onDiscard ? (
          <Button
            type="button"
            size={phone ? "md" : "sm"}
            variant={phone ? "secondary" : "ghost"}
            disabled={!dirty || pending}
            className={phone ? "min-h-11 min-w-11 flex-1" : undefined}
            onClick={onDiscard}
          >
            {discardLabel}
          </Button>
        ) : null}
        {phone ? null : extra}
      </div>
      {phone ? extra : null}
      {error ? (
        <p className="w-full text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
  if (home === "header") {
    if (!slot) return null;
    return createPortal(bar, slot);
  }
  return bar;
}

/** Check mark for one beat after a save lands and the form is clean again. */
function useSavedMark(pending: boolean, dirty: boolean) {
  const wasPending = useRef(false);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (pending) wasPending.current = true;
    if (!wasPending.current || pending || dirty) return;
    wasPending.current = false;
    setShow(true);
    const timer = window.setTimeout(() => setShow(false), 1200);
    return () => window.clearTimeout(timer);
  }, [pending, dirty]);
  return show;
}
