import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { StepUpButton } from "@/components/step-up-button";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { changeVaultStructure, listDrawingRegister, readVaultStructureFile } from "@/lib/engineering/api";
import { isEngineeringNotFound } from "@/lib/engineering/gate";
import { cn } from "@/lib/cn";

const TABS = [
  ["templates", "Templates"],
  ["numbers", "Numbers"],
  ["properties", "Properties"],
  ["states", "States"],
] as const;

type Tab = (typeof TABS)[number][0];

type Structure = {
  folders: { id: string; parentId: string | null; name: string; holdsDrawings: boolean }[];
  templates: { id: string; name: string; tree: string }[];
  scheme: { prefix: string; separator: string; width: number; nextSeq: string };
  properties: { id: string; name: string; valueType: string; required: boolean; pickList: string }[];
  states: { id: string; name: string; sort: number }[];
  moves: { fromId: string; toId: string; role: string }[];
};

function labelOf(folders: Structure["folders"], id: string): string {
  const names: string[] = [];
  let current = folders.find((folder) => folder.id === id);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    const parentId = current.parentId;
    current = parentId ? folders.find((folder) => folder.id === parentId) : undefined;
  }
  return names.join(" / ");
}

export function VaultStructurePanel() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("templates");
  const [note, setNote] = useState<string | null>(null);
  const structure = useQuery({ queryKey: ["vault-structure"], queryFn: () => readVaultStructureFile() });
  const data = structure.data && !isEngineeringNotFound(structure.data) ? (structure.data as Structure) : null;
  const refresh = async () => {
    setNote(null);
    await qc.invalidateQueries({ queryKey: ["vault-structure"] });
  };
  const change = useMutation({
    mutationFn: async (input: Change) => {
      const result = await changeVaultStructure({ data: input });
      if (isEngineeringNotFound(result)) throw new Error("Not found");
      return result;
    },
    onSuccess: () => void refresh(),
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not save."),
  });
  return (
    <div data-help="vault-structure" className="flex w-fit max-w-full flex-col gap-3">
      <div role="tablist" aria-label="Vault structure" className="flex gap-1">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={cn(
              "h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium",
              tab === id ? "border-border bg-surface text-fg" : "border-transparent text-muted",
            )}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {structure.isError ? <p className="text-sm text-danger">Could not load the vault structure.</p> : null}
      {data && tab === "templates" ? <Templates data={data} busy={change.isPending} onChange={(input) => change.mutate(input)} /> : null}
      {data && tab === "numbers" ? <Numbers scheme={data.scheme} onSave={(input) => change.mutate({ op: "scheme", ...input })} pending={change.isPending} /> : null}
      {data && tab === "properties" ? <Properties data={data} busy={change.isPending} onChange={(input) => change.mutate(input)} /> : null}
      {data && tab === "states" ? <States data={data} busy={change.isPending} onChange={(input) => change.mutate(input)} /> : null}
      {note ? <p className="text-sm text-danger">{note}</p> : null}
    </div>
  );
}

type Change =
  | { op: "scheme"; prefix: string; separator: string; width: number; nextSeq: number }
  | { op: "addTemplate"; name: string; tree: string }
  | { op: "removeTemplate"; templateId: string; grantId: string }
  | { op: "applyTemplate"; templateId: string; parentId: string | null }
  | { op: "addProperty"; name: string; valueType: "text" | "number" | "date" | "pick"; required: boolean; pickList: string }
  | { op: "removeProperty"; propertyId: string; grantId: string }
  | { op: "addState"; name: string }
  | { op: "removeState"; stateId: string; grantId: string }
  | { op: "moves"; moves: { fromId: string; toId: string; role: "edit" | "admin" }[] }
  | { op: "moveDrawing"; drawingId: string; stateId: string; grantId: string };

