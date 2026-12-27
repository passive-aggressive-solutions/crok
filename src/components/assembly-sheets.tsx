import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { AssemblyDialog, AssemblyDialogAction } from "@/lib/assembly-dialog";

/** Export and import sheets. Close sits on the sheet, top right, and does not download or commit. */
export function AssemblySheets({
  which,
  downloadName,
  downloadCount,
  onChoose,
  onDownload,
  importPanel,
}: {
  which: AssemblyDialog;
  downloadName: string;
  downloadCount: number;
  onChoose: (action: AssemblyDialogAction) => void;
  onDownload: () => void;
  importPanel: ReactNode;
}) {
  return (
    <>
      <div className="ml-auto flex items-end gap-2" style={{ marginTop: "-2.6rem" }}>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-9"
          aria-expanded={which === "export"}
          onClick={() => onChoose(which === "export" ? "close" : "export")}
        >
          {which === "export" ? "Close export" : "Export"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-9"
          aria-expanded={which === "import"}
          onClick={() => onChoose(which === "import" ? "close" : "import")}
        >
          {which === "import" ? "Close import" : "Import"}
        </Button>
      </div>
      {which === "export" ? (
        <div className="basis-full min-w-full" data-testid="assembly-export-dialog" role="region" aria-label="Export assembly">
          <div className="mt-2 flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7"
              data-testid="assembly-export-close"
              onClick={() => onChoose("close")}
            >
              Close export
            </Button>
          </div>
          <div className="mt-2 rounded-lg border border-border bg-surface p-3">
            <p className="text-sm font-medium">Export this assembly</p>
            <p className="mt-2 text-xs text-muted">
              {`${downloadName} · ${downloadCount} ${downloadCount === 1 ? "part" : "parts"}. Download writes a CSV. Close export does not save the kit or download a file.`}
            </p>
            <div className="mt-3">
              <Button type="button" size="sm" data-testid="assembly-export-download" onClick={onDownload}>
                Download CSV
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {which === "import" ? (
        <div className="basis-full min-w-full" data-testid="assembly-import-dialog" role="region" aria-label="Import assemblies">
          <div className="mt-2 flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7"
              data-testid="assembly-import-close"
              onClick={() => onChoose("close")}
            >
              Close import
            </Button>
          </div>
          <div className="mt-2 max-h-[min(24rem,45vh)] space-y-2 overflow-auto">{importPanel}</div>
        </div>
      ) : null}
    </>
  );
}
