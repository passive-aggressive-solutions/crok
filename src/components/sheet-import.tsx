import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label, Select } from "@/components/ui/input";
import {
  guessMap,
  parseWorkbook,
  type MapField,
  type SheetTable,
} from "@/lib/parse-sheet";

export function SheetImport({
  title,
  fields,
  catalogs,
  requireCatalog,
  catalogValue,
  onCatalog,
  commitLabel,
  busy,
  presets,
  mapWith,
  onCommit,
}: {
  title: string;
  fields: MapField[];
  catalogs?: string[];
  requireCatalog?: boolean;
  catalogValue?: string;
  onCatalog?: (v: string) => void;
  commitLabel: string;
  busy?: boolean;
  presets?: { id: string; label: string }[];
  mapWith?: (headers: string[], preset: string) => Record<string, number>;
  onCommit: (payload: {
    filename: string;
    headers: string[];
    map: Record<string, number>;
    rows: string[][];
    catalog: string;
    preset?: string;
  }) => void | Promise<void>;
}) {
  const [sheet, setSheet] = useState<SheetTable | null>(null);
  const [map, setMap] = useState<Record<string, number>>({});
  const [preset, setPreset] = useState(presets?.[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);

  function columnsFor(headers: string[], id: string) {
    return mapWith ? mapWith(headers, id) : guessMap(headers, fields);
  }

  const missing = useMemo(() => {
    return fields.filter((f) => f.required && (map[f.id] == null || map[f.id] < 0));
  }, [fields, map]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      const table = await parseWorkbook(file);
      if (table.rows.length > 8000) throw new Error("Cap is 8,000 rows.");
      setSheet(table);
      setMap(columnsFor(table.headers, preset));
    } catch (err) {
      setSheet(null);
      setError(err instanceof Error ? err.message : "Could not read that file.");
    }
  }

  const preview = sheet?.rows.slice(0, 8) ?? [];

  return (
    <div className="rounded-lg border border-border bg-surface p-3">
      <p className="text-sm font-medium">{title}</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        {requireCatalog ? (
          <div className="min-w-[10rem]">
            <Label className="text-[10px]">Catalog</Label>
            <Select
              className="mt-0.5 h-8 text-xs"
              value={catalogValue || ""}
              onChange={(e) => onCatalog?.(e.target.value)}
            >
              <option value="">Pick a catalog</option>
              {(catalogs ?? []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {presets?.length ? (
          <div className="min-w-[10rem]">
            <Label className="text-[10px]">Preset</Label>
            <Select
              className="mt-0.5 h-8 text-xs"
              value={preset}
              onChange={(e) => {
                const id = e.target.value;
                setPreset(id);
                if (sheet) setMap(columnsFor(sheet.headers, id));
              }}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </Select>
          </div>
        ) : null}
        <div>
          <Label className="text-[10px]">CSV or Excel</Label>
          <input
            type="file"
            accept=".csv,.txt,.xlsx,.xls"
            className="mt-0.5 block w-full text-xs text-fg file:mr-2 file:h-8 file:rounded-sm file:border-0 file:bg-raised file:px-2"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </div>
      </div>
      {error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}
      {sheet ? (
        <>
          <p className="mt-3 text-xs text-muted">
            {sheet.filename} · {sheet.rows.length} row{sheet.rows.length === 1 ? "" : "s"} · map the
            headers into CROK
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {fields.map((f) => (
              <div key={f.id}>
                <Label className="text-[10px]">
                  {f.label}
                  {f.required ? " *" : ""}
                </Label>
                <Select
                  className="mt-0.5 h-8 text-xs"
                  value={map[f.id] == null ? "" : String(map[f.id])}
                  onChange={(e) =>
                    setMap((cur) => {
                      const next = { ...cur };
                      if (e.target.value === "") delete next[f.id];
                      else next[f.id] = Number(e.target.value);
                      return next;
                    })
                  }
                >
                  <option value="">— skip —</option>
                  {sheet.headers.map((h, i) => (
                    <option key={`${h}-${i}`} value={i}>
                      {h}
                    </option>
                  ))}
                </Select>
              </div>
            ))}
          </div>
          {missing.length ? (
            <p className="mt-2 text-xs text-danger">
              Map required columns: {missing.map((f) => f.label).join(", ")}.
            </p>
          ) : null}
          <div className="mt-3 overflow-x-auto rounded-sm border border-border">
            <table className="w-full min-w-[32rem] border-collapse text-xs">
              <thead>
                <tr className="border-b border-border bg-raised text-left text-[10px] uppercase tracking-wide text-muted">
                  {sheet.headers.map((h, i) => (
                    <th key={`${h}-${i}`} className="px-2 py-1 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.map((row, ri) => (
                  <tr key={ri} className="border-b border-border">
                    {sheet.headers.map((_, ci) => (
                      <td key={ci} className="max-w-[10rem] truncate px-2 py-1">
                        {row[ci] || "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3">
            <Button
              type="button"
              size="sm"
              disabled={
                busy ||
                missing.length > 0 ||
                (requireCatalog && !catalogValue) ||
                !sheet.rows.length
              }
              onClick={() => {
                if (!sheet) return;
                if (requireCatalog && !catalogValue) {
                  setError("Pick an existing catalog before import.");
                  return;
                }
                void onCommit({
                  filename: sheet.filename,
                  headers: sheet.headers,
                  map,
                  rows: sheet.rows,
                  catalog: catalogValue || "",
                  preset: preset || undefined,
                });
              }}
            >
              {busy ? "Working…" : commitLabel}
            </Button>
          </div>
        </>
      ) : (
        <p className="mt-2 text-xs text-muted">
          Headers should look like part number, description, UOM, cost. We show a preview so you can
          map each column.
        </p>
      )}
    </div>
  );
}
