import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { BannersDesk } from "@/components/banners-desk";

export const Route = createFileRoute("/banners")({ component: BannersPage });

function BannersPage() {
  return (
    <AppShell fill>
      <BannersDesk />
    </AppShell>
  );
}
