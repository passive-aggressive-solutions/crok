import type { ErrorComponentProps } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { CHUNK_STALE_MESSAGE, isChunkLoadError, needsManualReload } from "@/lib/chunk-reload";

const FALLBACK_MESSAGE = "An unexpected error occurred. Try reloading the page.";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return FALLBACK_MESSAGE;
}

export function AppErrorComponent({ error }: ErrorComponentProps) {
  const reload = needsManualReload(error);
  const stale = isChunkLoadError(error);
  return (
    <main
      className={
        "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
        "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
      }
    >
      <span className="text-[var(--color-danger,#D55E00)]" aria-hidden="true">
        <TriangleAlert className="size-10" strokeWidth={2} />
      </span>
      <h1 className="text-lg font-semibold">{reload ? "This page needs a reload" : "Something went wrong"}</h1>
      <p className="max-w-md text-sm break-words text-zinc-500 dark:text-zinc-400">
        {stale ? CHUNK_STALE_MESSAGE : errorMessage(error)}
      </p>
      {reload ? (
        <button
          type="button"
          className="mt-1 h-10 rounded-sm bg-zinc-900 px-4 text-sm font-medium text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900"
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
      ) : null}
    </main>
  );
}
