import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { PurchasingDesk } from "@/components/purchasing-desk";

/** Purchasing: fulfill approved orders. Sign-in is the shell. */
export const Route = createFileRoute("/purchasing")({
  component: PurchasingPage,
});

function PurchasingPage() {
  return (
    <AppShell fill>
      <PurchasingDesk />
    </AppShell>
  );
}
