import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PasswordInput } from "@/components/password-input";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { input } from "@/lib/account-ui";
import { cn } from "@/lib/cn";
import { disconnectImportConnection, getImportConnections, pullImportConnection, saveImportConnection } from "@/lib/import-connect";
import type { ConnectionView } from "@/lib/connectors/types";

type Step = "list" | "credentials" | "pulled";

function message(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

/**
 * One connection on screen at a time. The credential form uses the save bar.
 * Pull is its own verb. Saved secrets are not filled back in.
 */
export function ImportConnections({ onFile, onPreview }: { onFile: () => void; onPreview: (batchId: number) => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["import-connections"], queryFn: () => getImportConnections() });
  const [step, setStep] = useState<Step>("list");
  const [provider, setProvider] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [batches, setBatches] = useState<{ id: number; kind: string; filename: string }[]>([]);

  const selected = list.data?.connections.find((row) => row.provider === provider) ?? null;
  const dirty = selected ? selected.fields.some((field) => (draft[field.key] ?? "").trim() !== "") : false;
  const complete = selected ? selected.fields.every((field) => (draft[field.key] ?? "").trim() !== "") : false;

  const save = useMutation({
    mutationFn: () => saveImportConnection({ data: { provider: provider!, credentials: draft } }),
    onSuccess: async () => {
      setDraft({});
      await qc.invalidateQueries({ queryKey: ["import-connections"] });
    },
  });

  const disconnect = useMutation({
    mutationFn: () => disconnectImportConnection({ data: { provider: provider! } }),
    onSuccess: async () => {
      setDraft({});
      await qc.invalidateQueries({ queryKey: ["import-connections"] });
    },
  });

  const pull = useMutation({
    mutationFn: () => pullImportConnection({ data: { provider: provider! } }),
    onSuccess: async (result) => {
      setBatches(result.batches);
      setStep("pulled");
      await qc.invalidateQueries({ queryKey: ["import-connections"] });
    },
  });

  function open(row: ConnectionView) {
    setProvider(row.provider);
    setDraft({});
    setBatches([]);
    setStep("credentials");
    save.reset();
    pull.reset();
    disconnect.reset();
  }

  if (list.isError) {
    return (
      <div className="mx-auto max-w-3xl p-4" data-testid="import-live">
        <h1 className="text-xl font-semibold text-fg">Live connections</h1>
        <p className="mt-3 text-sm text-danger" role="alert">{message(list.error)}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4" data-testid="import-live">
      <header>
        <h1 className="text-xl font-semibold text-fg">Live connections</h1>
      </header>

      {step === "list" ? (
        <section className="space-y-3" data-testid="import-live-list">
          <p className="text-sm text-muted">Each connection stays off until you save credentials. Nothing is pulled on this step.</p>
          {(list.data?.connections.length ?? 0) === 0 ? (
            <p className="text-sm text-fg">No live connections are installed.</p>
          ) : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {list.data?.connections.map((row) => (
                <li key={row.provider} className="flex flex-wrap items-center justify-between gap-2 px-3 py-3">
                  <div>
                    <p className="text-sm font-medium text-fg">{row.label}</p>
                    <p className="text-sm text-muted">{row.enabled ? "On" : "Off"}{row.lastError ? ` · ${row.lastError}` : ""}</p>
                  </div>
                  <Button type="button" variant="secondary" onClick={() => open(row)}>Set up</Button>
                </li>
              ))}
            </ul>
          )}
          <Button type="button" variant="secondary" onClick={onFile}>From a file</Button>
        </section>
      ) : null}

      {step === "credentials" && selected ? (
        <section className="space-y-3" data-testid="import-live-credentials">
          <StickySaveBar
            dirty={dirty}
            pending={save.isPending}
            valid={complete}
            error={save.isError ? message(save.error) : null}
            onSave={() => save.mutate()}
            onDiscard={() => setDraft({})}
            edge="top"
          />
          <p className="text-sm text-muted">
            {selected.label} is {selected.enabled ? "on" : "off"}. Enter every field to replace saved credentials. They are not shown again.
          </p>
          {save.isSuccess ? <p className="text-sm text-fg">Saved. This connection is on.</p> : null}
          {selected.fields.map((field) => field.secret ? (
            <PasswordInput
              key={field.key}
              id={`live-${selected.provider}-${field.key}`}
              label={field.label}
              autoComplete="off"
              maxLength={2048}
              value={draft[field.key] ?? ""}
              onChange={(value) => setDraft((current) => ({ ...current, [field.key]: value }))}
            />
          ) : (
            <label key={field.key} className="block text-sm text-fg">{field.label}
              <input
                className={cn(input, "mt-1 block w-full")}
                type="text"
                autoComplete="off"
                value={draft[field.key] ?? ""}
                onChange={(e) => setDraft((current) => ({ ...current, [field.key]: e.target.value }))}
              />
            </label>
          ))}
          {pull.isError ? <p className="text-sm text-danger" role="alert">{message(pull.error)}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setStep("list")}>Back</Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!selected.enabled || dirty || pull.isPending}
              onClick={() => pull.mutate()}
            >
              {pull.isPending ? "Pulling…" : "Pull"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!selected.enabled || disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              {disconnect.isPending ? "Disconnecting…" : "Disconnect"}
            </Button>
          </div>
          {disconnect.isError ? <p className="text-sm text-danger" role="alert">{message(disconnect.error)}</p> : null}
          {disconnect.isSuccess ? <p className="text-sm text-fg">Disconnected. Saved credentials are gone.</p> : null}
        </section>
      ) : null}

      {step === "pulled" ? (
        <section className="space-y-3" data-testid="import-live-pulled">
          <p className="text-sm text-fg">Pulled {batches.length} {batches.length === 1 ? "batch" : "batches"}. Preview each one, then click Import. Nothing is saved before that.</p>
          <ul className="space-y-2">
            {batches.map((batch) => (
              <li key={batch.id}>
                <Button type="button" variant="secondary" onClick={() => onPreview(batch.id)}>{batch.filename}</Button>
              </li>
            ))}
          </ul>
          <Button type="button" variant="secondary" onClick={() => { setStep("list"); setProvider(null); }}>Back</Button>
        </section>
      ) : null}
    </div>
  );
}
