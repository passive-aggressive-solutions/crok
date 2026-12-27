import { useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatDeviceDateTime } from "@/lib/clock-time";
import {
  COMMENT_MAX,
  canChangeComment,
  canComment,
  commentEdited,
  nextThumb,
  thumbText,
  type CommentRow,
  type MapCaps,
  type MapPlace,
} from "@/lib/company-map-core";
import {
  addCompanyMapComment,
  editCompanyMapComment,
  removeCompanyMapComment,
  thumbCompanyMapComment,
} from "@/lib/company-map";

/** Comments shown before "Show all". Keeps the dialog short without a scroll of its own. */
export const COMMENTS_SHOWN = 3;

function errText(err: unknown): string {
  return err instanceof Error && err.message.trim() ? err.message : "That did not work.";
}

function when(iso: string): string {
  const d = new Date(iso.includes("T") ? iso : iso.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? "" : formatDeviceDateTime(d);
}

/** One thumb button. Icon plus number, and pressed is shown by fill and border, not color alone. */
function ThumbButton({
  kind,
  count,
  pressed,
  disabled,
  onClick,
}: {
  kind: "up" | "down";
  count: number;
  pressed: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const Icon = kind === "up" ? ThumbsUp : ThumbsDown;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={`${kind === "up" ? "Thumbs up" : "Thumbs down"}, ${count}${pressed ? ", yours" : ""}`}
      data-testid={`cmap-thumb-${kind}`}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-9 min-w-12 items-center justify-center gap-1.5 rounded-md border px-2 text-sm font-medium tabular-nums disabled:opacity-50",
        pressed ? "border-primary/50 bg-primary/10 text-fg" : "border-border text-muted hover:text-fg",
      )}
    >
      <Icon className={cn("size-4", pressed && "fill-current")} aria-hidden />
      {count}
    </button>
  );
}

function CommentItem({
  row,
  me,
  caps,
  busy,
  onRun,
}: {
  row: CommentRow;
  me: string;
  caps: MapCaps;
  busy: boolean;
  onRun: (fn: () => Promise<unknown>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(row.body);
  const may = canChangeComment(caps, me, row.userId);
  const mayThumb = canComment(caps);
  const stamp = when(row.createdAt);
  return (
    <li className="flex flex-col gap-1" data-testid="cmap-comment">
      <p className="text-xs text-muted">
        <span className="font-medium text-fg">{row.userName || "Someone"}</span>
        {stamp ? ` · ${stamp}` : ""}
        {commentEdited(row) ? " · edited" : ""}
      </p>
      {editing ? (
        <div className="flex flex-col gap-2">
          <Textarea
            rows={2}
            className="w-full"
            value={draft}
            maxLength={COMMENT_MAX}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Edit comment"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(row.body); }}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !draft.trim() || draft.trim() === row.body}
              data-testid="cmap-comment-edit-save"
              onClick={() =>
                onRun(async () => {
                  const r = await editCompanyMapComment({ data: { id: row.id, body: draft } });
                  if (!r.ok) throw new Error(r.error);
                  setEditing(false);
                })
              }
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap text-sm">{row.body}</p>
      )}
      <div className="flex flex-wrap items-center gap-2" aria-label={`Thumbs: ${thumbText(row)}`}>
        <ThumbButton
          kind="up"
          count={row.up}
          pressed={row.mine === 1}
          disabled={busy || !mayThumb}
          onClick={() => onRun(() => thumbCompanyMapComment({ data: { id: row.id, vote: nextThumb(row.mine, 1) } }))}
        />
        <ThumbButton
          kind="down"
          count={row.down}
          pressed={row.mine === -1}
          disabled={busy || !mayThumb}
          onClick={() => onRun(() => thumbCompanyMapComment({ data: { id: row.id, vote: nextThumb(row.mine, -1) } }))}
        />
        {may && !editing ? (
          <span className="ml-auto flex gap-1">
            <Button type="button" size="sm" variant="ghost" data-testid="cmap-comment-edit" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="cmap-comment-delete"
              disabled={busy}
              onClick={() => {
                if (!window.confirm("Delete this comment and its thumbs?")) return;
                onRun(() => removeCompanyMapComment({ data: { id: row.id } }));
              }}
            >
              Delete
            </Button>
          </span>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Comments on one favorite, each with a thumbs up and a thumbs down. It sits
 * in the compact rate dialog. Newest comments show first up to COMMENTS_SHOWN,
 * and Show all opens the rest, so the dialog never needs a scroll of its own.
 */
export function CommentsSection({
  place,
  me,
  caps,
  onChanged,
}: {
  place: MapPlace;
  me: string;
  caps: MapCaps;
  onChanged: () => void;
}) {
  const rows = [...(place.comments ?? [])].reverse();
  const [all, setAll] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shown = all ? rows : rows.slice(0, COMMENTS_SHOWN);

  function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    void fn()
      .then(onChanged)
      .catch((err: unknown) => setError(errText(err)))
      .finally(() => setBusy(false));
  }

  return (
    <div className="flex flex-col gap-3" data-testid="cmap-comments">
      {rows.length === 0 ? <p className="text-sm text-muted">No comments yet.</p> : null}
      {shown.length ? (
        <ul className="flex flex-col gap-3" aria-label="Comments from the company">
          {shown.map((row) => (
            <CommentItem key={row.id} row={row} me={me} caps={caps} busy={busy} onRun={run} />
          ))}
        </ul>
      ) : null}
      {rows.length > COMMENTS_SHOWN ? (
        <Button type="button" size="sm" variant="ghost" className="self-start" onClick={() => setAll((v) => !v)} data-testid="cmap-comments-all">
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      ) : null}
      {canComment(caps) ? (
        <div className="flex flex-col gap-2">
          <Textarea
            rows={2}
            className="w-full"
            placeholder="Add a comment"
            value={draft}
            maxLength={COMMENT_MAX}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Add a comment"
            data-testid="cmap-comment-input"
          />
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              disabled={busy || !draft.trim()}
              data-testid="cmap-comment-post"
              onClick={() =>
                run(async () => {
                  const r = await addCompanyMapComment({ data: { favoriteId: place.ref, body: draft } });
                  if (!r.ok) throw new Error(r.error);
                  setDraft("");
                })
              }
            >
              Post
            </Button>
          </div>
        </div>
      ) : null}
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
    </div>
  );
}
