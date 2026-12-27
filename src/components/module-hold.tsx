/**
 * Closes a module screen before its own queries run. Diagnostics and Settings
 * stay open. A signed-out visit still renders the page, which sends them to sign-in.
 *
 * It judges the screen that is on screen (the rendered match), not the address
 * bar. The address moves at the click, before the new screen is ready, and
 * acting on it swapped in a "Checking this module…" shell and then repainted
 * the old page under the new address. The router now asks the module's answer
 * during the click (warmModuleHold), so the answer is normally cached by the
 * time the new screen renders.
 */
import { useQuery } from "@tanstack/react-query";
import { Outlet, useRouterState } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { moduleIdForHold } from "@/lib/dependencies/gate";
import { renderedPathname } from "@/lib/module-hold-core";
import { moduleHoldQuery } from "@/lib/module-hold-query";

export function HeldOutlet() {
  const pathname = useRouterState({ select: renderedPathname });
  const moduleId = moduleIdForHold(pathname);
  const { user, isPending } = useCurrentUserState();
  const hold = useQuery({
    ...moduleHoldQuery(moduleId ?? ""),
    enabled: Boolean(moduleId && user),
  });
  if (!moduleId) return <Outlet />;
  if (isPending) return <p className="px-4 py-8 text-sm text-muted">Checking…</p>;
  if (!user) return <Outlet />;
  if (hold.isPending) {
    return (
      <AppShell fill>
        <p className="px-1 text-sm text-muted">Checking this module…</p>
      </AppShell>
    );
  }
  if (hold.data?.blocked) {
    return (
      <AppShell fill>
        <div data-testid="module-unavailable" className="mx-auto max-w-lg px-4 py-16 text-center" role="status">
          <h1 className="font-display text-2xl font-semibold tracking-tight">{hold.data.title}</h1>
          <p className="mt-2 text-sm text-muted">{hold.data.message}</p>
        </div>
      </AppShell>
    );
  }
  return <Outlet />;
}
