import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { FeedbackBoard } from "@/components/feedback-board";

/** Feedback: the shop's bugs and ideas, full page. Opened from the Me widget. */
export const Route = createFileRoute("/feedback")({ component: FeedbackPage });

function FeedbackPage() {
  return (
    <AppShell>
      <div className="mx-auto grid max-w-3xl gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">Feedback</h1>
          <p className="mt-1 text-sm text-muted">
            Bugs and ideas from everyone in the shop. +1 the ones you want most. Post new ones from the Feedback box on
            your Me page.
          </p>
        </div>
        <FeedbackBoard />
      </div>
    </AppShell>
  );
}