function Templates({ data, busy, onChange }: { data: Structure; busy: boolean; onChange: (input: Change) => void }) {
  const [parentId, setParentId] = useState("");
  return (
    <div className="flex w-fit flex-col gap-2">
      <ul className="flex flex-col gap-1 text-sm">
        {data.templates.map((row) => (
          <li key={row.id} className="flex w-fit items-center gap-2">
            <span>{row.name}</span>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => onChange({ op: "applyTemplate", templateId: row.id, parentId: parentId || null })}>
              Apply
            </Button>
          </li>
        ))}
      </ul>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Apply under
        <Select className="w-auto max-w-56" value={parentId} onChange={(event) => setParentId(event.target.value)}>
          <option value="">Vault root</option>
          {data.folders.map((row) => (
            <option key={row.id} value={row.id}>
              {labelOf(data.folders, row.id)}
            </option>
          ))}
        </Select>
      </label>
      {data.templates[0] ? (
        <StepUpButton
          label={`Remove ${data.templates[0].name}`}
          danger
          busy={busy}
          action="drawing.structure"
          scope={`template:${data.templates[0].id}`}
          idPrefix="template-remove"
          onGranted={(grantId) => onChange({ op: "removeTemplate", templateId: data.templates[0]!.id, grantId })}
        />
      ) : null}
    </div>
  );
}

