import { useRef } from "react";
import { Button } from "@/components/ui/button";

/**
 * One control. The button says Upload. Choosing a file starts the scan and the save.
 * The native "Browse…" label stays off screen.
 */
export function FileUploadPick({
  label = "Upload",
  pending = false,
  pendingLabel = "Scanning…",
  accept,
  multiple = false,
  disabled = false,
  status,
  onPick,
}: {
  label?: string;
  pending?: boolean;
  pendingLabel?: string;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  status?: string | null;
  onPick: (files: File[]) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <input
        ref={ref}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled || pending}
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) onPick(files);
        }}
      />
      <Button type="button" size="sm" disabled={disabled || pending} onClick={() => ref.current?.click()}>
        {pending ? pendingLabel : label}
      </Button>
      {pending ? (
        <span
          className="inline-block h-1.5 w-24 overflow-hidden rounded-full bg-border"
          role="progressbar"
          aria-label={pendingLabel}
        >
          <span className="block h-full w-1/2 animate-pulse bg-primary" />
        </span>
      ) : status ? (
        <span className="text-xs text-ok" role="status">
          {status}
        </span>
      ) : null}
    </span>
  );
}
