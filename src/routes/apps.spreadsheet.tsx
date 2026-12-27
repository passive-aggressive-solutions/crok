import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { useOfficeRoute } from "@/components/office-keep";

export const Route = createFileRoute("/apps/spreadsheet")({ component: AppsSpreadsheetPage });

function AppsSpreadsheetPage() {
  useAssistantPage({});
  useOfficeRoute("cell");
  return (
    <AppShell fill>
      <div className="min-h-0 flex-1" />
    </AppShell>
  );
}