function Numbers({
  scheme,
  onSave,
  pending,
}: {
  scheme: Structure["scheme"];
  onSave: (input: { prefix: string; separator: string; width: number; nextSeq: number }) => void;
  pending: boolean;
}) {
  const [prefix, setPrefix] = useState(scheme.prefix);
  const [separator, setSeparator] = useState(scheme.separator);
  const [width, setWidth] = useState(String(scheme.width));
  const [nextSeq, setNextSeq] = useState(scheme.nextSeq);
  const dirty = prefix !== scheme.prefix || separator !== scheme.separator || width !== String(scheme.width) || nextSeq !== scheme.nextSeq;
  return (
    <form
      className="flex w-fit flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ prefix, separator, width: Number(width), nextSeq: Number(nextSeq) });
      }}
    >
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Prefix
        <Input className="w-24" value={prefix} onChange={(event) => setPrefix(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Separator
        <Input className="w-16" value={separator} onChange={(event) => setSeparator(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Width
        <Input className="w-16" inputMode="numeric" value={width} onChange={(event) => setWidth(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Next
        <Input className="w-20" inputMode="numeric" value={nextSeq} onChange={(event) => setNextSeq(event.target.value)} />
      </label>
      <StickySaveBar
        home="local"
        dirty={dirty}
        pending={pending}
        onSave={() => onSave({ prefix, separator, width: Number(width), nextSeq: Number(nextSeq) })}
        onDiscard={() => {
          setPrefix(scheme.prefix);
          setSeparator(scheme.separator);
          setWidth(String(scheme.width));
          setNextSeq(scheme.nextSeq);
        }}
      />
    </form>
  );
}

function Properties({ data, busy, onChange }: { data: Structure; busy: boolean; onChange: (input: Change) => void }) {
  const [name, setName] = useState("");
  const [valueType, setValueType] = useState<"text" | "number" | "date" | "pick">("text");
  const [required, setRequired] = useState(false);
  const [pickList, setPickList] = useState("");
  return (
    <div className="flex w-fit flex-col gap-2">
      <ul className="flex flex-col gap-1 text-sm">
        {data.properties.map((row) => (
          <li key={row.id}>
            {row.name} · {row.valueType}
            {row.required ? " · required" : ""}
          </li>
        ))}
      </ul>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Name
        <Input className="w-40" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Type
        <Select className="w-auto max-w-32" value={valueType} onChange={(event) => setValueType(event.target.value as typeof valueType)}>
          <option value="text">Text</option>
          <option value="number">Number</option>
          <option value="date">Date</option>
          <option value="pick">Pick list</option>
        </Select>
      </label>
      {valueType === "pick" ? (
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Choices
          <Input className="w-56" value={pickList} onChange={(event) => setPickList(event.target.value)} />
        </label>
      ) : null}
      <label className="flex w-fit items-center gap-2 text-sm">
        <input type="checkbox" checked={required} onChange={(event) => setRequired(event.target.checked)} />
        Required
      </label>
      <Button
        type="button"
        size="sm"
        disabled={busy || name.trim() === ""}
        onClick={() => onChange({ op: "addProperty", name, valueType, required, pickList })}
      >
        Add property
      </Button>
      {data.properties[0] ? (
        <>
          <StepUpButton
            label={`Remove ${data.properties[0].name}`}
            danger
            busy={busy}
            action="drawing.structure"
            scope={`property:${data.properties[0].id}`}
            idPrefix="property-remove"
            onGranted={(grantId) => onChange({ op: "removeProperty", propertyId: data.properties[0]!.id, grantId })}
          />
        </>
      ) : null}
    </div>
  );
}

function States({ data, busy, onChange }: { data: Structure; busy: boolean; onChange: (input: Change) => void }) {
  const [name, setName] = useState("");
  const [moves, setMoves] = useState(data.moves);
  const [q, setQ] = useState("");
  const [drawingId, setDrawingId] = useState("");
  const [pickedLabel, setPickedLabel] = useState("");
  const [stateId, setStateId] = useState("");
  const found = useQuery({
    queryKey: ["vault-state-drawings", q],
    queryFn: () => listDrawingRegister({ data: { q } }),
    enabled: q.trim() !== "",
  });
  const drawings = q.trim() === "" || !(found.data && typeof found.data === "object" && "drawings" in found.data)
    ? []
    : found.data.drawings.slice(0, 8);
  return (
    <div className="flex w-fit flex-col gap-2">
      <ul className="flex flex-col gap-1 text-sm">
        {data.states.map((row) => (
          <li key={row.id}>{row.name}</li>
        ))}
      </ul>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        New state
        <Input className="w-36" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <Button type="button" size="sm" disabled={busy || name.trim() === ""} onClick={() => onChange({ op: "addState", name })}>
        Add state
      </Button>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Move a drawing
        <Input className="w-48" value={q} onChange={(event) => setQ(event.target.value)} />
      </label>
      <ul className="flex flex-col gap-1">
        {drawings.map((row) => (
          <li key={row.id}>
            <button
              type="button"
              className={cn("w-fit text-left text-sm", drawingId === row.id && "font-medium")}
              onClick={() => {
                setDrawingId(row.id);
                setPickedLabel(`${row.drawingNumber || "Drawing"}${row.title ? ` · ${row.title}` : ""} · ${row.status}`);
              }}
            >
              {row.drawingNumber || "Drawing"}
              {row.title ? ` · ${row.title}` : ""} · {row.status}
            </button>
          </li>
        ))}
      </ul>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        To state
        <Select className="w-auto max-w-40" value={stateId} onChange={(event) => setStateId(event.target.value)}>
          <option value="">Choose</option>
          {data.states.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </Select>
      </label>
      <StepUpButton
        label="Move to state"
        ready={Boolean(drawingId && stateId)}
        busy={busy}
        action="drawing.structure"
        scope={drawingId}
        idPrefix="drawing-state"
        onGranted={(grantId) => onChange({ op: "moveDrawing", drawingId, stateId, grantId })}
      />
      {pickedLabel ? <p className="w-fit text-xs text-muted">{pickedLabel}</p> : null}
      <ul className="flex flex-col gap-1">
        {moves.map((move, index) => (
          <li key={`${move.fromId}-${move.toId}-${move.role}-${index}`} className="flex w-fit items-center gap-2 text-xs">
            <span>
              {data.states.find((state) => state.id === move.fromId)?.name} to {data.states.find((state) => state.id === move.toId)?.name}
            </span>
            <Select
              className="w-auto max-w-28"
              value={move.role}
              onChange={(event) => setMoves(moves.map((row, i) => (i === index ? { ...row, role: event.target.value as "edit" | "admin" } : row)))}
            >
              <option value="edit">Edit</option>
              <option value="admin">Admin</option>
            </Select>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() => onChange({ op: "moves", moves: moves.map((move) => ({ fromId: move.fromId, toId: move.toId, role: move.role === "admin" ? "admin" : "edit" })) })}
      >
        Save moves
      </Button>
      {data.states.at(-1) ? (
        <>
          <StepUpButton
            label={`Remove ${data.states.at(-1)!.name}`}
            danger
            busy={busy}
            action="drawing.structure"
            scope={`state:${data.states.at(-1)!.id}`}
            idPrefix="state-remove"
            onGranted={(grantId) => onChange({ op: "removeState", stateId: data.states.at(-1)!.id, grantId })}
          />
        </>
      ) : null}
    </div>
  );
}
