import type { Audience, RosterPerson } from "@/lib/audience";
import { Label, Select } from "@/components/ui/input";

export function AudienceFields({
  roster,
  audience,
  role,
  department,
  people,
  onAudience,
  onRole,
  onDepartment,
  onPeople,
}: {
  roster: RosterPerson[];
  audience: Audience;
  role: string;
  department: string;
  people: string[];
  onAudience: (audience: Audience) => void;
  onRole: (role: string) => void;
  onDepartment: (department: string) => void;
  onPeople: (people: string[]) => void;
}) {
  const roles = [...new Set(roster.map((p) => p.role).filter(Boolean))].sort();
  const departments = [...new Set(roster.map((p) => p.department).filter(Boolean))].sort();
  return (
    <div className="grid gap-2">
      <Label>
        Audience
        <Select className="mt-1" value={audience} onChange={(e) => onAudience(e.target.value as Audience)}>
          <option value="all">All employees</option>
          <option value="role">A role</option>
          <option value="department">A department</option>
          <option value="people">Chosen people</option>
        </Select>
      </Label>
      {audience === "role" ? (
        <Label>
          Role
          <Select className="mt-1" value={role} onChange={(e) => onRole(e.target.value)}>
            <option value="">Pick a role</option>
            {roles.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
        </Label>
      ) : null}
      {audience === "department" ? (
        <Label>
          Department
          <Select className="mt-1" value={department} onChange={(e) => onDepartment(e.target.value)}>
            <option value="">Pick a department</option>
            {departments.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
        </Label>
      ) : null}
      {audience === "people" ? (
        <fieldset className="max-h-36 overflow-y-auto rounded-sm border border-border p-2">
          <legend className="px-1 text-xs text-muted">People</legend>
          {roster.map((person) => (
            <label key={person.userId} className="flex min-h-8 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={people.includes(person.userId)}
                onChange={(e) =>
                  onPeople(e.target.checked ? [...people, person.userId] : people.filter((id) => id !== person.userId))
                }
              />
              {person.name}
            </label>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}
