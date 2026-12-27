import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { listChatMutes, setChatMute } from "@/lib/chat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";

const MENTION = /@\[([^\]\n]{1,80})\]\(([^)\s]{1,64})\)/g;

type Person = { userId: string; name: string };

/** Renders @[Name](id) and highlights a mention of the signed-in person. */
export function ChatText({ body, me }: { body: string; me: string }) {
  const parts: { key: string; text: string; mine: boolean }[] = [];
  let last = 0;
  let index = 0;
  for (const match of body.matchAll(MENTION)) {
    const start = match.index ?? 0;
    if (start > last) parts.push({ key: `t${index++}`, text: body.slice(last, start), mine: false });
    parts.push({ key: `m${index++}`, text: `@${match[1]}`, mine: match[2] === me });
    last = start + match[0].length;
  }
  if (last < body.length) parts.push({ key: `t${index++}`, text: body.slice(last), mine: false });
  if (!parts.length) return <span className="whitespace-pre-wrap break-words">{body}</span>;
  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((part) =>
        part.mine ? (
          <mark key={part.key} className="rounded-sm bg-primary/25 px-0.5 text-fg">
            {part.text}
          </mark>
        ) : (
          <span key={part.key}>{part.text}</span>
        ),
      )}
    </span>
  );
}

export function mentionToken(person: Person): string {
  return `@[${person.name.replace(/[\[\]]/g, "")}](${person.userId})`;
}

/** One-line composer with @ autocomplete and an optional file. */
export function MentionField({
  value,
  placeholder,
  people,
  me,
  disabled,
  onChange,
  onAttach,
}: {
  value: string;
  placeholder: string;
  people: Person[];
  me: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onAttach?: (file: File) => void;
}) {
  const [open, setOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const query = useMemo(() => {
    const at = value.lastIndexOf("@");
    if (at < 0) return null;
    const tail = value.slice(at + 1);
    if (/[\[\]\s]/.test(tail)) return null;
    return { at, tail: tail.toLowerCase() };
  }, [value]);
  const matches = query
    ? people.filter((person) => person.userId !== me && person.name.toLowerCase().includes(query.tail)).slice(0, 6)
    : [];
  return (
    <div className="relative min-w-0 flex-1">
      <Input
        value={value}
        maxLength={4000}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
      />
      {open && matches.length > 0 ? (
        <ul className="absolute bottom-full z-10 mb-1 max-h-40 w-full overflow-auto rounded-md border border-border bg-surface shadow-sm">
          {matches.map((person) => (
            <li key={person.userId}>
              <button
                type="button"
                className="block w-full truncate px-3 py-1.5 text-left text-sm hover:bg-raised"
                onMouseDown={(event) => {
                  event.preventDefault();
                  if (!query) return;
                  onChange(`${value.slice(0, query.at)}${mentionToken(person)} `);
                  setOpen(false);
                }}
              >
                {person.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {onAttach ? (
        <>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onAttach(file);
            }}
          />
          <button
            type="button"
            className={cn("absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted hover:text-fg")}
            onClick={() => fileRef.current?.click()}
          >
            Attach
          </button>
        </>
      ) : null}
    </div>
  );
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      const comma = text.indexOf(",");
      resolve(comma >= 0 ? text.slice(comma + 1) : text);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function MuteToggle({ surface, targetId }: { surface: "channel" | "thread"; targetId: number }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["chat-mutes"], queryFn: () => listChatMutes() });
  const on = q.data?.some((row) => row.surface === surface && row.targetId === targetId) === true;
  const save = useMutation({
    mutationFn: (muted: boolean) => setChatMute({ data: { surface, targetId, muted } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["chat-mutes"] }),
  });
  return (
    <label className="flex items-center gap-1 text-[10px] text-muted">
      <input type="checkbox" checked={on} onChange={(event) => save.mutate(event.target.checked)} />
      Mute
    </label>
  );
}

export function UnreadCount({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="shrink-0 rounded-full bg-primary px-1.5 text-[10px] font-medium text-primary-fg">
      {count > 99 ? "99+" : count}
    </span>
  );
}

export function MessageActions({
  mine,
  canDelete,
  deleted,
  onEdit,
  onDelete,
}: {
  mine: boolean;
  canDelete: boolean;
  deleted: boolean;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  if (deleted) return null;
  return (
    <span className="ml-2 inline-flex gap-2">
      {mine && onEdit ? (
        <button type="button" className="text-[10px] text-muted underline-offset-2 hover:underline" onClick={onEdit}>
          Edit
        </button>
      ) : null}
      {canDelete && onDelete ? (
        <Button type="button" size="sm" variant="ghost" className="h-6 px-1 text-[10px]" onClick={onDelete}>
          Delete
        </Button>
      ) : null}
    </span>
  );
}
