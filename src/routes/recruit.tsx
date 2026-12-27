import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { RecruitDesk } from "@/components/recruit-desk";

/** Recruit: internal job openings and hiring stages (phase 1). Signed-in staff only. */
export const Route = createFileRoute("/recruit")({
  component: RecruitPage,
});

function RecruitPage() {
  return (
    <AppShell>
      <RecruitDesk />
    </AppShell>
  );
}
