import type { ReactNode } from "react";

/**
 * Marks a target for crok walkthrough steps (rendered as data-help). Purely an
 * anchor: no outline, pulse or label. Guidance lives in the kettle helper.
 */
export function HelpAnchor({ help, className, children }: { help?: string; className?: string; children: ReactNode }) {
  return (
    <div className={className ? `min-w-0 ${className}` : "min-w-0"} data-help={help}>
      {children}
    </div>
  );
}
