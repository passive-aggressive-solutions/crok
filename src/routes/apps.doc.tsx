import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { ShopDoc } from "@/components/shop-doc";
import { PHONE_TAPS } from "@/lib/tap";

export const Route = createFileRoute("/apps/doc")({ component: AppsDocPage });

function AppsDocPage() {
  useAssistantPage({});
  return (
    <AppShell fill>
      <div className={`flex min-h-0 flex-1 flex-col ${PHONE_TAPS}`}>
        <div className="mb-2 shrink-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight">Document</h1>
        </div>
        <ShopDoc />
      </div>
    </AppShell>
  );
}
