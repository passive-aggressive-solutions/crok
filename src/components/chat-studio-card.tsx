import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import type { AnswerStudio } from "@/lib/ai-cite";
import { RELOAD_NOTE } from "@/lib/ai-chat-tools-core";
import { cancelAiStudio, getChatStudioJobs, studioFileLinks } from "@/lib/ai-studio";
import { studioLine } from "@/lib/ai-studio-core";

type Job = Awaited<ReturnType<typeof getChatStudioJobs>>["jobs"][number];

function live(job: Job): boolean {
  return job.status === "queued" || job.status === "waiting" || job.status === "rendering" || job.status === "saving";
}

/**
 * A picture or video a chat answer started. Status in words while it waits and
 * renders, then the file inline. The file is already in My Files under AI Studio.
 */
export function ChatStudioCards({ refs, onMedia }: { refs: AnswerStudio[]; onMedia?: () => void }) {
  const ids = refs.map((ref) => ref.jobId);
  const qc = useQueryClient();
  const jobs = useQuery({
    queryKey: ["chat-studio", ids.join(",")],
    queryFn: () => getChatStudioJobs({ data: { ids } }),
    refetchInterval: (query) => ((query.state.data?.jobs ?? []).some(live) ? 2000 : false),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => cancelAiStudio({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["chat-studio", ids.join(",")] }),
  });
  if (jobs.isPending) return <p className="mt-1 text-xs text-muted">Checking the Studio job…</p>;
  if (jobs.isError) return <p className="mt-1 text-xs text-danger">{(jobs.error as Error).message}</p>;
  const rows = jobs.data?.jobs ?? [];
  if (!rows.length) return <p className="mt-1 text-xs text-muted">That Studio job is no longer available.</p>;
  return (
    <div className="mt-1 space-y-2" data-testid="ai-studio-card">
      {rows.map((job) => (
        <div key={job.id} className="rounded-sm border border-border p-2 text-xs">
          <p className="text-muted" role="status">
            {job.kind === "video" ? "Video" : "Picture"} · {job.modelLabel} · {studioLine(job)}
          </p>
          {live(job) && job.canCancel ? (
            <Button type="button" size="sm" variant="secondary" className="mt-1" disabled={cancel.isPending} onClick={() => cancel.mutate(job.id)}>
              Cancel
            </Button>
          ) : null}
          {job.status === "done" && job.fileId ? <ChatStudioMedia id={job.id} kind={job.kind} onMedia={onMedia} /> : null}
          {cancel.isError ? <p className="mt-1 text-danger">{(cancel.error as Error).message}</p> : null}
        </div>
      ))}
    </div>
  );
}

function ChatStudioMedia({ id, kind, onMedia }: { id: string; kind: "image" | "video"; onMedia?: () => void }) {
  const links = useQuery({ queryKey: ["chat-studio-link", id], queryFn: () => studioFileLinks({ data: { id } }), staleTime: 5 * 60_000 });
  if (links.isPending) return <p className="mt-1 text-muted">Opening…</p>;
  if (links.isError) return <p className="mt-1 text-danger">{(links.error as Error).message}</p>;
  const data = links.data;
  return (
    <div className="mt-1">
      {kind === "video" ? (
        <video src={data.inline} controls className="max-h-64 max-w-full rounded-sm" onLoadedData={onMedia} />
      ) : (
        <img src={data.inline} alt={data.fileName || "Studio picture"} className="max-h-64 max-w-full rounded-sm" onLoad={onMedia} />
      )}
      <p className="mt-1 text-muted">
        Saved to My Files, AI Studio{data.fileName ? ` (${data.fileName})` : ""}.{" "}
        <a className="underline" href={data.download}>
          Download
        </a>
      </p>
      <p className="mt-0.5 text-muted">{RELOAD_NOTE}</p>
    </div>
  );
}
