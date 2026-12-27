import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Hash, Lock } from "lucide-react";
import { useChatLiveOn } from "@/components/chat-live";
import { useEffect, useState } from "react";
import { MutationStatus, SaveStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useAutoSave } from "@/components/save/use-auto-save";
import { useDirtyForm } from "@/components/save/use-dirty-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  archiveChatChannel,
  createChatChannel,
  joinChatChannel,
  listChatChannelMembers,
  listChatTopicMessages,
  listChatTopics,
  moveChatMessage,
  renameChatChannel,
  renameChatTopic,
  replyChatTopic,
  setChatChannelMembers,
  startChatTopic,
  type ChannelSummary,
  type ChatChannelMessage,
} from "@/lib/chat-channels";
import { CHANNEL_DESCRIPTION_MAX, CHANNEL_NAME_MAX, DELETED_PLACEHOLDER, TOPIC_TITLE_MAX } from "@/lib/chat-channels-core";
import { deleteChatChannelMessage, editChatChannelMessage, markChatTopicRead, uploadChatFile } from "@/lib/chat-stage2";
import { ChatText, MentionField, MessageActions, MuteToggle, UnreadCount, fileToBase64 } from "@/components/chat-text";
import { formatDeviceDateTime, formatLocalTime } from "@/lib/clock-time";
import { cn } from "@/lib/cn";

/** Stage 3 replaces these two-second polls with live updates. */
const POLL_MS = 2_000;

type Person = { userId: string; name: string };

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "Couldn't save. Try again.";
}

/** Device clock only. The visible text does not name a zone. */
function DeviceTime({ iso, withDate = false }: { iso: string; withDate?: boolean }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return <time dateTime={date.toISOString()}>{withDate ? formatDeviceDateTime(date) : formatLocalTime(date)}</time>;
}

export function ChannelRail({
  channels,
  activeId,
  canManage,
  onSelect,
  onAdd,
}: {
  channels: ChannelSummary[];
  activeId: number | null;
  canManage: boolean;
  onSelect: (id: number) => void;
  onAdd: () => void;
}) {
  const open = channels.filter((channel) => !channel.archived);
  const archived = channels.filter((channel) => channel.archived);
  return (
    <div className="flex min-h-0 flex-1 basis-0 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Channels</p>
        {canManage ? (
          <Button type="button" size="sm" variant="secondary" data-help="chat-new-channel" onClick={onAdd}>
            Add
          </Button>
        ) : null}
      </div>
      <ul className="min-h-0 flex-1 overflow-auto" data-help="chat-channels">
        {open.length === 0 && archived.length === 0 ? (
          <li className="px-3 py-3 text-sm text-muted">No channels yet.</li>
        ) : (
          open.map((channel) => (
            <ChannelRow key={channel.id} channel={channel} active={channel.id === activeId} onSelect={onSelect} />
          ))
        )}
        {archived.length > 0 ? (
          <li className="px-3 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-muted">Archived</li>
        ) : null}
        {archived.map((channel) => (
          <ChannelRow key={channel.id} channel={channel} active={channel.id === activeId} onSelect={onSelect} />
        ))}
      </ul>
    </div>
  );
}

