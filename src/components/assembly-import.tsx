import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AssemblySheets } from "@/components/assembly-sheets";
import { SheetImport } from "@/components/sheet-import";
import { StepConfirm } from "@/components/step-confirm";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { commitAssemblyImport, previewAssemblyImport } from "@/lib/assembly-import";
import { assemblyImportScope } from "@/lib/import-step-scope";
import {
  assemblyDialogAfter,
  assemblyDialogFromKey,
  type AssemblyDialog,
  type AssemblyDialogAction,
} from "@/lib/assembly-dialog";
import { BOM_PRESET_LIST, bomSheetMap, type BomPresetId } from "@/lib/bom-presets";
import { ASM_FIELDS, cell, parseQty } from "@/lib/parse-sheet";

export function AssemblyImport({
  catalogs,
  onDone,
  onDownload,
  downloadName,
  downloadCount,
}: {
  catalogs: string[];
  onDone: () => void;
  onDownload: () => void;
  downloadName: string;
  downloadCount: number;
}) {
  const [which, setWhich] = useState<AssemblyDialog>(null);
  const [report, setReport] = useState<string | null>(null);
  const [ask, setAsk] = useState<{
    filename: string;
    map: Record<string, number>;
    rows: string[][];
    preset?: string;
    scope: string;
    kits: number;
  } | null>(null);
  const whichRef = useRef(which);
  whichRef.current = which;

  function choose(action: AssemblyDialogAction) {
    setWhich((cur) => assemblyDialogAfter(cur, action));
    setReport(null);
  }

  useEffect(() => {
    if (!which) return;
    function onKey(e: KeyboardEvent) {
      if (assemblyDialogFromKey(e.key) !== "close") return;
      e.preventDefault();
      setWhich(null);
      setReport(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [which]);

  const run = useMutation({
    mutationFn: async (payload: { filename: string; map: Record<string, number>; rows: string[][]; preset?: string; grantId: string; kits: number }) => {
      const mapped = payload.rows.map((row) => ({
        assemblyName: cell(row, payload.map.assemblyName),
        componentPn: cell(row, payload.map.componentPn),
        qty: parseQty(cell(row, payload.map.qty)) ?? 0,
        notes: cell(row, payload.map.notes),
        catalog: cell(row, payload.map.catalog),
      }));
      const format = payload.preset === "stack" || payload.preset === "planswift" || payload.preset === "bluebeam" || payload.preset === "fishbowl" || payload.preset === "katana" ? payload.preset : "crok";
      const saved = await commitAssemblyImport({
        data: {
          rows: mapped,
          catalogs: catalogs.filter((c) => c && c !== "All"),
          sourceFormat: format,
          grantId: payload.grantId,
        },
      });
      return { saved, filename: payload.filename, kits: payload.kits, grantId: payload.grantId };
    },
    onSuccess: (res) => {
      const noted = majorCommitNote(res.grantId, res.saved.proof, `${res.filename}: ${res.saved.made} new assemblies from existing parts.`);
      onDone();
      if (whichRef.current === "import") setReport(noted.text);
    },
    onError: (err) => setReport(err instanceof Error ? err.message : "Import failed"),
  });

  async function prepare(payload: { filename: string; map: Record<string, number>; rows: string[][]; preset?: string }) {
    const mapped = payload.rows.map((row) => ({
      assemblyName: cell(row, payload.map.assemblyName),
      componentPn: cell(row, payload.map.componentPn),
      qty: parseQty(cell(row, payload.map.qty)) ?? 0,
      notes: cell(row, payload.map.notes),
      catalog: cell(row, payload.map.catalog),
    }));
    const check = await previewAssemblyImport({ data: { rows: mapped } });
    if (!check.ok) {
      setReport(check.issues[0] || "Missing parts or a bad qty.");
      return;
    }
    const format = payload.preset === "stack" || payload.preset === "planswift" || payload.preset === "bluebeam" || payload.preset === "fishbowl" || payload.preset === "katana" ? payload.preset : "crok";
    const scope = await assemblyImportScope({
      rows: mapped,
      catalogs: catalogs.filter((c) => c && c !== "All"),
      sourceFormat: format,
    });
    setReport(null);
    setAsk({ ...payload, scope, kits: check.kitCount });
  }

  return (
    <>
    <AssemblySheets
      which={which}
      downloadName={downloadName}
      downloadCount={downloadCount}
      onChoose={choose}
      onDownload={onDownload}
      importPanel={
        <>
          <SheetImport
            title="Build assemblies from existing parts"
            fields={ASM_FIELDS}
            presets={BOM_PRESET_LIST}
            mapWith={(headers, id) => bomSheetMap(id as BomPresetId, headers)}
            commitLabel="Create assemblies"
            busy={run.isPending}
            onCommit={(p) => void prepare(p)}
          />
          {report ? <p className="text-xs text-muted">{report}</p> : null}
        </>
      }
    />
    {ask ? (
      <StepConfirm
        title={`Create assemblies from ${ask.filename}?`}
        label="Confirm assembly import"
        action="assembly.import"
        scope={ask.scope}
        idPrefix="assembly-import"
        busy={run.isPending}
        confirmLabel="Create assemblies"
        pendingLabel="Creating…"
        onCancel={() => setAsk(null)}
        onConfirm={(grantId) => {
          const pending = ask;
          setAsk(null);
          run.mutate({ ...pending, grantId });
        }}
      >
        <p className="text-xs text-muted">{ask.kits} assemblies. Upload and the preview stay open. This step writes them.</p>
      </StepConfirm>
    ) : null}
    </>
  );
}
