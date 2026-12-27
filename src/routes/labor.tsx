import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { LaborDesk } from "@/components/labor-desk";

/** Labor & Resources: who is on which job, and how full the shop is. */
export const Route = createFileRoute("/labor")({
  component: LaborPage,
});

function LaborPage() {
  return (
    <AppShell fill>
      <LaborDesk />
    </AppShell>
  );
}
