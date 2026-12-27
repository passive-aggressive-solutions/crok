import { useEffect, useRef, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { OfficeDesk } from "@/components/office-desk";
import { useSplitPlacement } from "@/components/use-pane-embed";
import { officePath, type OfficeKind } from "@/lib/office";
import { intentFor, officeIntent } from "@/lib/office-direct-core";
import { requestOfficeIntent } from "@/lib/office-open";
import { officeKeepMode, paneOverlayStyle } from "@/lib/pane-embed-core";
import { noteOfficeReturnLocation } from "@/lib/office-close-return";
import { scheduleOfficeRepaint } from "@/lib/office-repaint";

const opened = new Set<OfficeKind>();
let visible: OfficeKind | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function pinOffice(kind: OfficeKind) {
  opened.add(kind);
  visible = kind;
  emit();
}

export function unpinOffice(kind: OfficeKind) {
  if (visible === kind) visible = null;
  emit();
}

export function useOfficePin(kind: OfficeKind) {
  useEffect(() => {
    pinOffice(kind);
    return () => unpinOffice(kind);
  }, [kind]);
}

/**
 * An office route: keep its editor on screen, and act on the sidebar's
 * `?new=1` (blank file now) or `?open=1` (file picker). The flag leaves the
 * address right away, so Back or a reload does not make another blank.
 */
export function useOfficeRoute(kind: OfficeKind) {
  useOfficePin(kind);
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
    const intent = intentFor(kind, officeIntent(params));
    if (!intent) return;
    requestOfficeIntent(kind, intent);
    params.delete("new");
    params.delete("open");
    void navigate({ to: officePath(kind), search: Object.fromEntries(params) as never, replace: true });
  }, [kind, searchStr, navigate]);
}

export function OfficeKeep() {
  const place = useSplitPlacement();
  const mode = officeKeepMode(place);
  const [state, setState] = useState<{ visible: OfficeKind | null; opened: OfficeKind[] }>({
    visible: null,
    opened: [],
  });

  useEffect(() => {
    const pull = () => setState({ visible, opened: [...opened] });
    listeners.add(pull);
    pull();
    return () => {
      listeners.delete(pull);
    };
  }, []);

  // Remember the last screen outside the editors, so closing the last file goes back to it.
  const href = useRouterState({ select: (st) => st.location.href });
  useEffect(() => {
    noteOfficeReturnLocation(href);
  }, [href]);

  const rootRef = useRef<HTMLDivElement | null>(null);

  const paneStyle = mode === "pane" ? paneOverlayStyle(place.box) : null;
  const filling = mode === "viewport" || mode === "frame";
  const showing = Boolean(state.visible) && paneStyle?.display !== "none";
  const mounted = state.opened.length > 0 && mode !== "hidden";

  // Back on screen after being hidden (another page, another office app, a split
  // change): ask the editor to redraw the whole sheet, headers included.
  const wasShowing = useRef(false);
  const beforeVisible = useRef<OfficeKind | null>(null);
  useEffect(() => {
    const before = wasShowing.current;
    wasShowing.current = showing && mounted;
    // Also when another office app (spreadsheet, document, ...) comes to the front.
    if (showing && mounted && (!before || beforeVisible.current !== state.visible)) {
      beforeVisible.current = state.visible;
      return scheduleOfficeRepaint(rootRef.current);
    }
    beforeVisible.current = state.visible;
  }, [showing, mounted, state.visible]);

  // Browser tab shown again, or the window focused again after another window
  // or app had focus: redraw the visible editor.
  useEffect(() => {
    if (!showing || !mounted) return;
    let cancel: (() => void) | null = null;
    let timer = 0;
    const repaint = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        cancel?.();
        cancel = scheduleOfficeRepaint(rootRef.current);
      }, 100);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") repaint();
    };
    let blurred = !document.hasFocus();
    const onBlur = () => {
      blurred = true;
    };
    const onFocus = () => {
      if (!blurred) return;
      blurred = false;
      repaint();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(timer);
      cancel?.();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, [showing, mounted]);

  // The adopted frame already has this editor. A second overlay would cover the split.
  if (!mounted) return null;

  // Hidden, the overlay keeps its fixed box and full size (visibility, not
  // display), so the editor canvas inside never drops to zero size.
  const placed = filling
    ? "fixed right-0 bottom-0 z-20 overflow-hidden border-l border-border bg-bg pl-3"
    : "fixed z-20 overflow-hidden border-l border-border bg-bg pl-3";
  // A split pane with no measured box yet has no size to keep.
  const noBox = mode === "pane" && paneStyle?.display === "none";

  return (
    <div
      ref={rootRef}
      data-testid="office-keep"
      data-office-keep-mode={mode}
      data-office-keep-shown={showing ? "true" : "false"}
      className={noBox ? "hidden" : showing ? placed : `${placed} invisible pointer-events-none`}
      inert={showing ? undefined : true}
      data-office-nav-gap={showing && mode === "viewport" ? "true" : undefined}
      style={
        mode === "pane"
          ? paneStyle ?? undefined
          : {
              top: "var(--app-header, 4.5rem)",
              ...(mode === "frame" ? { left: "0px" } : { left: "var(--nav-rail-offset, 0px)" }),
              contain: "paint",
            }
      }
      aria-hidden={showing ? undefined : true}
    >
      {state.opened.map((kind) => (
        <div
          key={kind}
          className={
            kind === state.visible && showing
              ? "flex h-full min-h-0 flex-col"
              : "absolute inset-0 flex min-h-0 flex-col invisible pointer-events-none"
          }
          aria-hidden={kind === state.visible && showing ? undefined : true}
          inert={kind === state.visible && showing ? undefined : true}
        >
          <OfficeDesk kind={kind} />
        </div>
      ))}
    </div>
  );
}
