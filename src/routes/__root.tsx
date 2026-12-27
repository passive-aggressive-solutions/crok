import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { createRootRouteWithContext, HeadContent, retainSearchParams, Scripts } from "@tanstack/react-router";
import { SplitSessionSync } from "@/components/page-split";
import { rootSplitSearch } from "@/lib/page-split-core";
import { authEnabled } from "@/lib/auth/client";
import { AuthProvider } from "@/lib/auth/provider";
import { AssistantProvider } from "@/components/assistant-panel";
import { LinkCubbyHost } from "@/features/link-cubby/LinkCubbyHost";
import { EstimateQueryProvider } from "@/components/estimate-finder";
import { OfficeKeep } from "@/components/office-keep";
import { WindowsKeep } from "@/components/windows-keep";
import { loadDemoFlag, useDemoMode } from "@/lib/demo/runtime";
import { PreviewHostBridge } from "@/components/preview-host-bridge";
import { HeldOutlet } from "@/components/module-hold";
import { NavProgress } from "@/components/nav-progress";
import { warmModuleHold } from "@/lib/module-hold-query";
import { UnsavedChangesGuard } from "@/components/save/unsaved-guard";
import { themeBootScript } from "@/lib/theme";
import appCss from "../styles.css?url";
import jobDeskCss from "../job-desk.css?url";

const APP_NAME = "CROK";

const fetchSessionUser = createServerFn({ method: "GET" }).handler(async () => {
  const { getSessionUser } = await import("@/lib/auth/verify.server");
  const u = await getSessionUser();
  return u ? { id: u.id, email: u.email } : null;
});

export type RouterContext = { queryClient: QueryClient };

export const Route = createRootRouteWithContext<RouterContext>()({
  validateSearch: (search: Record<string, unknown>) => rootSplitSearch(search),
  search: {
    middlewares: [retainSearchParams(["split", "embed"])],
  },
  beforeLoad: async ({ context, location }) => {
    const [sessionUser, demo] = await Promise.all([fetchSessionUser(), loadDemoFlag()]);
    // Hold-and-swap: ask whether the module is open while the click is still
    // loading, so the old screen stays up until the new one has its answer.
    // Browser only; the server render never waits on it.
    if ((sessionUser || !authEnabled) && typeof window !== "undefined") {
      await warmModuleHold(context.queryClient, location.pathname);
    }
    return { sessionUser, demo };
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: APP_NAME },
      { name: "theme-color", content: "#0c0e11" },
      { name: "apple-mobile-web-app-title", content: APP_NAME },
      {
        name: "description",
        content: "CROK — Company Repository of Knowledge.",
      },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      { rel: "stylesheet", href: jobDeskCss },
      { rel: "manifest", href: "/crok.webmanifest" },
      { rel: "apple-touch-icon", href: "/crok-icon-192.png" },
    ],
  }),
  component: RootDocument,
});

function RootDocument() {
  const { queryClient } = Route.useRouteContext();
  const demo = useDemoMode();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: themeBootScript(),
          }}
        />
        <HeadContent />
      </head>
      <body>
        {demo && (
          <div
            role="status"
            className="sticky top-0 z-[100] bg-warn px-3 py-1 text-center text-xs font-medium text-black"
          >
            Demo - data resets nightly. Sample data only; mail, payments and integrations are off.
          </div>
        )}
        <PreviewHostBridge />
        <NavProgress />
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <LinkCubbyHost>
            <AssistantProvider>
            <EstimateQueryProvider>
              <UnsavedChangesGuard />
              <SplitSessionSync />
              <HeldOutlet />
              <OfficeKeep />
              <WindowsKeep />
            </EstimateQueryProvider>
            </AssistantProvider>
            </LinkCubbyHost>
          </AuthProvider>
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  );
}
