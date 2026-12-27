import { useState, type ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";
import { MajorStepUp } from "@/components/major-step-up";
import type { MajorAction } from "@/lib/auth/mfa-methods-core";

/**
 * One confirm for a major delete, import, or restore.
 * The dialog sits on the viewport. It sizes to its content, and it is not inside another scroller.
 */
export function StepConfirm({
  title,
  label,
  action,
  scope,
  idPrefix,
  busy,
  blocked,
  confirmLabel,
  pendingLabel,
  danger,
  onCancel,
  onConfirm,
  children,
}: {
  title: string;
  label: string;
  action: MajorAction;
  scope: string;
  idPrefix: string;
  busy?: boolean;
  blocked?: boolean;
  confirmLabel: string;
  pendingLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: (grantId: string) => void;
  children?: ReactNode;
}) {
  const [grant, setGrant] = useState<string | null>(null);
  return (
    <Dialog label={label} onClose={onCancel}>
      <p className="font-semibold">{title}</p>
      {children}
      <MajorStepUp key={`${action}:${scope}`} action={action} scope={scope} onGrant={setGrant} idPrefix={idPrefix} />
      <div className="flex justify-end gap-2">
        <button type="button" className="h-9 rounded-sm border border-border bg-raised px-3 text-sm" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          disabled={grant === null || busy || blocked}
          className={
            danger
              ? "h-9 rounded-sm border border-danger/30 bg-danger/15 px-3 text-sm text-danger hover:bg-danger/25 disabled:opacity-40"
              : "h-9 rounded-sm border border-border bg-raised px-3 text-sm disabled:opacity-40"
          }
          onClick={() => {
            if (grant === null || busy || blocked) return;
            onConfirm(grant);
          }}
        >
          {busy ? pendingLabel || confirmLabel : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
