import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { SurveysDesk } from "@/components/surveys-desk";

export const Route = createFileRoute("/surveys")({ component: SurveysPage });

function SurveysPage() {
  return (
    <AppShell fill>
      <SurveysDesk />
    </AppShell>
  );
}
