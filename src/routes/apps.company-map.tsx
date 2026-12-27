import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { CompanyMapDesk } from "@/components/company-map-desk";
import { useAssistantPage } from "@/components/assistant-panel";

export const Route = createFileRoute("/apps/company-map")({ component: CompanyMapPage });

function CompanyMapPage() {
  useAssistantPage({});
  return (
    <AppShell fill>
      <CompanyMapDesk />
    </AppShell>
  );
}
