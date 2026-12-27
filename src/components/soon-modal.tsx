import { Button } from "@/components/ui/button";
import { PaneModal } from "@/components/ui/pane-frame";

export function SoonModal({
  title,
  blurb,
  onClose,
}: {
  title: string;
  blurb: string;
  onClose: () => void;
}) {
  return (
    <PaneModal
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="soon-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-muted">Not ready</p>
        <h2 id="soon-title" className="mt-1 font-display text-2xl font-semibold tracking-tight">
          {title}
        </h2>
        <p className="mt-3 text-sm leading-6 text-muted">{blurb}</p>
        <div className="mt-5 flex justify-end">
          <Button type="button" onClick={onClose}>
            Got it
          </Button>
        </div>
      </div>
    </PaneModal>
  );
}
