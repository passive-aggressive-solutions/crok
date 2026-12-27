import { Link } from "@tanstack/react-router";
import { APP_MODULES, moduleTitle, type ChromeModule } from "@/lib/modules";

/**
 * Top-left of the CROK header: a small uppercase "CROK" eyebrow above the
 * module title in title case (e.g. CROK / Job, CROK / Me). Every module uses
 * the same markup (CrokPit reads CROK / Pit). Home is /me.
 */
export function ShellBrand({ chrome, onHome }: { chrome: ChromeModule; onHome: boolean }) {
  const brand = APP_MODULES.find((m) => m.id === chrome);
  const to = onHome ? "/me" : brand?.to || "/estimates";
  const title = onHome ? "CROK" : brand ? moduleTitle(brand) : "Estimate";
  return (
    <Link to={to} className="flex h-12 w-24 shrink-0 flex-col justify-center overflow-hidden" data-testid="shell-brand">
      {onHome ? null : (
        <span className="block text-[10px] font-medium uppercase tracking-[0.22em] text-muted" data-testid="shell-brand-eyebrow">
          Crok
        </span>
      )}
      <span className="truncate font-display text-xl font-semibold leading-none tracking-tight" data-testid="shell-brand-title">
        {title}
      </span>
    </Link>
  );
}
