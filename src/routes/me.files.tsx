import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { MeTabs } from "@/components/me-tabs";
import { MyFiles } from "@/components/my-files";

/** S-420 My Files, under ME. /cubby redirects here. */
export const Route = createFileRoute("/me/files")({ component: MyFilesPage });

function MyFilesPage() {
  return (
    <AppShell fill>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <MeTabs dock="fill" />
        <MyFiles />
      </div>
    </AppShell>
  );
}
