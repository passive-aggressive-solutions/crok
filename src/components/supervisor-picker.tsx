import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Select } from "@/components/ui/input";
import { listSupervisors, setSupervisor } from "@/lib/approvals";
import {
  employeeIdKey,
  managerPickerOptions,
  supervisorSaveError,
  supervisorSelectValue,
} from "@/lib/supervisor-options";

type Person = {
  id: number;
  name: string;
  userId: string | null;
  active: boolean;
  role: string;
  isManager?: boolean;
};

const SUPERVISORS_KEY = ["supervisors"] as const;

function useSupervisors() {
  return useQuery({
    queryKey: SUPERVISORS_KEY,
    queryFn: () => listSupervisors(),
    staleTime: 30_000,
  });
}

/**
 * Who this person's requests go to. Blank: owners and admins approve. An active
 * manager with a login can be chosen. An active manager with no login is listed
 * and disabled. Nobody is their own manager.
 */
export function SupervisorPicker({
  emp,
  people,
  canEdit,
}: {
  emp: Person;
  people: Person[];
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const q = useSupervisors();
  const save = useMutation({
    mutationFn: (supervisorEmployeeId: number | null) =>
      setSupervisor({ data: { employeeId: emp.id, supervisorEmployeeId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SUPERVISORS_KEY }),
  });
  if (q.data && !q.data.ready) return <span className="text-xs text-muted">Not set up yet</span>;
  if (emp.role === "owner") return <span className="text-xs text-muted">—</span>;
  const current =
    q.data?.rows.find((r) => employeeIdKey(r.employeeId) === employeeIdKey(emp.id))
      ?.supervisorEmployeeId ?? null;
  // The saved manager has to stay in the options. A value with no matching option shows the first row.
  const options = managerPickerOptions(emp, people, current);
  const value = supervisorSelectValue(current);
  return (
    <div>
      <Select
        className="h-9"
        aria-label={`Manager for ${emp.name}`}
        aria-invalid={save.isError || undefined}
        value={value}
        disabled={!canEdit || save.isPending || q.isPending}
        onChange={(e) => {
          const next = e.target.value;
          if (next === value) return;
          save.mutate(next ? Number(next) : null);
        }}
      >
        <option value="">Owner / admin</option>
        {options.map((option) => (
          <option key={option.id} value={option.id} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </Select>
      {save.isError ? (
        <p role="alert" className="mt-1 text-xs text-danger">
          {supervisorSaveError(save.error)}
        </p>
      ) : null}
    </div>
  );
}
