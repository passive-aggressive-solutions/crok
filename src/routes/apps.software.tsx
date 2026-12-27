import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { SoftwareDesk } from "@/components/software-desk";
import { useAssistantPage } from "@/components/assistant-panel";

export const Route = createFileRoute("/apps/software")({ component: SoftwarePage });

function SoftwarePage() {
  useAssistantPage({});
  return (
    <AppShell fill>
      <SoftwareDesk />
    </AppShell>
  );
}
