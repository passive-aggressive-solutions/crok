import { useMemo } from "react";
import { MaterialSummaryPopout } from "@/components/material-summary-popout";
import { materialSlicerLines, materialSlicerSectionOrder } from "@/lib/material-slicer";
import { useScreen } from "@/lib/use-access";
import type { Job } from "@/lib/types";

/**
 * The Material Slicer tab. Selecting the tab opens this pop-out.
 * Closing it is the desk's job, so the person is not left on an empty tab.
 * Cost visibility is the same screen check the line list uses.
 */
export function MaterialSlicerTab({ job, onClose }: { job: Job; onClose: () => void }) {
  const { mode } = useScreen(120);
  const showCost = mode("COST") === "show";
  const lines = useMemo(() => materialSlicerLines(job), [job]);
  const sectionOrder = useMemo(() => materialSlicerSectionOrder(job), [job]);
  return (
    <MaterialSummaryPopout
      lines={lines}
      sectionOrder={sectionOrder}
      showCost={showCost}
      onClose={onClose}
    />
  );
}
