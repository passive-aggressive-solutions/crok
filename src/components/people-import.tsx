import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label, Select, Textarea } from "@/components/ui/input";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { commitOutlookImport, listOutlookImports, stageOutlookPeople, undoOutlookImport } from "@/lib/outlook-people-import";

type Action = "add" | "update" | "skip";

type Row = {
  rowNo: number;
  name: string;
  email: string;
  phone: string;
  title: string;
  department: string;
  company: string;
  work: string;
  action: Action;
  note: string;
  locked: boolean;
  matched: boolean;
};

function fileBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function choices(row: Row): Action[] {
  if (row.locked) return ["skip"];
  if (row.matched) return ["update", "skip"];
  return ["add", "skip"];
}

const ACTION_LABEL: Record<Action, string> = { add: "Add", update: "Update", skip: "Skip" };

/** Owner or admin. Outlook CSV, vCard, or a name and email paste. Personal addresses are not stored. */
export function PeopleImport({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [batchId, setBatchId] = useState<number | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [grant, setGrant] = useState<string | null>(null);
  const [undoGrant, setUndoGrant] = useState<string | null>(null);
  const [undoId, setUndoId] = useState<number | null>(null);
  const [report, setReport] = useState("");
  const [pending, setPending] = useState(false);
  const last = useQuery({
    queryKey: ["outlook-import-last"],
    queryFn: () => listOutlookImports(),
    enabled: open && canEdit,
  });

  async function stage(filename: string, bytes: Uint8Array) {
    if (pending) return;
    setPending(true);
    setReport("");
    try {
      const result = await stageOutlookPeople({ data: { filename, base64: fileBase64(bytes) } });
      setRaw("");
      setBatchId(result.batchId);
      setRows(result.rows);
      setOverwrite(false);
      setGrant(null);
    } catch (err) {
      setReport(err instanceof Error ? err.message : "Could not read that file.");
    } finally {
      setPending(false);
    }
  }

  async function commit() {
    if (batchId == null || grant === null || pending) return;
    setPending(true);
    setReport("");
    try {
      const result = await commitOutlookImport({
        data: {
          batchId,
          grantId: grant,
          overwrite,
          rows: rows.map((row) => ({ rowNo: row.rowNo, action: row.action })),
        },
      });
      const noted = majorCommitNote(
        grant,
        result.proof,
        `Added ${result.added}, updated ${result.updated}, skipped ${result.skipped}.`,
      );
      setReport(noted.text);
      if (noted.ok) {
        setUndoId(batchId);
        setBatchId(null);
        setRows([]);
        setGrant(null);
        setUndoGrant(null);
        void qc.invalidateQueries({ queryKey: ["employees"] });
        void qc.invalidateQueries({ queryKey: ["employee-people"] });
        void qc.invalidateQueries({ queryKey: ["org-chart"] });
        void qc.invalidateQueries({ queryKey: ["outlook-import-last"] });
      }
    } catch (err) {
      setReport(err instanceof Error ? err.message : "Could not import.");
    } finally {
      setPending(false);
    }
  }

  async function undo(id: number) {
    if (undoGrant === null || pending) return;
    setPending(true);
    setReport("");
    try {
      const result = await undoOutlookImport({ data: { batchId: id, grantId: undoGrant } });
      const noted = majorCommitNote(undoGrant, result.proof, `Removed ${result.removed}, restored ${result.restored}.`);
      setReport(noted.text);
      if (noted.ok) {
        setUndoId(null);
        setUndoGrant(null);
        void qc.invalidateQueries({ queryKey: ["employees"] });
        void qc.invalidateQueries({ queryKey: ["employee-people"] });
        void qc.invalidateQueries({ queryKey: ["org-chart"] });
        void qc.invalidateQueries({ queryKey: ["outlook-import-last"] });
      }
    } catch (err) {
      setReport(err instanceof Error ? err.message : "Could not undo.");
    } finally {
      setPending(false);
    }
  }

  if (!canEdit) return null;
  const undoTarget = undoId ?? last.data?.id ?? null;

  return (
    <div className="mt-4">
      <Button type="button" size="sm" variant="secondary" className="h-8" data-testid="people-outlook-open" onClick={() => setOpen(true)}>
        Import from Outlook
      </Button>
      {open ? (
        <Dialog
          label="Import from Outlook"
          onClose={() => {
            if (!pending) setOpen(false);
          }}
        >
          <p className="text-sm font-medium">Import from Outlook</p>
          <p className="text-xs text-muted">
            CSV or vCard, or paste a name and email list. New people join as Viewer. Personal addresses are not stored.
          </p>
          <label className="inline-flex h-8 w-fit cursor-pointer items-center rounded-sm border border-border bg-surface px-3 text-xs">
            {pending ? "Reading…" : "Choose file"}
            <input
              type="file"
              accept=".csv,.vcf,.vcard,text/csv,text/vcard"
              className="sr-only"
              data-testid="people-outlook-file"
              disabled={pending}
              onChange={(event) => {
                const next = event.target.files?.[0];
                event.target.value = "";
                if (!next) return;
                void next.arrayBuffer().then((buf) => stage(next.name, new Uint8Array(buf)));
              }}
            />
          </label>
          <div>
            <Label htmlFor="people-paste">Or paste</Label>
            <Textarea
              id="people-paste"
              className="mt-1"
              rows={3}
              value={raw}
              placeholder={"Riley Quinn <riley@example.test>"}
              onChange={(event) => setRaw(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-2"
              disabled={!raw.trim() || pending}
              onClick={() => void stage("paste.txt", new TextEncoder().encode(raw))}
            >
              Read paste
            </Button>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
            Overwrite existing values
          </label>
          {rows.length ? (
            <ul className="grid gap-2" data-testid="people-outlook-preview">
              {rows.map((row) => (
                <li key={row.rowNo} className="grid gap-1 border-t border-border pt-2" data-testid={`people-outlook-row-${row.rowNo}`}>
                  <span className="text-sm">{row.name || "No name"}</span>
                  <span className="text-xs text-muted">{[row.email, row.phone, row.title, row.work].filter(Boolean).join(" · ")}</span>
                  <Select
                    aria-label={`Action for ${row.name || row.email || "row"}`}
                    className="w-fit"
                    value={row.action}
                    disabled={row.locked || pending}
                    onChange={(event) => {
                      const action = event.target.value as Action;
                      setRows((current) => current.map((item) => (item.rowNo === row.rowNo ? { ...item, action } : item)));
                    }}
                  >
                    {choices(row).map((action) => (
                      <option key={action} value={action}>
                        {ACTION_LABEL[action]}
                      </option>
                    ))}
                  </Select>
                  <span className="text-xs text-muted">{row.note}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {batchId != null ? (
            <>
              <MajorStepUp key={batchId} action="people.outlook" scope={String(batchId)} onGrant={setGrant} idPrefix="people-outlook" />
              <Button type="button" size="sm" disabled={grant === null || pending || !rows.some((row) => row.action !== "skip")} onClick={() => void commit()}>
                {pending ? "Importing…" : "Import people"}
              </Button>
            </>
          ) : null}
          {undoTarget != null && batchId == null ? (
            <>
              <p className="text-xs text-muted">
                Last import
                {last.data && undoId == null ? `: added ${last.data.added}, updated ${last.data.updated}, skipped ${last.data.skipped}` : ""}.
              </p>
              <MajorStepUp key={`undo-${undoTarget}`} action="people.outlook-undo" scope={String(undoTarget)} onGrant={setUndoGrant} idPrefix="people-outlook-undo" />
              <Button type="button" size="sm" variant="secondary" disabled={undoGrant === null || pending} onClick={() => void undo(undoTarget)}>
                Undo import
              </Button>
            </>
          ) : null}
          {report ? (
            <p className="text-sm text-fg" role="status">
              {report}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}
