import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { DeviceStamp } from "@/components/merit-badge";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useDirtyForm } from "@/components/save/use-dirty-form";
import { listWikiRevisions, revertWikiEdit, saveWikiEdit } from "@/lib/merit";

/** Edit a kettle answer like a wiki, and read who changed it. */
export function KettleWiki({
  screenId,
  question,
  answer,
  onSaved,
}: {
  screenId: string;
  question: string;
  answer: string;
  onSaved: (body: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"edit" | "history" | "">("");
  const [body, setBody] = useState(answer);
  const { dirty } = useDirtyForm({ value: body, baseline: answer, warn: tab === "edit" });
  const key = ["wiki-revisions", screenId, question] as const;
  const history = useQuery({
    queryKey: key,
    queryFn: () => listWikiRevisions({ data: { screenId, question } }),
    enabled: tab === "history" && Boolean(question),
  });
  const save = useMutation({
    mutationFn: () => saveWikiEdit({ data: { screenId, question, body, base: answer } }),
    onSuccess: async (saved) => {
      onSaved(saved.body);
      setTab("");
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  const revert = useMutation({
    mutationFn: (revisionId: number) => revertWikiEdit({ data: { revisionId } }),
    onSuccess: async (saved) => {
      onSaved(saved.body);
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  if (!question) return null;

  return (
    <div className="mt-2" data-testid="kettle-wiki">
      <div role="tablist" aria-label="Answer edits" className="flex gap-2 text-xs">
        <button type="button" role="tab" aria-selected={tab === "edit"} className="crok-link" onClick={() => { setBody(answer); setTab(tab === "edit" ? "" : "edit"); }}>
          Edit
        </button>
        <button type="button" role="tab" aria-selected={tab === "history"} className="crok-link" data-testid="kettle-wiki-history" onClick={() => setTab(tab === "history" ? "" : "history")}>
          History
        </button>
      </div>
      {tab === "edit" ? (
        <div className="mt-1">
          <StickySaveBar
            edge="inline"
            home="local"
            dirty={dirty}
            pending={save.isPending}
            valid={body.trim().length > 0}
            error={save.error instanceof Error ? save.error.message : null}
            onSave={() => save.mutate()}
            onDiscard={() => setBody(answer)}
          />
          <textarea
            className="mt-1 w-full rounded-sm border border-border bg-surface p-1 text-xs"
            rows={4}
            maxLength={4000}
            aria-label="Edit the answer"
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </div>
      ) : null}
      {tab === "history" ? (
        <ul className="mt-1 max-h-40 space-y-2 overflow-y-auto text-xs" data-testid="kettle-wiki-revisions">
          {history.isPending ? <li className="text-muted">Loading history…</li> : null}
          {(history.data ?? []).length === 0 && !history.isPending ? <li className="text-muted">No edits yet.</li> : null}
          {(history.data ?? []).map((rev) => (
            <li key={rev.id} className="border-t border-border pt-1">
              <p>
                <span className="font-medium">{rev.editorName}</span>
                {" · "}
                <DeviceStamp iso={rev.createdAt} />
                {rev.undone ? <span className="text-muted"> · Reverted</span> : null}
              </p>
              <p className="whitespace-pre-wrap text-muted">{rev.body}</p>
              {rev.undone ? null : (
                <button type="button" className="crok-link" disabled={revert.isPending} onClick={() => revert.mutate(rev.id)}>
                  Revert
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
