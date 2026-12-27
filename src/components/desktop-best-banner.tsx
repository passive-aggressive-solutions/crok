import { useEffect, useState } from "react";
import { X } from "lucide-react";

/** localStorage key for one screen's dismissal, e.g. "crok.desktop-banner.parts". */
export function desktopBannerKey(screen: string) {
  return `crok.desktop-banner.${screen}`;
}

/**
 * A one-line note for dense desktop tools opened on a phone (under 768px; `md:hidden`
 * keeps it off tablets in landscape and desktops). Dismissal is remembered per screen.
 * It renders nothing until mounted, so a dismissed banner never flashes.
 */
export function DesktopBestBanner({ screen }: { screen: string }) {
  const key = desktopBannerKey(screen);
  const [show, setShow] = useState(false);
  useEffect(() => {
    try {
      setShow(localStorage.getItem(key) !== "dismissed");
    } catch {
      setShow(true);
    }
  }, [key]);
  if (!show) return null;
  return (
    <div
      role="note"
      data-testid="desktop-best-banner"
      className="mb-3 flex shrink-0 items-center gap-2 rounded-md border border-border bg-raised py-1 pl-3 pr-1 text-sm text-fg md:hidden"
    >
      <p className="min-w-0 flex-1">Best on a desktop or tablet. Some controls are small on phones.</p>
      <button
        type="button"
        aria-label="Dismiss"
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-sm text-muted hover:text-fg"
        onClick={() => {
          setShow(false);
          try {
            localStorage.setItem(key, "dismissed");
          } catch {
            /* still hides for this visit */
          }
        }}
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
