import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bug, Lightbulb } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { FEEDBACK_QUERY_KEY, FeedbackDrawer, useFeedbackBoard } from "@/components/feedback-board";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { FeedbackAttach, FeedbackPendingChips, type FeedbackPendingFile } from "@/components/feedback-files";
import { BODY_MAX, feedbackTitle, summarize, type FeedbackKind } from "@/lib/feedback-core";
import { FEEDBACK_FILE_MAX } from "@/lib/feedback-files-core";
import { submitFeedback } from "@/lib/feedback";
import { uploadMaxLabel } from "@/lib/upload-limit";
import { PHONE_TAPS } from "@/lib/tap";

/** Me page "Feedback" widget: post a bug or idea, glance at the board, pop it open. */
export function FeedbackWidget() {
  const qc = useQueryClient();
  const board = useFeedbackBoard();
  const [kind, setKind] = useState<FeedbackKind>("feature");
  const [text, setText] = useState("");
  const [pending, setPending] = useState<FeedbackPendingFile[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const glance = useMemo(() => summarize(board.data?.items ?? []), [board.data]);

  // A "thanks" note gives way to the glance line again after a few seconds.
  useEffect(() => {
    if (!msg?.ok) return;
    const t = window.setTimeout(() => setMsg(null), 4000);
    return () => window.clearTimeout(t);
  }, [msg]);

  const send = useMutation({
    mutationFn: () =>
      submitFeedback({
        data: {
          kind,
          body: text,
          files: pending.map((file) => ({ filename: file.filename, base64: file.base64 })),
        },
      }),
    onSuccess: () => {
      setText("");
      setPending([]);
      setMsg({ ok: true, text: "Thanks. It's on the board." });
      void qc.invalidateQueries({ queryKey: FEEDBACK_QUERY_KEY });
    },
    onError: (err) => setMsg({ ok: false, text: err.message || "Could not send. Try again." }),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || send.isPending) return;
    setMsg(null);
    send.mutate();
  }

  return (
    <div className={cn("grid gap-2", PHONE_TAPS)} data-testid="me-feedback">
      <form onSubmit={onSubmit} className="grid gap-2">
        <div role="radiogroup" aria-label="Kind" className="flex gap-1">
          {(
            [
              ["bug", "Bug", Bug],
              ["feature", "Idea", Lightbulb],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm",
                kind === k ? "border-primary/40 bg-raised text-fg" : "border-border text-muted hover:text-fg",
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              {label}
            </button>
          ))}
        </div>
        <FeedbackAttach
          count={pending.length}
          usedBytes={pending.reduce((sum, file) => sum + file.sizeBytes, 0)}
          busy={send.isPending}
          hint={`Drop a file on the note. ${uploadMaxLabel()} each, up to ${FEEDBACK_FILE_MAX}.`}
          onAdded={(files) => {
            setPending((cur) => [...cur, ...files]);
            if (msg) setMsg(null);
          }}
        >
          <Textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (msg) setMsg(null);
            }}
            maxLength={BODY_MAX}
            rows={2}
            placeholder={kind === "bug" ? "What broke? Where?" : "What would help?"}
            aria-label={kind === "bug" ? "Describe the bug" : "Describe your idea"}
            className="min-h-16 resize-y text-sm"
          />
        </FeedbackAttach>
        <FeedbackPendingChips files={pending} onRemove={(index) => setPending((cur) => cur.filter((_, i) => i !== index))} />
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!text.trim() || send.isPending}>
            {send.isPending ? "Sending…" : "Submit"}
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
            Open board
          </Button>
          {text.length > BODY_MAX - 100 ? (
            <span className="ml-auto text-xs tabular-nums text-muted">{BODY_MAX - text.length}</span>
          ) : null}
        </div>
      </form>
      {msg ? (
        <p className={cn("text-xs", msg.ok ? "text-ok" : "text-danger")} role="status">
          {msg.text}
        </p>
      ) : (
        <p className="flex min-w-0 gap-1 whitespace-nowrap text-xs text-muted" data-testid="feedback-glance">
          {board.isPending ? (
            "Loading…"
          ) : board.isError ? (
            "Board unavailable right now."
          ) : (
            <>
              <span className="shrink-0">
                <span className="tabular-nums">{glance.newThisWeek}</span> new this week
                {glance.top ? " · Top:" : ""}
              </span>
              {glance.top ? (
                <>
                  <span className="min-w-0 truncate text-fg" title={glance.top.body}>
                    {feedbackTitle(glance.top.body, 48)}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    ({glance.top.votes} vote{glance.top.votes === 1 ? "" : "s"})
                  </span>
                </>
              ) : null}
            </>
          )}
        </p>
      )}
      <FeedbackDrawer open={open} onOpenChange={setOpen} />
    </div>
  );
}