function ChannelRow({
  channel,
  active,
  onSelect,
}: {
  channel: ChannelSummary;
  active: boolean;
  onSelect: (id: number) => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(channel.id)}
        className={cn("flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-raised", active && "bg-raised")}
      >
        {channel.visibility === "private" ? (
          <Lock className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
        ) : (
          <Hash className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium">{channel.name}</span>
              <UnreadCount count={channel.unreadCount} />
            </span>
            {channel.lastActivity ? (
              <span className="shrink-0 text-[10px] text-muted">
                <DeviceTime iso={channel.lastActivity} />
              </span>
            ) : null}
          </span>
          <span className="block truncate text-xs text-muted">
            {channel.archived ? "Archived" : channel.topicCount === 1 ? "1 topic" : `${channel.topicCount} topics`}
            {channel.visibility === "private" ? " · Private" : ""}
          </span>
        </span>
      </button>
    </li>
  );
}

export function CreateChannelDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: () =>
      createChatChannel({
        data: { name: name.trim(), description: description.trim(), visibility },
      }),
    onSuccess: (channel) => onCreated(channel.id),
    onError: (err) => setError(messageOf(err)),
  });
  return (
    <div className="absolute inset-0 z-20 flex items-start justify-center overflow-auto bg-bg/80 p-4" role="presentation">
      <form
        role="dialog"
        aria-labelledby="new-channel-title"
        data-help="chat-create-channel"
        className="mt-6 w-full max-w-md rounded-xl border border-border bg-surface p-4 shadow-sm"
        onSubmit={(event) => {
          event.preventDefault();
          setError("");
          if (!name.trim()) {
            setError("A channel needs a name.");
            return;
          }
          create.mutate();
        }}
      >
        <h2 id="new-channel-title" className="font-display text-lg font-semibold tracking-tight">
          New channel
        </h2>
        <p className="mt-1 text-sm text-muted">A channel is company-wide. Topics inside it hold the messages.</p>
        <label className="mt-3 block text-xs font-medium text-muted" htmlFor="channel-name">
          Name
        </label>
        <Input
          id="channel-name"
          className="mt-1 h-9"
          value={name}
          maxLength={CHANNEL_NAME_MAX}
          autoFocus
          onChange={(event) => setName(event.target.value)}
        />
        <label className="mt-3 block text-xs font-medium text-muted" htmlFor="channel-description">
          Description
        </label>
        <Input
          id="channel-description"
          className="mt-1 h-9"
          value={description}
          maxLength={CHANNEL_DESCRIPTION_MAX}
          onChange={(event) => setDescription(event.target.value)}
        />
        <fieldset className="mt-3">
          <legend className="text-xs font-medium text-muted">Who can see it</legend>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="channel-visibility"
              checked={visibility === "public"}
              onChange={() => setVisibility("public")}
            />
            Public. Any signed-in person in the company can join.
          </label>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="channel-visibility"
              checked={visibility === "private"}
              onChange={() => setVisibility("private")}
            />
            Private. Only people you add.
          </label>
        </fieldset>
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={create.isPending || !name.trim()}>
            Create channel
          </Button>
        </div>
      </form>
    </div>
  );
}

