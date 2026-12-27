import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { DropCard } from "@/components/drop-card";

export const Route = createFileRoute("/storage")({ component: StoragePage });

function StoragePage() {
  return (
    <AppShell fill>
      <DropCard />
    </AppShell>
  );
}
