import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { ManufacturingDesk } from "@/components/manufacturing-desk";

export const Route = createFileRoute("/manufacture")({
  component: function ManufacturePage() {
    return (
      <AppShell>
        <ManufacturingDesk moduleId="manufacture" />
      </AppShell>
    );
  },
});
