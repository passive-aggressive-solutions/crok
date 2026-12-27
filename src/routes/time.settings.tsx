import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { TimeRules } from "@/components/time-rules";

export const Route = createFileRoute("/time/settings")({ component: TimeSettingsPage });

function TimeSettingsPage() {
  return (
    <AppShell>
      <div className="touch-form" data-testid="time-settings">
      <div className="mb-3 flex items-center gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-muted">Time</p>
          <h1 className="text-sm font-semibold">Settings</h1>
        </div>
        <Link to="/time" className="ml-auto text-sm text-muted hover:text-fg max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">Back to time</Link>
      </div>
      <TimeRules />
      </div>
    </AppShell>
  );
}
