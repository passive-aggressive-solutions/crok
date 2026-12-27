import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { ManufacturingDesk } from "@/components/manufacturing-desk";

export const Route = createFileRoute("/shipping")({
  component: function ShippingPage() {
    return (
      <AppShell>
        <ManufacturingDesk moduleId="shipping" />
      </AppShell>
    );
  },
});
