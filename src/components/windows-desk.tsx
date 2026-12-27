import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { windowsDeskPulse } from "@/lib/windows";
import { WINDOWS_AUTO_RECONNECT_MAX, windowsSessionDead } from "@/lib/windows-core";
import { WINDOWS_MANUAL_PUBLIC } from "@/lib/windows-recover-core";
import { windowsEmbedMode } from "@/lib/pane-embed-core";
import { PHONE_TAPS } from "@/lib/tap";
import { useSplitPlacement } from "@/components/use-pane-embed";
import { registerWindowsSlot } from "@/lib/windows-slot";
import { closeWindowsPopup, openWindowsPopup, useWindowsStatus, watchWindowsDesk, windowsDeskState } from "@/lib/windows-popup";

/**
 * Marks the pane. The desktop itself stays in WindowsKeep so a layout change
 * does not open a second session. Guacamole's page is not shown.
 */
function WindowsSlot() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    return registerWindowsSlot(node);
  }, []);
  return <div ref={ref} data-windows-slot="" data-testid="windows-slot" className={`min-h-0 flex-1 ${PHONE_TAPS}`} />;
}

/**
 * A split pane draws the desktop in the pane. A page on its own still opens
 * a window, and that window draws the same desktop. Guacamole's page is not shown.
 */
export function WindowsDesk({ desk = false }: { desk?: boolean }) {
  const place = useSplitPlacement();
  const mode = windowsEmbedMode(place);
  const status = useWindowsStatus();
  const [error, setError] = useState<string | null>(null);
  const [deskState, setDeskState] = useState({ opened: false, closed: false });
  const [tries, setTries] = useState(0);
  const s = status.data;
  const embedded = mode === "pane" || desk;
  const pulse = useQuery({
    queryKey: ["windows-pulse"],
    queryFn: () => windowsDeskPulse(),
    enabled: Boolean(s?.allowed) && mode === "popup" && !desk,
    refetchInterval: mode === "popup" && !desk && deskState.opened ? 15_000 : false,
    retry: false,
  });
  useEffect(() => watchWindowsDesk(() => setDeskState(windowsDeskState())), []);
  useEffect(() => {
    if (mode === "pane") closeWindowsPopup();
  }, [mode]);
  const dead = windowsSessionDead({
    opened: deskState.opened,
    closed: deskState.closed,
    host: pulse.data?.host ?? "unknown",
  });
  useEffect(() => {
    if (mode !== "popup" || desk) return;
    if (!dead || deskState.closed || !s?.allowed || s.signinError) return;
    if (tries >= WINDOWS_AUTO_RECONNECT_MAX) return;
    const timer = window.setTimeout(() => {
      setTries((n) => n + 1);
      void openWindowsPopup(s.signinError).then((err) => {
        setError(err);
        setDeskState(windowsDeskState());
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [mode, desk, dead, deskState.closed, s?.allowed, s?.signinError, tries]);

  if (mode === "hidden" && !desk) return null;
  if (status.isLoading || !s) return null;
  if (s.mode === "off") {
    return <p className="px-3 pt-3 text-sm text-muted sm:px-4">Windows is not turned on for this company.</p>;
  }
  if (!s.allowed) {
    return <p className="px-3 pt-3 text-sm text-muted sm:px-4">You do not have Windows access. Ask the owner.</p>;
  }
  if (embedded) {
    const blocked = s.signinError || (s.mode !== "sso" ? WINDOWS_MANUAL_PUBLIC : null);
    if (blocked) {
      return (
        <div data-testid="windows-pane" className={`flex min-h-0 flex-1 flex-col bg-bg ${PHONE_TAPS}`}>
          <p className="px-3 py-2 text-sm text-danger sm:px-4" role="alert" data-testid="windows-signin-error">
            {blocked}
          </p>
        </div>
      );
    }
    return <WindowsSlot />;
  }

  function launch() {
    setTries(0);
    void openWindowsPopup(s?.signinError).then((err) => {
      setError(err);
      setDeskState(windowsDeskState());
    });
  }

  return (
    <div className={`flex flex-col ${PHONE_TAPS}`}>
      <div className="flex flex-wrap items-end gap-1 border-b border-border px-3 pt-2 sm:px-4">
        <button type="button" className="flex h-8 items-center gap-2 rounded-t-sm border border-b-0 border-border bg-surface px-3 text-xs">
          Windows
        </button>
        <button
          type="button"
          className="mb-1 ml-auto h-8 rounded-sm border border-border bg-surface px-3 text-xs"
          data-help="win-open"
          onClick={launch}
        >
          {dead ? "Reconnect" : "Open Windows"}
        </button>
      </div>
      {error || s.signinError ? (
        <p className="px-3 pt-3 text-sm text-danger sm:px-4" role="alert" data-testid="windows-signin-error">
          {error || s.signinError}
        </p>
      ) : dead ? (
        <p className="px-3 pt-3 text-sm text-fg sm:px-4">Windows stopped.</p>
      ) : null}
    </div>
  );
}
