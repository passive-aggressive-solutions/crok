import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { JobSetup } from "@/components/job-setup";

/** Jobs → Settings: job numbers, folders, starter files and cost codes a new job gets, by industry. */
export const Route = createFileRoute("/field/settings")({ component: JobSetupPage });

function JobSetupPage() {
  return (
    <AppShell>
      <JobSetup />
    </AppShell>
  );
}
