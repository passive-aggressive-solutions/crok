import { createRouter } from "@tanstack/react-router";
import {
  clearChunkReload,
  currentBuildId,
  handleChunkPreloadError,
  readChunkReload,
  rememberChunkReload,
} from "@/lib/chunk-reload";
import { AppErrorComponent } from "@/lib/error-component";
import { NAV_ROUTER_OPTIONS } from "@/lib/module-hold-core";
import { makeQueryClient } from "@/lib/query-client";
import { routeTree } from "./routeTree.gen";

if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    // Office ticket failures and other app errors ride this event when a lazy
    // import rejects. Only a real missing chunk may reload, and only once
    // for this build. Swallowing the failure is reserved for that reload.
    let stored: string | null = null;
    let storageFailed = false;
    try {
      stored = readChunkReload(sessionStorage);
    } catch {
      storageFailed = true;
    }
    const action = handleChunkPreloadError({
      payload,
      stored,
      buildId: currentBuildId(),
      storageFailed,
    });
    if (!action.reload || action.remember == null) return;
    try {
      rememberChunkReload(sessionStorage, action.remember);
    } catch {
      return;
    }
    event.preventDefault();
    window.location.reload();
  });
}

export function getRouter() {
  const reduced =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const router = createRouter({
    routeTree,
    context: { queryClient: makeQueryClient() },
    ...NAV_ROUTER_OPTIONS,
    defaultErrorComponent: AppErrorComponent,
    defaultViewTransition: !reduced,
  });
  if (typeof window !== "undefined") {
    // A route that failed to load its chunk never resolves, so the guard stays
    // and the error screen can offer Reload. The next successful route clears
    // it, and the following deploy gets its own reload.
    router.subscribe("onResolved", () => {
      try {
        clearChunkReload(sessionStorage);
      } catch {
        /* private mode */
      }
    });
  }
  return router;
}
