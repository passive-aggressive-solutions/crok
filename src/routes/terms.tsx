import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { ESTIMATE_SETUP_READ_ONLY } from "@/lib/estimate-setup-core";
import { useCanEditEstimateSetup } from "@/lib/use-estimate-setup";
import { deleteTerms, listTerms, setDefaultTerms, upsertTerms } from "@/lib/terms";
import type { TermsDoc } from "@/lib/terms";

export const Route = createFileRoute("/terms")({ component: TermsPage });

function emptyForm() {
  return { id: undefined as number | undefined, title: "", body: "", isDefault: false };
}

function TermsPage() {
  const qc = useQueryClient();
  const setup = useCanEditEstimateSetup();
  const [form, setForm] = useState(emptyForm());
  const [error, setError] = useState<string | null>(null);
  const listQ = useQuery({
    queryKey: ["terms"],
    queryFn: () => listTerms(),
  });
  const docs = listQ.data ?? [];
  useAssistantPage({
    next: docs.length > 0 && !docs.some((d) => d.isDefault) ? "terms" : null,
  });

  const save = useMutation({
    mutationFn: () =>
      upsertTerms({
        data: {
          id: form.id,
          title: form.title,
          body: form.body,
          isDefault: form.isDefault,
        },
      }),
    onSuccess: (next) => {
      qc.setQueryData(["terms"], next);
      qc.invalidateQueries({ queryKey: ["terms"] });
      setError(null);
      if (!form.id) {
        const created = next.find((d) => d.title === (form.title.trim() || "Untitled terms"));
        if (created) edit(created);
      }
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteTerms({ data: { id } }),
    onSuccess: (next) => {
      qc.setQueryData(["terms"], next);
      setForm(emptyForm());
    },
  });
  const makeDefault = useMutation({
    mutationFn: (id: number) => setDefaultTerms({ data: { id } }),
    onSuccess: (next) => {
      qc.setQueryData(["terms"], next);
      setForm((f) => ({ ...f, isDefault: true }));
    },
  });

  function edit(doc: TermsDoc) {
    setForm({
      id: doc.id,
      title: doc.title,
      body: doc.body,
      isDefault: doc.isDefault,
    });
    setError(null);
  }

  const original = docs.find((d) => d.id === form.id);
  const dirty = form.id
    ? Boolean(
        original &&
          (form.title !== original.title ||
            form.body !== original.body ||
            form.isDefault !== original.isDefault),
      )
    : Boolean(form.title.trim() || form.body.trim());
  const canSave = setup.canEdit && dirty;

  return (
    <AppShell fill>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mt-1 text-sm text-muted">
            Shop terms. Settings picks which sheet prints. One can be the default for new estimates.
          </p>
          {setup.ready && !setup.canEdit ? (
            <p className="mt-2 text-sm text-muted">{ESTIMATE_SETUP_READ_ONLY}</p>
          ) : null}
        </div>
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {docs.length === 0 ? (
            <li className="px-3 py-4 text-sm text-muted">No term sheets yet.</li>
          ) : (
            docs.map((doc) => (
              <li key={doc.id}>
                <button
                  type="button"
                  className={cn(
                    "flex w-full items-start justify-between gap-2 px-3 py-3 text-left text-sm",
                    form.id === doc.id ? "bg-raised" : "hover:bg-raised",
                  )}
                  onClick={() => edit(doc)}
                >
                  <span>
                    <span className="block font-medium">{doc.title}</span>
                    <span className="block text-xs text-muted">
                      {doc.body.slice(0, 48) || "Empty"}
                    </span>
                  </span>
                  {doc.isDefault ? (
                    <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-ok">
                      Default
                    </span>
                  ) : null}
                </button>
              </li>
            ))
          )}
        </ul>
        <form
          className="rounded-xl border border-border bg-surface p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSave) return;
            save.mutate();
          }}
        >
        <fieldset disabled={!setup.canEdit} className="space-y-3 border-0 p-0 disabled:opacity-80">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" className="mr-auto" variant="secondary" data-help="terms-new" onClick={() => setForm(emptyForm())}>
              New T&C
            </Button>
            <Button type="submit" data-help="terms-save" variant={canSave ? "primary" : "secondary"} disabled={!canSave || save.isPending}>
              {save.isPending ? "Saving…" : form.id ? "Save T&C" : "Create T&C"}
            </Button>
            {form.id ? (
              <Button
                type="button"
                variant="secondary"
                data-help="terms-default"
                disabled={makeDefault.isPending || form.isDefault}
                onClick={() => makeDefault.mutate(form.id!)}
              >
                Set as default
              </Button>
            ) : null}
            {form.id ? (
              <Button
                type="button"
                variant="danger"
                disabled={del.isPending}
                onClick={() => del.mutate(form.id!)}
              >
                Delete
              </Button>
            ) : null}
          </div>
          <div>
            <Label htmlFor="tnc-title">Title</Label>
            <Input
              id="tnc-title"
              data-help="terms-title"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Standard terms"
            />
          </div>
          <div>
            <Label htmlFor="tnc-body">Terms</Label>
            <Textarea
              id="tnc-body"
              data-help="terms-body"
              className="terms-body min-h-[28rem] text-[15px] leading-7"
              value={form.body}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
            />
          </div>
          {error ? <p className="text-sm text-danger">{error}</p> : null}
        </fieldset>
        </form>
      </div>
    </AppShell>
  );
}
