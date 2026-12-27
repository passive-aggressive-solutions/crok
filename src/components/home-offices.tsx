import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { OfficeSelect } from "@/components/shop-office-select";
import { Label } from "@/components/ui/input";
import { listHomeOffices, setEmployeeHomeOffice } from "@/lib/office-locations";
import { officeLabel, type OfficeLocation } from "@/lib/office-locations-core";

type Person = { id: number; name: string; email: string; homeOfficeId: number | null };

/**
 * Home office for each person in the shop. One dropdown, saved as soon as it
 * changes. Owner and Admin can change it. Everyone else can see it.
 */
export function HomeOffices() {
  const q = useQuery({ queryKey: ["home-offices"], queryFn: () => listHomeOffices() });
  const people = q.data?.people ?? [];
  const offices = q.data?.offices ?? [];
  const canEdit = Boolean(q.data?.canEdit);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" data-testid="home-offices">
      <p className="shrink-0 text-xs text-muted">
        {canEdit
          ? "The office a person works from. A new person starts at the main office."
          : "You can view home offices. An owner or admin can change them."}
      </p>
      {/* contain-paint: a long roster scrolls inside this list. Without it the
          extra rows leak onto the document (972px on a 900px screen). */}
      <ul className="mt-2 min-h-0 flex-1 contain-paint overflow-y-auto rounded-sm border border-border" data-testid="home-offices-list">
        {q.isPending ? <li className="px-2 py-2 text-sm text-muted">Loading…</li> : null}
        {!q.isPending && people.length === 0 ? (
          <li className="px-2 py-2 text-sm text-muted">No people on this shop yet.</li>
        ) : null}
        {people.map((person) => (
          <PersonHomeOffice key={person.id} person={person} offices={offices} canEdit={canEdit} />
        ))}
      </ul>
    </div>
  );
}

function PersonHomeOffice({
  person,
  offices,
  canEdit,
}: {
  person: Person;
  offices: OfficeLocation[];
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const [value, setValue] = useState<number | null>(person.homeOfficeId);
  const save = useAutoSave({
    value,
    saved: person.homeOfficeId,
    mode: "instant",
    enabled: canEdit,
    onSave: async (next) => {
      await setEmployeeHomeOffice({ data: { employeeId: person.id, officeId: next } });
      await qc.invalidateQueries({ queryKey: ["home-offices"] });
      await qc.invalidateQueries({ queryKey: ["employee-record"] });
    },
  });
  const chosen = offices.find((office) => office.id === value);
  const chosenLabel = chosen ? officeLabel(chosen) : "No office";
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1.5 last:border-b-0">
      <div className="min-w-0 w-full md:w-auto md:flex-1">
        <p className="truncate text-sm">{person.name}</p>
        <p className="truncate text-[11px] text-muted">{person.email || "\u00a0"}</p>
      </div>
      <div className="flex w-full min-w-0 flex-col gap-1 md:w-auto">
        <Label htmlFor={`home-office-${person.id}`} className="sr-only">
          Home office for {person.name}
        </Label>
        {/* A closed select cannot wrap. On a phone this line shows the whole name. */}
        <p className="break-words text-sm leading-snug md:hidden" data-testid={`home-office-name-${person.id}`}>
          {chosenLabel}
        </p>
        <OfficeSelect
          id={`home-office-${person.id}`}
          className="h-8 w-full text-xs md:w-44 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-h-11"
          value={value}
          offices={offices}
          disabled={!canEdit}
          onChange={setValue}
        />
      </div>
      {canEdit ? <SaveStatus status={save.status} onRetry={save.retry} /> : null}
    </li>
  );
}
