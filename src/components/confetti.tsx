import { useEffect, useState } from "react";
import type { CelebrateReason } from "@/lib/motion";

const PIECES = 28;

/** A short burst. Pointer events stay off so the desk underneath still works. */
export function ConfettiLayer() {
  const [burst, setBurst] = useState(0);
  useEffect(() => {
    const onCelebrate = (event: Event) => {
      const reason = (event as CustomEvent<CelebrateReason>).detail;
      if (reason !== "estimate" && reason !== "badge") return;
      setBurst((n) => n + 1);
    };
    window.addEventListener("crok-celebrate", onCelebrate);
    return () => window.removeEventListener("crok-celebrate", onCelebrate);
  }, []);
  useEffect(() => {
    if (!burst) return;
    const timer = window.setTimeout(() => setBurst(0), 1100);
    return () => window.clearTimeout(timer);
  }, [burst]);
  if (!burst) return null;
  return (
    <div className="crok-confetti" aria-hidden>
      {Array.from({ length: PIECES }, (_, i) => (
        <i key={`${burst}-${i}`} style={{ ["--i" as string]: String(i) }} />
      ))}
    </div>
  );
}