export function ChannelStage({
  channel,
  canManage,
  canWrite = true,
  people,
  me,
  onBack,
  onChanged,
}: {
  channel: ChannelSummary;
  canManage: boolean;
  canWrite?: boolean;
  people: Person[];
  me: string;
  onBack: () => void;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const live = useChatLiveOn();
  const [topicId, setTopicId] = useState<number | null>(null);
  const [seenChannel, setSeenChannel] = useState(channel.id);
  if (seenChannel !== channel.id) {
    setSeenChannel(channel.id);
    setTopicId(null);
  }

  const topicsQ = useQuery({
    queryKey: ["chat-topics", channel.id],
    queryFn: () => listChatTopics({ data: { channelId: channel.id } }),
    refetchInterval: live ? false : POLL_MS,
  });
  const messagesQ = useQuery({
    queryKey: ["chat-topic-messages", topicId],
    queryFn: () => listChatTopicMessages({ data: { topicId: topicId! } }),
    enabled: topicId != null,
    refetchInterval: live || topicId == null ? false : POLL_MS,
  });
  const topics = topicsQ.data ?? [];
  const topic = topics.find((item) => item.id === topicId) ?? null;
  const messages = messagesQ.data ?? [];

  function refresh() {
    onChanged();
    void qc.invalidateQueries({ queryKey: ["chat-topics", channel.id] });
    if (topicId) void qc.invalidateQueries({ queryKey: ["chat-topic-messages", topicId] });
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <button type="button" className="text-sm text-muted sm:hidden" onClick={onBack}>
          Back
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">
            {channel.visibility === "private" ? "Private" : "Channel"} · {channel.name}
          </p>
          <p className="truncate text-xs text-muted">
            {channel.description || (channel.visibility === "private" ? "Only people added here." : "Anyone in the company can join.")}
          </p>
        </div>
        {canWrite && !channel.joined && channel.visibility === "public" && !channel.archived ? (
          <JoinButton channelId={channel.id} onJoined={onChanged} />
        ) : null}
        {canWrite ? null : <span className="text-xs text-muted">View only</span>}
        <MuteToggle surface="channel" targetId={channel.id} />
        {canManage ? <ArchiveButton channel={channel} onChanged={onChanged} /> : null}
      </header>
      {canManage ? <RenameChannel channel={channel} onChanged={onChanged} /> : null}
      {canManage && channel.visibility === "private" ? (
        <MemberEditor channelId={channel.id} people={people} me={me} />
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div className={cn("flex min-h-0 w-full flex-col border-border sm:w-64 sm:border-r", topicId && "hidden sm:flex")}>
          <TopicList
            channel={channel}
            topics={topics}
            activeId={topicId}
            canWrite={canWrite}
            loading={topicsQ.isLoading}
            error={topicsQ.error}
            onSelect={setTopicId}
            onStarted={(id) => {
              setTopicId(id);
              refresh();
            }}
          />
        </div>
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !topicId && "hidden sm:flex")}>
          {topic ? (
            <TopicThread
              topic={topic}
              topics={topics}
              messages={messages}
              me={me}
              people={people}
              canManage={canManage}
              canPost={canWrite && channel.joined && !channel.archived}
              closedNote={channel.archived ? "This channel is archived." : "Join the channel to reply."}
              onBack={() => setTopicId(null)}
              onChanged={refresh}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">
              Open a topic, or start one.
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function JoinButton({ channelId, onJoined }: { channelId: number; onJoined: () => void }) {
  const [error, setError] = useState("");
  const join = useMutation({
    mutationFn: () => joinChatChannel({ data: { channelId } }),
    onSuccess: () => onJoined(),
    onError: (err) => setError(messageOf(err)),
  });
  return (
    <div className="flex flex-col items-end">
      <Button type="button" size="sm" data-help="chat-join" disabled={join.isPending} onClick={() => join.mutate()}>
        Join
      </Button>
      {error ? <p className="mt-1 max-w-40 text-right text-[11px] text-danger">{error}</p> : null}
    </div>
  );
}

function ArchiveButton({ channel, onChanged }: { channel: ChannelSummary; onChanged: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const archive = useMutation({
    mutationFn: () => archiveChatChannel({ data: { channelId: channel.id, archived: !channel.archived } }),
    onSuccess: () => {
      setConfirm(false);
      onChanged();
    },
    onError: (err) => setError(messageOf(err)),
  });
  if (!confirm) {
    return (
      <Button type="button" size="sm" variant="secondary" onClick={() => setConfirm(true)}>
        {channel.archived ? "Restore" : "Archive"}
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Button type="button" size="sm" variant="danger" disabled={archive.isPending} onClick={() => archive.mutate()}>
        {channel.archived ? "Restore channel" : "Archive channel"}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(false)}>
        Cancel
      </Button>
      {error ? <span className="text-[11px] text-danger">{error}</span> : null}
    </div>
  );
}

function RenameChannel({ channel, onChanged }: { channel: ChannelSummary; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(channel.name);
  const [description, setDescription] = useState(channel.description);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setName(channel.name);
    setDescription(channel.description);
  }, [channel.id, channel.name, channel.description]);
  const draft = { name: name.trim(), description: description.trim() };
  const baseline = { name: channel.name, description: channel.description };
  const { dirty } = useDirtyForm({ value: draft, baseline, warn: open });
  const save = useMutation({
    mutationFn: () => renameChatChannel({ data: { channelId: channel.id, name: draft.name, description: draft.description } }),
    onSuccess: () => {
      setError(null);
      setOpen(false);
      onChanged();
    },
    onError: (err) => setError(messageOf(err)),
  });
  if (!open) {
    return (
      <div className="border-b border-border px-3 py-1.5">
        <button type="button" className="text-xs text-muted underline-offset-2 hover:underline" onClick={() => setOpen(true)}>
          Rename channel
        </button>
      </div>
    );
  }
  return (
    <form
      className="border-b border-border px-3 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        home="local"
        dirty={dirty}
        pending={save.isPending}
        valid={draft.name.length > 0}
        error={error}
        saveLabel="Save"
        onSave={() => save.mutate()}
        onDiscard={() => {
          setName(channel.name);
          setDescription(channel.description);
          setError(null);
          setOpen(false);
        }}
      />
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <Input aria-label="Channel name" value={name} maxLength={CHANNEL_NAME_MAX} onChange={(event) => setName(event.target.value)} />
        <Input
          aria-label="Channel description"
          value={description}
          maxLength={CHANNEL_DESCRIPTION_MAX}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
    </form>
  );
}

function MemberEditor({ channelId, people, me }: { channelId: number; people: Person[]; me: string }) {
  const membersQ = useQuery({
    queryKey: ["chat-channel-members", channelId],
    queryFn: () => listChatChannelMembers({ data: { channelId } }),
  });
  const [ids, setIds] = useState<string[] | null>(null);
  const [seen, setSeen] = useState(channelId);
  if (seen !== channelId) {
    setSeen(channelId);
    setIds(null);
  }
  const current = ids ?? membersQ.data ?? [];
  const save = useMutation({
    mutationFn: (userIds: string[]) => setChatChannelMembers({ data: { channelId, userIds } }),
    onSuccess: (result) => setIds(result.userIds),
  });
  function toggle(userId: string) {
    const next = current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId];
    setIds(next);
    save.mutate(next);
  }
  const roster = people.filter((person) => person.userId !== me);
  return (
    <div className="border-b border-border px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted">People in this private channel</p>
        <MutationStatus pending={save.isPending} error={save.isError} success={save.isSuccess} onRetry={() => save.mutate(current)} />
      </div>
      {save.isError ? <p className="mt-1 text-xs text-danger">{messageOf(save.error)}</p> : null}
      <ul className="mt-1 max-h-32 space-y-1 overflow-auto">
        {roster.length === 0 ? <li className="text-xs text-muted">No other people in this shop yet.</li> : null}
        {roster.map((person) => (
          <li key={person.userId}>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={current.includes(person.userId)} onChange={() => toggle(person.userId)} />
              <span className="truncate">{person.name}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TopicList({
  channel,
  topics,
  activeId,
  canWrite,
  loading,
  error,
  onSelect,
  onStarted,
}: {
  channel: ChannelSummary;
  topics: { id: number; title: string; replyCount: number; lastActivity: string; unreadCount: number }[];
  activeId: number | null;
  canWrite: boolean;
  loading: boolean;
  error: unknown;
  onSelect: (id: number) => void;
  onStarted: (id: number) => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Topics</p>
      </div>
      {canWrite && channel.joined && !channel.archived ? <NewTopic channelId={channel.id} onStarted={onStarted} /> : null}
      {!channel.joined && !channel.archived ? (
        <p className="border-b border-border px-3 py-2 text-xs text-muted">Join this channel to start a topic.</p>
      ) : null}
      {channel.archived ? <p className="border-b border-border px-3 py-2 text-xs text-muted">Archived. New topics stay closed.</p> : null}
      <ul className="min-h-0 flex-1 overflow-auto" data-help="chat-topics">
        {loading ? <li className="px-3 py-3 text-sm text-muted">Loading topics…</li> : null}
        {error ? <li className="px-3 py-3 text-sm text-danger">{messageOf(error)}</li> : null}
        {!loading && topics.length === 0 ? <li className="px-3 py-4 text-sm text-muted">No topics yet.</li> : null}
        {topics.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onSelect(item.id)}
              className={cn("flex w-full flex-col items-start gap-0.5 px-3 py-2.5 text-left hover:bg-raised", activeId === item.id && "bg-raised")}
            >
              <span className="flex w-full items-center gap-2">
                <span className="truncate text-sm font-medium">{item.title}</span>
                <UnreadCount count={item.unreadCount} />
              </span>
              <span className="flex w-full items-center justify-between gap-2 text-xs text-muted">
                <span>{item.replyCount === 1 ? "1 reply" : `${item.replyCount} replies`}</span>
                <DeviceTime iso={item.lastActivity} withDate />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function NewTopic({ channelId, onStarted }: { channelId: number; onStarted: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const start = useMutation({
    mutationFn: () => startChatTopic({ data: { channelId, title: title.trim(), body: body.trim() } }),
    onSuccess: (result) => {
      setTitle("");
      setBody("");
      setError("");
      setOpen(false);
      onStarted(result.topic.id);
    },
    onError: (err) => setError(messageOf(err)),
  });
  if (!open) {
    return (
      <div className="border-b border-border px-3 py-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
          New topic
        </Button>
      </div>
    );
  }
  return (
    <form
      className="space-y-2 border-b border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim() || !body.trim()) return;
        start.mutate();
      }}
    >
      <Input
        aria-label="Topic title"
        className="h-9"
        placeholder="New topic"
        value={title}
        maxLength={TOPIC_TITLE_MAX}
        onChange={(event) => setTitle(event.target.value)}
      />
      <Input
        aria-label="First message"
        className="h-9"
        placeholder="First message"
        value={body}
        maxLength={4000}
        onChange={(event) => setBody(event.target.value)}
      />
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={start.isPending || !title.trim() || !body.trim()}>
          Start topic
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function TopicThread({
  topic,
  topics,
  messages,
  me,
  people,
  canManage,
  canPost,
  closedNote,
  onBack,
  onChanged,
}: {
  topic: { id: number; title: string };
  topics: { id: number; title: string }[];
  messages: ChatChannelMessage[];
  me: string;
  people: { userId: string; name: string }[];
  canManage: boolean;
  canPost: boolean;
  closedNote: string;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editBody, setEditBody] = useState("");
  const qc = useQueryClient();
  const lastId = messages.at(-1)?.id ?? 0;
  useEffect(() => {
    if (!lastId) return;
    void markChatTopicRead({ data: { topicId: topic.id, messageId: lastId } }).then(() => onChanged());
  }, [topic.id, lastId]);
  const send = useMutation({
    mutationFn: (body: string) => replyChatTopic({ data: { topicId: topic.id, body } }),
    onSuccess: (rows) => {
      qc.setQueryData(["chat-topic-messages", topic.id], rows);
      setDraft("");
      setError("");
      onChanged();
    },
    onError: (err) => setError(messageOf(err)),
  });
  const others = topics.filter((item) => item.id !== topic.id);
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <button type="button" className="text-sm text-muted sm:hidden" onClick={onBack}>
          Topics
        </button>
        <div className="min-w-0 flex-1">
          {canManage ? (
            <TopicRename topicId={topic.id} title={topic.title} onChanged={onChanged} />
          ) : (
            <p className="truncate text-sm font-medium">{topic.title}</p>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
        {messages.map((message) => (
          <article key={message.id} className="mb-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-xs font-medium">{message.userId === me ? "You" : message.name}</p>
              <p className="text-[10px] text-muted">
                <DeviceTime iso={message.createdAt} withDate />
              </p>
            </div>
            {message.deleted ? (
              <p className="mt-0.5 text-sm italic text-muted">{DELETED_PLACEHOLDER}</p>
            ) : editing === message.id ? (
              <form
                className="mt-1 flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void editChatChannelMessage({ data: { messageId: message.id, body: editBody.trim() } })
                    .then(() => {
                      setEditing(null);
                      onChanged();
                    })
                    .catch((err) => setError(messageOf(err)));
                }}
              >
                <Input value={editBody} maxLength={4000} onChange={(event) => setEditBody(event.target.value)} />
                <Button type="submit" size="sm" disabled={!editBody.trim()}>
                  Save
                </Button>
              </form>
            ) : (
              <p className="mt-0.5 text-sm">
                <ChatText body={message.body} me={me} />
                {message.editedAt ? <span className="ml-1 text-[10px] text-muted">edited</span> : null}
                <MessageActions
                  mine={message.userId === me}
                  canDelete={canPost && (message.userId === me || canManage)}
                  deleted={message.deleted}
                  onEdit={
                    canPost
                      ? () => {
                          setEditing(message.id);
                          setEditBody(message.body);
                        }
                      : undefined
                  }
                  onDelete={canPost ? () => {
                    void deleteChatChannelMessage({ data: { messageId: message.id } })
                      .then(() => onChanged())
                      .catch((err) => setError(messageOf(err)));
                  } : undefined}
                />
              </p>
            )}
            {message.attachments.map((file) => (
              <a key={file.id} className="mt-1 block text-xs underline" href={`/api/chat-file?id=${file.id}`}>
                {file.filename}
              </a>
            ))}
            {canManage && others.length > 0 ? (
              <label className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                Move
                <select
                  aria-label={`Move message by ${message.name}`}
                  className="h-7 rounded-sm border border-border bg-surface px-1 text-xs text-fg"
                  defaultValue=""
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    event.target.value = "";
                    if (!next) return;
                    void moveChatMessage({ data: { messageId: message.id, topicId: next } })
                      .then(() => onChanged())
                      .catch((err) => setError(messageOf(err)));
                  }}
                >
                  <option value="">Another topic</option>
                  {others.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </article>
        ))}
      </div>
      {canPost ? (
        <form
          data-help="chat-topic-compose"
          className="flex shrink-0 gap-2 border-t border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            const body = draft.trim();
            if (!body) return;
            send.mutate(body);
          }}
        >
          <MentionField
            value={draft}
            placeholder="Reply. Type @ to mention someone."
            people={people}
            me={me}
            onChange={setDraft}
            onAttach={(file) => {
              if (file.size > 25 * 1024 * 1024) {
                setError("That file is over 25 MB.");
                return;
              }
              void fileToBase64(file)
                .then((bytes) =>
                  uploadChatFile({
                    data: {
                      surface: "channel",
                      topicId: topic.id,
                      filename: file.name,
                      contentType: file.type,
                      caption: draft.trim(),
                      bytes,
                    },
                  }),
                )
                .then(() => {
                  setDraft("");
                  onChanged();
                })
                .catch((err) => setError(messageOf(err)));
            }}
          />
          <Button type="submit" disabled={send.isPending || !draft.trim()}>
            Send
          </Button>
        </form>
      ) : (
        <p className="shrink-0 border-t border-border px-3 py-2 text-xs text-muted">{closedNote}</p>
      )}
      {error ? <p className="px-3 pb-2 text-xs text-danger">{error}</p> : null}
    </>
  );
}

function TopicRename({ topicId, title, onChanged }: { topicId: number; title: string; onChanged: () => void }) {
  const [value, setValue] = useState(title);
  useEffect(() => setValue(title), [topicId, title]);
  const save = useAutoSave({
    value: value.trim(),
    saved: title,
    enabled: value.trim().length > 0,
    onSave: async (next) => {
      await renameChatTopic({ data: { topicId, title: next } });
      onChanged();
    },
  });
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Input
        aria-label="Topic title"
        className="h-8"
        value={value}
        maxLength={TOPIC_TITLE_MAX}
        onChange={(event) => setValue(event.target.value)}
        onBlur={save.onBlur}
      />
      <SaveStatus status={save.status} onRetry={save.retry} />
    </div>
  );
}
