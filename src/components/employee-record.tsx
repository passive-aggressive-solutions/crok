import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OfficeSelect } from "@/components/shop-office-select";
import { Input, Label } from "@/components/ui/input";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { cn } from "@/lib/cn";
import { getEmployeeRecord, listEmployeePeople, saveEmployeeRecord } from "@/lib/employee-record";
import { FIELD_WIDTH, type FieldWidth } from "@/lib/people-desk";
import type { OfficeLocation } from "@/lib/office-locations-core";

const RECORD_FIELDS: { key: string; label: string; width: FieldWidth }[] = [
  { key: "employeeNo", label: "Employee number", width: "narrow" },
  { key: "preferredName", label: "Preferred name", width: "medium" },
  { key: "phone", label: "Phone", width: "narrow" },
  { key: "title", label: "Title", width: "medium" },
  { key: "department", label: "Department", width: "medium" },
  { key: "hireDate", label: "Hire date", width: "narrow" },
  { key: "ptoHours", label: "PTO hours", width: "narrow" },
  { key: "manager", label: "Manager", width: "medium" },
  { key: "address", label: "Work address", width: "wide" },
  { key: "city", label: "Work city", width: "medium" },
  { key: "state", label: "Work state", width: "narrow" },
  { key: "postal", label: "Work postal", width: "narrow" },
  { key: "country", label: "Work country", width: "narrow" },
  { key: "emergencyName", label: "Emergency name", width: "medium" },
  { key: "emergencyPhone", label: "Emergency phone", width: "narrow" },
];

export function EmployeeRecord() {
  const qc = useQueryClient();
  const people = useQuery({ queryKey: ["employee-people"], queryFn: () => listEmployeePeople() as Promise<{ id: number; name: string; email: string }[]> });
  const [picked, setPicked] = useState<number | null>(null);
  const id = picked ?? people.data?.[0]?.id ?? 0;
  const q = useQuery({
    queryKey: ["employee-record", id],
    queryFn: () => getEmployeeRecord({ data: { employeeId: id } }),
    enabled: id > 0,
  });
  const rec = (q.data?.record ?? {}) as Record<string, string | boolean>;
  const offices = (q.data?.offices ?? []) as OfficeLocation[];
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [forId, setForId] = useState(0);
  if (id !== forId) {
    setForId(id);
    setForm(null);
  }
  const baseline: Record<string, string> = {
    employeeNo: String(rec.employee_no ?? ""),
    preferredName: String(rec.preferred_name ?? ""),
    phone: String(rec.phone ?? ""),
    title: String(rec.title ?? ""),
    department: String(rec.department ?? ""),
    hireDate: String(rec.hire_date ?? ""),
    status: String(rec.status ?? "active"),
    address: String(rec.address ?? ""),
    city: String(rec.city ?? ""),
    state: String(rec.state ?? ""),
    postal: String(rec.postal ?? ""),
    country: String(rec.country ?? ""),
    homeOffice: q.data?.homeOfficeId == null ? "" : String(q.data.homeOfficeId),
    emergencyName: String(rec.emergency_name ?? ""),
    emergencyPhone: String(rec.emergency_phone ?? ""),
    manager: String(rec.manager ?? ""),
    exempt: rec.exempt ? "yes" : "no",
    ptoHours: String(q.data?.ptoHours ?? 0),
  };
  const values = form ?? baseline;
  const dirty = form !== null && JSON.stringify(form) !== JSON.stringify(baseline);
  const save = useMutation({
    mutationFn: saveEmployeeRecord,
    onSuccess: () => {
      setForm(null);
      void qc.invalidateQueries({ queryKey: ["employee-record", id] });
    },
  });
  function set(key: string, value: string) {
    setForm({ ...values, [key]: value });
  }
  return (
    <div className="grid min-h-0 flex-1 grid-rows-[8.5rem_minmax(0,1fr)] gap-3 lg:grid-cols-[16rem_minmax(0,1fr)] lg:grid-rows-1">
      <ul className="min-h-0 overflow-y-auto rounded-sm border border-border">
        {(people.data ?? []).map((person) => (
          <li key={person.id}>
            <button type="button" onClick={() => setPicked(person.id)} className={cn("w-full border-b border-border px-2 py-1.5 text-left text-sm", person.id === id && "bg-raised")}>
              <span className="block">{person.name}</span>
              <span className="block text-xs text-muted">{person.email}</span>
            </button>
          </li>
        ))}
      </ul>
      <section className="flex min-h-0 flex-col overflow-hidden rounded-sm border border-border">
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <p className="text-[11px] uppercase tracking-wide text-muted">Record</p>
        <p className="mt-1 text-sm">{q.data?.person?.name || "Pick a person"} · {q.data?.person?.email || ""}</p>
        <div className="mt-3 grid grid-cols-1 items-end gap-3 sm:grid-cols-12">
          {RECORD_FIELDS.map((field) => (
            <div key={field.key} className={FIELD_WIDTH[field.width]}>
              <Label htmlFor={field.key}>{field.label}</Label>
              <Input
                id={field.key}
                className="mt-1 w-full"
                inputMode={field.key === "ptoHours" ? "decimal" : undefined}
                value={values[field.key] || ""}
                onChange={(e) => set(field.key, e.target.value)}
              />
            </div>
          ))}
          <p className="text-xs text-muted sm:col-span-12">Work address only. Personal addresses are not stored. Home office is a company office.</p>
          <div className={FIELD_WIDTH.medium}>
            <Label htmlFor="homeOffice">Home office</Label>
            <OfficeSelect
              id="homeOffice"
              className="mt-1 w-full"
              value={values.homeOffice ? Number(values.homeOffice) : null}
              offices={offices}
              onChange={(officeId) => set("homeOffice", officeId == null ? "" : String(officeId))}
            />
          </div>
          <label className={cn(FIELD_WIDTH.medium, "flex items-center gap-2 pb-2 text-sm")}>
            <input type="checkbox" checked={values.exempt === "yes"} onChange={(e) => set("exempt", e.target.checked ? "yes" : "no")} />
            Exempt. Yes pays 1.0x over 40. No pays 1.5x.
          </label>
        </div>
        </div>
        <StickySaveBar
          edge="bottom"
          className="px-3"
          dirty={dirty}
          pending={save.isPending}
          valid={Boolean(id)}
          saveLabel="Save employee record"
          error={save.isError ? (save.error instanceof Error ? save.error.message : "Could not save") : null}
          onSave={() => {
            const { homeOffice, ptoHours, ...rest } = values;
            const hours = Number(ptoHours);
            if (!Number.isFinite(hours) || hours < 0 || hours > 10000) return;
            save.mutate({
              data: {
                employeeId: id,
                ...rest,
                exempt: rest.exempt === "yes",
                homeOfficeId: homeOffice ? Number(homeOffice) : null,
                ptoHours: Math.round(hours * 100) / 100,
              },
            });
          }}
          onDiscard={() => setForm(null)}
        />
      </section>
    </div>
  );
}
