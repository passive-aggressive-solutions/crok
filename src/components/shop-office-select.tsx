import { Select } from "@/components/ui/input";
import { officeLabel, type OfficeLocation } from "@/lib/office-locations-core";

/** Active offices, plus the one already chosen when it has been archived. */
export function officeChoices(offices: OfficeLocation[], current: number | null): OfficeLocation[] {
  return offices.filter((o) => o.active || o.id === current);
}

export function OfficeSelect({
  id,
  value,
  offices,
  disabled,
  onChange,
  allowEmpty = true,
  emptyLabel = "No office",
  className,
}: {
  id: string;
  value: number | null;
  offices: OfficeLocation[];
  disabled?: boolean;
  onChange: (id: number | null) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  className?: string;
}) {
  const choices = officeChoices(offices, value);
  return (
    <Select
      id={id}
      className={className}
      value={value == null ? "" : String(value)}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      {allowEmpty ? <option value="">{emptyLabel}</option> : null}
      {choices.map((office) => (
        <option key={office.id} value={office.id}>
          {officeLabel(office)}
        </option>
      ))}
    </Select>
  );
}
