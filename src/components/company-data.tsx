import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { DeviceStamp } from "@/components/device-stamp";
import { MajorStepUp } from "@/components/major-step-up";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { PasswordConfirm, PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { companyArchiveStatus, exportCompany, resetCompany, restoreCompanyExport } from "@/lib/company-archive";
import { passwordMismatch } from "@/lib/auth/password-match";
import { mfaMethodStatus } from "@/lib/mfa-methods";

/**
 * Export, restore, and reset for this company. The buttons are actions, not a save bar.
 * Times use the device clock after mount.
 */
export function CompanyData() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["company-archive"], queryFn: () => companyArchiveStatus() });
  const methods = useQuery({ queryKey: ["mfa-methods"], queryFn: () => mfaMethodStatus() });
  const stepOn = methods.data?.required !== false;
  const [exportPassword, setExportPassword] = useState("");
  const [exportConfirm, setExportConfirm] = useState("");
  const [exportAttempted, setExportAttempted] = useState(false);
  const [restorePassword, setRestorePassword] = useState("");
  const [restoreId, setRestoreId] = useState("");
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetConfirm, setResetConfirm] = useState("");
  const [resetAttempted, setResetAttempted] = useState(false);
  const [resetName, setResetName] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [exportGrant, setExportGrant] = useState<string | null>(null);
  const [restoreGrant, setRestoreGrant] = useState<string | null>(null);
  const [resetGrant, setResetGrant] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);

  function done(message: string, failed = false) {
    setBad(failed);
    setNote(message);
    if (!failed) void qc.invalidateQueries({ queryKey: ["company-archive"] });
  }

  const exp = useMutation({
    mutationFn: () => exportCompany({ data: { password: exportPassword, confirmPassword: exportConfirm, grantId: exportGrant ?? "" } }),
    onSuccess: (row) => {
      const noted = majorCommitNote(exportGrant, row.proof, `Export saved. ${row.tables} tables, ${row.files} files.`);
      setExportPassword("");
      setExportConfirm("");
      setExportAttempted(false);
      done(noted.text, !noted.ok);
    },
    onError: (err) => done(err instanceof Error ? err.message : "The export did not finish.", true),
  });
  const restorePick = useMutation({
    mutationFn: () => restoreCompanyExport({ data: { id: restoreId, password: restorePassword, grantId: restoreGrant ?? "" } }),
    onSuccess: (row) => {
      const noted = majorCommitNote(restoreGrant, row.proof, `Restored ${row.companyName}. ${row.tables} tables, ${row.files} files.`);
      setRestorePassword("");
      done(noted.text, !noted.ok);
    },
    onError: (err) => done(err instanceof Error ? err.message : "Nothing was restored.", true),
  });
  const restoreUpload = useMutation({
    mutationFn: async () => {
      if (!restoreFile) throw new Error("Choose an export file.");
      const res = await fetch("/api/company-export", {
        method: "POST",
        headers: restoreGrant ? { "x-crok-step-up": restoreGrant } : undefined,
        body: uploadBody(restoreFile, restorePassword),
        duplex: "half",
      } as RequestInit);
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        companyName?: string;
        tables?: number;
        files?: number;
        proof?: { method?: unknown; spent?: unknown; action?: unknown; committed?: unknown } | null;
      };
      if (!res.ok) throw new Error(body.error || "Nothing was restored.");
      return body;
    },
    onSuccess: (row) => {
      const noted = majorCommitNote(
        restoreGrant,
        row.proof,
        `Restored ${row.companyName ?? "the company"}. ${row.tables ?? 0} tables, ${row.files ?? 0} files.`,
      );
      setRestorePassword("");
      setRestoreFile(null);
      done(noted.text, !noted.ok);
    },
    onError: (err) => done(err instanceof Error ? err.message : "Nothing was restored.", true),
  });
  const reset = useMutation({
    mutationFn: () => resetCompany({
      data: {
        password: resetPassword,
        confirmPassword: resetConfirm,
        companyName: resetName,
        code: stepOn ? "" : resetCode,
        grantId: resetGrant ?? "",
      },
    }),
    onSuccess: (row) => {
      const noted = majorCommitNote(
        resetGrant,
        row.proof,
        "The company was reset. The export is in the list above. The company name and your sign-in stayed.",
      );
      setResetPassword("");
      setResetConfirm("");
      setResetAttempted(false);
      setResetCode("");
      done(noted.text, !noted.ok);
    },
    onError: (err) => done(err instanceof Error ? err.message : "The company was not reset.", true),
  });

  const companyName = status.data?.companyName ?? "";
  const exports = status.data?.exports ?? [];
  const busy = exp.isPending || restorePick.isPending || restoreUpload.isPending || reset.isPending;
  const exportBad = passwordMismatch(exportPassword, exportConfirm);
  const resetBad = passwordMismatch(resetPassword, resetConfirm);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="company-data">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {status.isError ? (
          <p className="text-sm text-danger" role="alert">
            {status.error instanceof Error ? status.error.message : "Only the company owner can export, restore, or reset the company."}
          </p>
        ) : null}
        <section className="rounded-xl border border-border bg-surface px-3 py-3">
          <h2 className="text-sm font-semibold">Export company</h2>
          <p className="mt-1 text-xs text-muted">
            Every table and uploaded file for this company, in one encrypted archive on this server. Sandbox drops are not included. The password is not stored.
          </p>
          <form
            className="mt-2 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setExportAttempted(true);
              if (exportBad || busy) return;
              exp.mutate();
            }}
          >
            <div className="grid min-w-0 flex-1 basis-full gap-2 sm:basis-64">
              <PasswordConfirm
                id="company-export-password"
                passwordLabel="Export password"
                password={exportPassword}
                confirm={exportConfirm}
                onPassword={setExportPassword}
                onConfirm={setExportConfirm}
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                attempted={exportAttempted}
                disabled={busy}
              />
            </div>
            <MajorStepUp action="company.export" scope="" onGrant={setExportGrant} idPrefix="company-export" />
            <Button type="submit" disabled={busy || exportGrant === null || exportPassword.length < 12 || (exportAttempted && Boolean(exportBad))}>
              {exp.isPending ? "Exporting…" : "Export company"}
            </Button>
          </form>
        </section>
        <section className="rounded-xl border border-border bg-surface px-3 py-3">
          <h2 className="text-sm font-semibold">Saved exports</h2>
          {exports.length === 0 ? <p className="mt-1 text-xs text-muted">No export yet.</p> : null}
          <ul className="mt-2 space-y-1" data-testid="company-export-list">
            {exports.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  <DeviceStamp iso={row.createdAt} />
                  <span className="text-muted"> · {row.tables} tables · {row.files} files</span>
                </span>
                <a className="text-xs underline underline-offset-2" href={`/api/company-export?id=${row.id}`}>
                  Download
                </a>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-xl border border-border bg-surface px-3 py-3">
          <h2 className="text-sm font-semibold">Restore company</h2>
          <p className="mt-1 text-xs text-muted">
            Checksums and the migration are checked before anything is written. Each file is virus-scanned. Other companies are not touched.
          </p>
          <form
            className="mt-2 grid gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || restorePassword.length < 12) return;
              if (restoreFile) restoreUpload.mutate();
              else if (restoreId) restorePick.mutate();
              else done("Choose a saved export or a file.", true);
            }}
          >
            <div>
              <Label htmlFor="company-restore-pick">Saved export</Label>
              <select
                id="company-restore-pick"
                className="mt-1 h-9 w-full rounded-sm border border-border bg-surface px-2 text-sm"
                value={restoreId}
                onChange={(e) => setRestoreId(e.target.value)}
              >
                <option value="">Choose</option>
                {exports.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.id.slice(0, 8)} · {row.tables} tables
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="company-restore-file">Or upload an export</Label>
              <input
                id="company-restore-file"
                className="mt-1 block w-full text-sm"
                type="file"
                accept=".crokco,application/octet-stream"
                onChange={(e) => setRestoreFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <PasswordInput
              id="company-restore-password"
              label="Export password"
              autoComplete="current-password"
              minLength={12}
              maxLength={256}
              value={restorePassword}
              onChange={setRestorePassword}
            />
            <MajorStepUp
              action="company.restore"
              scope={restoreFile ? "upload" : restoreId}
              onGrant={setRestoreGrant}
              idPrefix="company-restore"
            />
            <div>
              <Button type="submit" disabled={busy || restoreGrant === null || restorePassword.length < 12}>
                {restorePick.isPending || restoreUpload.isPending ? "Restoring…" : "Restore company"}
              </Button>
            </div>
          </form>
        </section>
        <section className="rounded-xl border border-danger/40 bg-surface px-3 py-3">
          <h2 className="text-sm font-semibold text-danger">Company reset</h2>
          <p className="mt-1 text-xs text-muted">
            An export runs first. If that export fails, nothing is removed. Then type {companyName ? <strong>{companyName}</strong> : "the company name"} and confirm with your default sign-in method. The company name and your sign-in stay. Other companies are not touched.
          </p>
          <form
            className="mt-2 grid gap-2 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              setResetAttempted(true);
              if (resetBad || busy) return;
              reset.mutate();
            }}
          >
            <div className="grid gap-2 sm:col-span-2">
              <PasswordConfirm
                id="company-reset-password"
                passwordLabel="Export password"
                password={resetPassword}
                confirm={resetConfirm}
                onPassword={setResetPassword}
                onConfirm={setResetConfirm}
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                attempted={resetAttempted}
                disabled={busy}
              />
            </div>
            <div>
              <Label htmlFor="company-reset-name">Company name</Label>
              <Input id="company-reset-name" value={resetName} onChange={(e) => setResetName(e.target.value)} autoComplete="off" />
            </div>
            {stepOn ? (
              <div className="sm:col-span-2">
                <MajorStepUp action="company.reset" scope="" onGrant={setResetGrant} idPrefix="company-reset" />
              </div>
            ) : (
              <div>
                <Label htmlFor="company-reset-code">Authenticator code</Label>
                <Input
                  id="company-reset-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value)}
                />
              </div>
            )}
            <div className="flex items-end">
              <Button
                type="submit"
                variant="danger"
                disabled={
                  busy ||
                  resetPassword.length < 12 ||
                  (resetAttempted && Boolean(resetBad)) ||
                  !resetName.trim() ||
                  (stepOn ? resetGrant === null : resetCode.trim().length < 6)
                }
              >
                {reset.isPending ? "Resetting…" : "Reset company"}
              </Button>
            </div>
          </form>
        </section>
        {note ? (
          <p className={bad ? "text-sm text-danger" : "text-sm text-muted"} role="status">
            {note}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function uploadBody(file: File, password: string): ReadableStream<Uint8Array> {
  const encoded = new TextEncoder().encode(password);
  const head = new Uint8Array(4 + encoded.length);
  new DataView(head.buffer).setUint32(0, encoded.length);
  head.set(encoded, 4);
  const fileStream = file.stream();
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(head);
      const reader = fileStream.getReader();
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          if (next.value) controller.enqueue(next.value);
        }
      } finally {
        reader.releaseLock();
        controller.close();
      }
    },
  });
}
