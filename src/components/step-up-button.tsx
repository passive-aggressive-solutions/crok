import { useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { MajorStepUp } from "@/components/major-step-up";
import { Button } from "@/components/ui/button";
import type { MajorAction } from "@/lib/auth/mfa-methods-core";

/**
 * The action is clickable as soon as the change is valid.
 * The click opens a compact dialog, and a grant saves in the same flow.
 */
export function StepUpButton({
  label,
  action,
  scope,
  idPrefix,
  ready = true,
  busy = false,
  danger = false,
  className,
  onGranted,
}: {
  label: string;
  action: MajorAction;
  scope: string;
  idPrefix: string;
  ready?: boolean;
  busy?: boolean;
  danger?: boolean;
  className?: string;
  onGranted: (grantId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ran = useRef(false);
  return (
    <div className="flex w-fit flex-col gap-1">
      <Button
        type="button"
        size="sm"
        variant={danger ? "danger" : "secondary"}
        disabled={busy || !ready}
        data-testid={`${idPrefix}-submit`}
        className={className}
        onClick={() => {
          ran.current = false;
          setOpen(true);
        }}
      >
        {label}
      </Button>
      {open ? (
        <Dialog label={label} onClose={() => setOpen(false)}>
          <p className="font-semibold">{label}</p>
          <MajorStepUp
            action={action}
            scope={scope}
            idPrefix={idPrefix}
            onGrant={(grantId) => {
              if (grantId == null || ran.current) return;
              ran.current = true;
              setOpen(false);
              onGranted(grantId);
            }}
          />
        </Dialog>
      ) : null}
    </div>
  );
}
