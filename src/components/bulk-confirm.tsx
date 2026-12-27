import { useState, type ReactNode } from "react";
import { bulkConfirmView } from "@/lib/ui/bulk-confirm";

/**
 * Count, five names, and an optional rest list. The rest list is the only
 * scroller. `footer` is the step-up and the buttons, and it stays on screen.
 */
export function BulkConfirm({
  lines,
  verb = "Delete",
  detail,
  footer,
}: {
  lines: readonly string[];
  verb?: string;
  detail?: string;
  footer: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const view = bulkConfirmView(lines, verb);
  return (
    <div className="flex max-h-[calc(100dvh-2rem)] w-full max-w-sm flex-col overflow-hidden rounded-md border border-border-strong bg-surface text-sm shadow-2xl">
      <div className="shrink-0 px-4 pt-4">
        <p className="font-semibold" data-testid="bulk-confirm-title">
          {view.title}
        </p>
        {detail ? <p className="mt-1.5 text-xs text-muted">{detail}</p> : null}
        {view.preview.length ? (
          <ul className="mt-2 flex flex-col gap-0.5 text-xs" data-testid="delete-lines">
            {view.preview.map((name, index) => (
              <li key={`${name}-${index}`} className="truncate">
                {name}
              </li>
            ))}
          </ul>
        ) : null}
        {view.more.length ? (
          <button
            type="button"
            className="mt-1 text-xs text-muted underline"
            data-testid="bulk-confirm-more"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "Show fewer" : `and ${view.more.length} more`}
          </button>
        ) : null}
      </div>
      {open && view.more.length ? (
        <ul className="mt-1 min-h-0 flex-1 overflow-y-auto px-4 text-xs" data-testid="bulk-confirm-rest">
          {view.more.map((name, index) => (
            <li key={`${name}-${index}`} className="truncate py-0.5">
              {name}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="shrink-0 px-4 pb-4 pt-3" data-testid="bulk-confirm-footer">
        {footer}
      </div>
    </div>
  );
}
