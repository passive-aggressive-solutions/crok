import { useLabEgg } from "@/lib/lab-egg";
import { cn } from "@/lib/cn";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { isLabSitesOwner } from "@/lib/lab-sites-core";

/**
 * Hidden hotspot for the sample-sites egg. Invisible, out of the tab order, no cursor change and no focus outline.
 * It renders only for the software owner. Everyone else gets no element at all; the server 404 gate is unchanged.
 * It sits in the top padding of the main content column (top left, just right of the side rail, above the page's
 * tab row), no taller than that padding, so it never covers a tab or page content or shifts the layout.
 * Five clicks, timed by the shared egg counter, ask the server where to go; only the software owner gets an answer.
 */
export function LabHotspot({ className }: { className?: string }) {
  const { user } = useCurrentUserState();
  const labEgg = useLabEgg();
  if (!user || user.isDevFallback || !isLabSitesOwner(user.primaryEmail)) return null;
  return (
    <span
      aria-hidden="true"
      data-testid="lab-hotspot"
      onClick={labEgg}
      className={cn("absolute z-[1] block cursor-default select-none bg-transparent outline-none", className)}
    />
  );
}
