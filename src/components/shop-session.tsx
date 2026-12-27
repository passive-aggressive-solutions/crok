import { useState } from "react";
import { LogOut } from "lucide-react";
import { signOut } from "@/lib/auth/client";
import { cn } from "@/lib/cn";
import { mfaClear } from "@/lib/mfa";
import { MFA_STORE_KEY, removeStored } from "@/lib/legacy-keys";

export function ShopSession({
  className,
  icon = false,
  showLabel = true,
}: {
  className?: string;
  icon?: boolean;
  /** "rail" hides the words until the icon rail is hovered or focused. */
  showLabel?: boolean | "rail";
}) {
  const [busy, setBusy] = useState(false);
  const label = busy ? "Signing out…" : "Sign out";
  return (
    <button
      type="button"
      disabled={busy}
      aria-label="Sign out"
      className={cn(
        "inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap px-1 text-sm underline-offset-4 opacity-70 hover:underline disabled:cursor-wait disabled:no-underline sm:min-h-0 sm:px-0",
        className,
      )}
      onClick={() => {
        setBusy(true);
        void (async () => {
          try {
            removeStored(sessionStorage, MFA_STORE_KEY);
            await mfaClear();
          } catch {
            /* still sign out */
          }
          await signOut();
        })().catch(() => setBusy(false));
      }}
    >
      {icon ? <LogOut aria-hidden className="size-4 shrink-0" /> : null}
      <span
        className={
          showLabel === "rail"
            ? "hidden min-w-0 truncate group-hover/rail:inline group-has-[:focus-visible]/rail:inline group-data-[pinned=true]/rail:inline"
            : showLabel
              ? undefined
              : "sr-only"
        }
      >
        {label}
      </span>
    </button>
  );
}
