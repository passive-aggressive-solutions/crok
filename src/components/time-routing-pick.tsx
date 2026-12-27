import { useQuery } from "@tanstack/react-query";
import { Label, Select } from "@/components/ui/input";
import { listJobRoutingStepsFile } from "@/lib/manufacturing/api";
import { isModuleNotFound } from "@/lib/module-gate";

/**
 * Optional work-order step. It renders only when Manufacture is open and the job has steps.
 * It is not part of the start gate.
 */
export function TimeRoutingPick({
  fieldJobId,
  value,
  onChange,
}: {
  fieldJobId: number | null;
  value: string;
  onChange: (value: string) => void;
}) {
  const steps = useQuery({
    queryKey: ["time-routing", fieldJobId],
    queryFn: () => listJobRoutingStepsFile({ data: { fieldJobId: fieldJobId! } }),
    enabled: fieldJobId != null && fieldJobId > 0,
  });
  if (fieldJobId == null || !steps.data || isModuleNotFound(steps.data) || !steps.data.steps.length) return null;
  return (
    <div className="w-fit shrink-0" data-testid="time-routing-step">
      <Label className="w-fit">
        Work order step
        <Select className="w-fit max-w-full" value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">None</option>
          {steps.data.steps.map((step) => (
            <option key={step.id} value={`${step.workOrderId}:${step.id}`}>{step.label}</option>
          ))}
        </Select>
      </Label>
    </div>
  );
}
