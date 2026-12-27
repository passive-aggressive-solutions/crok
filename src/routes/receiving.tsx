import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { ManufacturingDesk } from "@/components/manufacturing-desk";

export const Route = createFileRoute("/receiving")({
  component: function ReceivingPage() {
    return (
      <AppShell>
        <ManufacturingDesk moduleId="receiving" />
      </AppShell>
    );
  },
});
