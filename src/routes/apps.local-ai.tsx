import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { LocalAiDesk } from "@/components/local-ai-desk";
import { useAssistantPage } from "@/components/assistant-panel";

export const Route = createFileRoute("/apps/local-ai")({ component: LocalAiPage });

/** S-790 Local AI chat, under Apps. */
function LocalAiPage() {
  useAssistantPage({});
  return (
    <AppShell fill>
      <LocalAiDesk />
    </AppShell>
  );
}
