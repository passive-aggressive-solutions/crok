import { createFileRoute, Outlet, type ErrorComponentProps } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { DiagnosticsModeProvider } from "@/components/diagnostics-mode";
import { DemoDisabled } from "@/components/demo-disabled";
import { AppErrorComponent } from "@/lib/error-component";
import { loadDiagnosticsGate } from "@/lib/diagnostics";
import { loadDemoFlag, useDemoMode } from "@/lib/demo/runtime";

/**
 * Layout for /diagnostics and every page under it (Deploys included).
 * The desk itself is diagnostics.index. Rendering <Outlet /> is what lets a
 * child route show. Software owner, business owner, IT admin, and developer may
 * open it. Everyone else is 403. Business owner = read. Software owner = write.
 */
export const Route = createFileRoute("/diagnostics")({
  beforeLoad: async () => {
    const demo = await loadDemoFlag();
    if (demo) return { demo: true as const, mode: "none" as const };
    const gate = await loadDiagnosticsGate();
    return { demo: false as const, mode: gate.mode };
  },
  errorComponent: DiagnosticsDenied,
  component: DiagnosticsLayout,
});

function DiagnosticsDenied(props: ErrorComponentProps) {
  const message = props.error instanceof Error ? props.error.message : "";
  if (message !== "forbidden") return <AppErrorComponent {...props} />;
  return (
    <AppShell>
      <p className="px-4 py-8 text-sm text-muted">Diagnostics is not open for this sign-in.</p>
    </AppShell>
  );
}

function DiagnosticsLayout() {
  const demo = useDemoMode();
  const { mode } = Route.useRouteContext();
  if (demo) {
    return (
      <AppShell>
        <DemoDisabled what="Diagnostics (Proxmox, rack pings, UPS)" />
      </AppShell>
    );
  }
  return (
    <DiagnosticsModeProvider mode={mode}>
      <Outlet />
    </DiagnosticsModeProvider>
  );
}
