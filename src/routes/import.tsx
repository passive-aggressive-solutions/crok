import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { EstimatingWorkbookDesk } from "@/components/estimating-workbook-desk";
import { ImportConnections } from "@/components/import-connections";
import { SharedImportDesk } from "@/components/shared-import-desk";
import { myAccess } from "@/lib/access";

/** S-1010 Shop import. One step per screen. Owner and Admin on the server. */
export const Route = createFileRoute("/import")({
  component: ImportPage,
});

function ImportPage() {
  const [mode, setMode] = useState<"shop" | "live" | "estimating">("shop");
  const [openBatchId, setOpenBatchId] = useState<number | null>(null);
  const accessQ = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  if (accessQ.data?.isShowcase) {
    return (
      <AppShell>
        <section
          data-testid="showcase-import-blocked"
          className="mx-auto mt-16 max-w-md rounded-md border border-border bg-raised px-6 py-8 text-center"
        >
          <h1 className="text-base font-semibold text-fg">Imports unavailable in showcase mode</h1>
          <p className="mt-2 text-sm text-muted">
            Showcase mode is read-only. Data imports are disabled for guest sessions.
          </p>
        </section>
      </AppShell>
    );
  }
  return (
    <AppShell>
      {mode === "live" ? (
        <ImportConnections
          onFile={() => { setOpenBatchId(null); setMode("shop"); }}
          onPreview={(id) => { setOpenBatchId(id); setMode("shop"); }}
        />
      ) : mode === "estimating" ? (
        <EstimatingWorkbookDesk onShop={() => setMode("shop")} />
      ) : (
        <SharedImportDesk onLive={() => setMode("live")} onEstimating={() => setMode("estimating")} openBatchId={openBatchId} />
      )}
    </AppShell>
  );
}
