import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { dialogHost } from "@/lib/ui/pane-frame";
import { createPortal } from "react-dom";
import { helpBlocks, helpDocTitle, type HelpBlock } from "@/lib/help/help-markdown";
import { BUNDLED_HELP_DOCS } from "@/lib/help/product-doc-text";

const WALKTHROUGH = "estimate-builder-walkthrough.md";

/** ? on the Builder tab. Opens the estimate builder walkthrough. */
export function BuilderWalkthroughHelp() {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const markdown = BUNDLED_HELP_DOCS[WALKTHROUGH] ?? "";
  const blocks = helpBlocks(markdown);
  const title = helpDocTitle(WALKTHROUGH, markdown);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm border border-border bg-surface text-xs text-muted hover:text-fg"
        aria-label="Help"
        title="Help"
        data-testid="builder-help"
        onClick={() => setOpen(true)}
      >
        ?
      </button>
      {open
        ? createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="presentation"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            data-testid="builder-walkthrough"
            className="flex max-h-[min(70dvh,32rem)] w-full max-w-lg flex-col rounded-xl border border-border bg-surface text-fg shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
              <h2 id={titleId} className="text-sm font-semibold">
                {title}
              </h2>
              <button
                ref={closeRef}
                type="button"
                className="h-8 shrink-0 rounded-sm px-2 text-xs text-muted hover:text-fg"
                onClick={() => setOpen(false)}
              >
                Close
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
              {blocks.length ? <HelpBody blocks={blocks} /> : <p className="text-sm text-muted">This help page is empty.</p>}
            </div>
          </div>
        </div>,
        dialogHost() ?? document.body,
      )
        : null}
    </>
  );
}

function HelpBody({ blocks }: { blocks: HelpBlock[] }) {
  const body = blocks[0]?.kind === "h1" ? blocks.slice(1) : blocks;
  return (
    <div className="space-y-2 text-sm leading-5">
      {body.map((block, index) => (
        <HelpBlockView key={index} block={block} />
      ))}
    </div>
  );
}

function HelpBlockView({ block }: { block: HelpBlock }) {
  if (block.kind === "h1" || block.kind === "h2") {
    return <h3 className="pt-1 text-sm font-semibold">{inline(block.text)}</h3>;
  }
  if (block.kind === "ul") {
    return (
      <ul className="list-disc space-y-1 pl-5">
        {block.items.map((item, index) => (
          <li key={index}>{inline(item)}</li>
        ))}
      </ul>
    );
  }
  return <p>{inline(block.text)}</p>;
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}
