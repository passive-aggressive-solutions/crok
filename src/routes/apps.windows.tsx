import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { WindowsDesk } from "@/components/windows-desk";
import { DemoDisabled } from "@/components/demo-disabled";
import { useDemoMode } from "@/lib/demo/runtime";

export const Route = createFileRoute("/apps/windows")({
  validateSearch: (search: Record<string, unknown>): { desk?: 1 } => ({
    desk: search.desk === "1" || search.desk === 1 ? 1 : undefined,
  }),
  component: AppsWindowsPage,
});

/** A split embeds the desktop. A window opened from Windows draws the same desktop. */
function AppsWindowsPage() {
  const { desk } = Route.useSearch();
  useAssistantPage({});
  const demo = useDemoMode();
  return (
    <AppShell fill>
      {demo ? <DemoDisabled what="Windows tab" /> : <WindowsDesk desk={desk === 1} />}
    </AppShell>
  );
}
