import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { ShopChat } from "@/components/shop-chat";
import { parseCallSearch } from "@/lib/call-phone-ring-core";

export const Route = createFileRoute("/chat")({
  validateSearch: (search: Record<string, unknown>) => parseCallSearch(search),
  component: ChatPage,
});

function ChatPage() {
  const search = Route.useSearch();
  useAssistantPage({});
  return (
    <AppShell fill>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mb-3 shrink-0">
          <h1 className="font-display text-3xl font-semibold tracking-tight">Chat</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Company channels and topics, plus private threads. One-to-one calls stay between two people. Group meetings show up when group video is on.
          </p>
        </div>
        <ShopChat focusCall={search.call} acceptCall={search.accept === 1} />
      </div>
    </AppShell>
  );
}
