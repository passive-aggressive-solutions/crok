import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { Button } from "@/components/ui/button";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { directoryImportScope } from "@/lib/directory-import-scope";
import { importDirectory } from "@/lib/directory-import";

function fileBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** Owner or Admin. CSV and LDIF become CROK people. The file is scanned and not kept. */
export function DirectoryImport() {
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [scope, setScope] = useState("");
  const [grant, setGrant] = useState<string | null>(null);
  const [report, setReport] = useState("");
  const [pending, setPending] = useState(false);

  async function onFile(next: File | undefined) {
    if (!next || pending) return;
    const bytes = new Uint8Array(await next.arrayBuffer());
    setFile({ name: next.name, bytes });
    setScope(await directoryImportScope(bytes));
    setGrant(null);
    setReport("");
  }

  async function commit() {
    if (!file || grant === null || pending) return;
    setPending(true);
    setReport("");
    try {
      const result = await importDirectory({
        data: { filename: file.name, base64: fileBase64(file.bytes), grantId: grant },
      });
      const noted = majorCommitNote(
        grant,
        result.proof,
        `Added ${result.added}, updated ${result.updated}, skipped ${result.skipped}.`,
      );
      setReport(noted.text);
      if (noted.ok) {
        setFile(null);
        setScope("");
        setGrant(null);
      }
    } catch (err) {
      setReport(err instanceof Error ? err.message : "Could not import that file.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="px-3 py-3 sm:px-4">
      <p className="max-w-xl text-sm text-muted">
        CSV or LDIF. New people join this shop as viewers unless the file names another role.
        They set a password on first visit. Password columns in the file are ignored.
        Nothing is saved until you confirm and import.
      </p>
      <label className="mt-3 inline-flex h-8 cursor-pointer items-center rounded-sm border border-border bg-surface px-3 text-xs">
        {pending ? "Importing…" : "Choose file"}
        <input
          type="file"
          accept=".csv,.ldif,.ldi,text/csv"
          className="sr-only"
          data-testid="directory-file"
          disabled={pending}
          onChange={(e) => {
            const next = e.target.files?.[0];
            e.target.value = "";
            void onFile(next);
          }}
        />
      </label>
      {file && scope ? (
        <div className="mt-3 grid max-w-xl gap-2">
          <p className="text-sm text-fg">{file.name}</p>
          <MajorStepUp key={scope} action="directory.import" scope={scope} onGrant={setGrant} idPrefix="directory-import" />
          <Button type="button" size="sm" disabled={grant === null || pending} onClick={() => void commit()}>
            {pending ? "Importing…" : "Import people"}
          </Button>
        </div>
      ) : null}
      {report ? (
        <p className="mt-3 text-sm text-fg" role="status">
          {report}
        </p>
      ) : null}
    </div>
  );
}
