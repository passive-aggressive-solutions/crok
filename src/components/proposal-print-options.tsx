import { useEffect, useState } from "react";
import {
  PROPOSAL_PRINT_DEFAULTS,
  normalizeProposalPrintView,
  readProposalPrintView,
  writeProposalPrintView,
  type ProposalPrintView,
} from "@/lib/proposal-print-view";

/** Device print choice. Starts at the defaults so the server and the browser agree, then reads this device. */
export function useProposalPrintView() {
  const [view, setView] = useState<ProposalPrintView>(PROPOSAL_PRINT_DEFAULTS);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setView(readProposalPrintView(window.localStorage));
    setReady(true);
  }, []);
  function update(patch: Partial<ProposalPrintView>) {
    const next = normalizeProposalPrintView({ ...view, ...patch });
    setView(next);
    writeProposalPrintView(window.localStorage, next);
  }
  return { view, ready, update };
}

/**
 * Print boxes on Estimate Settings, in the Proposal card with Show part
 * numbers, Show notes, and Show signature lines. They change the printed
 * page only. They are not part of Save settings.
 */
export function ProposalPrintOptions() {
  const { view, ready, update } = useProposalPrintView();
  if (!ready) return null;
  return (
    <div className="mt-4 border-t border-border pt-4" data-testid="proposal-print-view">
      <p className="settings-note text-sm text-muted">
        Printed page on this device. Save settings does not store these, and the estimate total does
        not change.
      </p>
      <div className="settings-check-row mt-3">
        <PrintBox
          label="Hide all costs"
          checked={view.hideAllCosts}
          onChange={(hideAllCosts) => update({ hideAllCosts })}
        />
        <PrintBox
          label="Show overhead"
          checked={view.showOverhead}
          disabled={view.hideAllCosts}
          onChange={(showOverhead) => update({ showOverhead })}
        />
        <PrintBox
          label="Show profit"
          checked={view.showProfit}
          disabled={view.hideAllCosts}
          onChange={(showProfit) => update({ showProfit })}
        />
        <PrintBox
          label="Show tax"
          checked={view.showTax}
          disabled={view.hideAllCosts}
          onChange={(showTax) => update({ showTax })}
        />
      </div>
      <p className="settings-note mt-2 text-xs text-muted">
        {view.hideAllCosts
          ? "Qty, unit price, amount, section subtotals, and the totals block stay off the printed page."
          : "Subtotal and Proposal total always print. Overhead, profit, and tax follow the boxes above."}
      </p>
    </div>
  );
}

function PrintBox({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="size-6 shrink-0 accent-primary"
      />
      {label}
    </label>
  );
}
