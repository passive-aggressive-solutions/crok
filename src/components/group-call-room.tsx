import {
  DisconnectButton,
  GridLayout,
  LiveKitRoom,
  ParticipantTile,
  RoomAudioRenderer,
  StartAudio,
  TrackToggle,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks,
} from "@livekit/components-react";
import "@livekit/components-styles";
import { Track } from "livekit-client";
import { useEffect, useRef, useState } from "react";
import type { GroupCallRoomProps } from "@/components/group-call";
import { Button } from "@/components/ui/button";
import type { ChatMessage } from "@/lib/chat";
import { cn } from "@/lib/cn";
import { endGroupCall, muteGroupMember, removeGroupMember } from "@/lib/rtc";

type Tab = "stage" | "people" | "chat";

export function GroupCallRoom(props: GroupCallRoomProps) {
  return (
    <LiveKitRoom
      token={props.session.token}
      serverUrl={props.session.url}
      connect
      audio={props.session.publish}
      video={props.session.publish}
      onDisconnected={props.onLeave}
      options={{ adaptiveStream: true, dynacast: true }}
      data-lk-theme="default"
      className="flex min-h-0 flex-1 flex-col bg-bg"
    >
      <RoomAudioRenderer />
      <Meeting {...props} />
    </LiveKitRoom>
  );
}

function Meeting(props: GroupCallRoomProps) {
  const [tab, setTab] = useState<Tab>("stage");
  const [note, setNote] = useState("");
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const raised = localParticipant.attributes?.hand === "up";
  const host = props.session.role === "host";

  async function toggleHand() {
    const role = localParticipant.attributes?.role || props.session.role;
    await localParticipant.setAttributes({ role, hand: raised ? "" : "up" });
  }

  async function end() {
    setNote("");
    try {
      await endGroupCall({ data: { conversationId: props.session.conversationId } });
      room.disconnect();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not end the meeting.");
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{props.title || "Group meeting"}</p>
          <p className="text-xs text-muted">{host ? "You are the host." : props.session.publish ? "In the meeting." : "Listening."}</p>
        </div>
        <StartAudio label="Tap to hear" />
        {host ? (
          <Button type="button" size="sm" variant="danger" onClick={() => void end()}>
            End
          </Button>
        ) : null}
        <DisconnectButton className="!h-9 !rounded-sm !px-3 !text-sm">Leave</DisconnectButton>
      </header>
      <div className="flex shrink-0 gap-1 border-b border-border px-2 py-1" role="tablist">
        {(
          [
            ["stage", "Stage"],
            ["people", "People"],
            ["chat", "Chat"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              "rounded-sm px-3 py-1.5 text-sm",
              tab === id ? "bg-raised text-fg" : "text-muted hover:text-fg",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-2">
        {tab === "stage" ? <Stage /> : null}
        {tab === "people" ? (
          <People
            host={host}
            me={props.me}
            conversationId={props.session.conversationId}
            onNote={setNote}
          />
        ) : null}
        {tab === "chat" ? <InCallChat messages={props.messages} me={props.me} onSend={props.onSend} /> : null}
      </div>
      {note ? <p className="shrink-0 px-3 pb-1 text-xs text-danger">{note}</p> : null}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2">
        {props.session.publish ? (
          <>
            <TrackToggle source={Track.Source.Microphone} />
            <TrackToggle source={Track.Source.Camera} />
            <TrackToggle source={Track.Source.ScreenShare} />
          </>
        ) : (
          <span className="text-xs text-muted">This meeting is full for cameras. You can still talk in chat.</span>
        )}
        <Button type="button" size="sm" variant={raised ? "primary" : "secondary"} aria-pressed={raised} onClick={() => void toggleHand()}>
          {raised ? "Hand up" : "Raise hand"}
        </Button>
      </div>
    </div>
  );
}

function Stage() {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const people = useParticipants();
  const screen = tracks.find((t) => t.source === Track.Source.ScreenShare);
  const speaking = tracks.find((t) => t.source === Track.Source.Camera && t.participant.isSpeaking);
  const featured = screen ?? speaking ?? tracks[0];
  const rest = tracks.filter((t) => t !== featured);
  const who = people.find((p) => p.isSpeaking);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="shrink-0 truncate text-xs text-muted">
        {who ? `Speaking · ${who.name || "Teammate"}` : "Waiting for someone to speak"}
      </p>
      <div className="min-h-0 flex-1 overflow-hidden rounded-md bg-black">
        {featured ? (
          <GridLayout tracks={[featured]} className="h-full">
            <ParticipantTile />
          </GridLayout>
        ) : (
          <p className="p-4 text-sm text-muted">Waiting for cameras…</p>
        )}
      </div>
      {rest.length ? (
        <div className="h-24 shrink-0">
          <GridLayout tracks={rest} className="h-full">
            <ParticipantTile />
          </GridLayout>
        </div>
      ) : null}
    </div>
  );
}

function People({
  host,
  me,
  conversationId,
  onNote,
}: {
  host: boolean;
  me: string;
  conversationId: number;
  onNote: (msg: string) => void;
}) {
  const people = useParticipants();
  const [busy, setBusy] = useState("");
  async function run(id: string, kind: "mute" | "remove") {
    if (kind === "remove" && !window.confirm("Remove this person from the meeting?")) return;
    setBusy(id + kind);
    onNote("");
    try {
      const data = { conversationId, userId: id };
      if (kind === "mute") await muteGroupMember({ data });
      else await removeGroupMember({ data });
    } catch (err) {
      onNote(err instanceof Error ? err.message : "Could not update that person.");
    } finally {
      setBusy("");
    }
  }
  return (
    <ul className="min-h-0 flex-1 overflow-auto rounded-md border border-border">
      {people.map((p) => {
        const name = p.name || "Teammate";
        const hand = p.attributes?.hand === "up";
        const isHost = p.attributes?.role === "host";
        return (
          <li key={p.identity} className="flex items-center gap-2 border-b border-border px-2 py-2 last:border-b-0">
            <span className="min-w-0 flex-1 truncate text-sm">
              {name}
              {isHost ? " · host" : ""}
              {hand ? " · hand up" : ""}
              {p.isMicrophoneEnabled ? "" : " · muted"}
            </span>
            {host && p.identity !== me ? (
              <>
                <Button type="button" size="sm" variant="secondary" disabled={busy === p.identity + "mute"} onClick={() => void run(p.identity, "mute")}>
                  Mute
                </Button>
                <Button type="button" size="sm" variant="danger" disabled={busy === p.identity + "remove"} onClick={() => void run(p.identity, "remove")}>
                  Remove
                </Button>
              </>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function InCallChat({
  messages,
  me,
  onSend,
}: {
  messages: ChatMessage[];
  me: string;
  onSend: (body: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto px-1">
        {messages.map((m) => (
          <p key={m.id} className={cn("mb-2 text-sm", m.userId === me ? "text-right" : "text-left")}>
            <span className="text-[10px] uppercase tracking-wide text-muted">{m.userId === me ? "You" : m.name}</span>
            <span className={cn("mt-0.5 block whitespace-pre-wrap break-words rounded-md px-3 py-1.5", m.userId === me ? "bg-primary text-primary-fg" : "bg-raised")}>
              {m.body}
            </span>
          </p>
        ))}
        <div ref={endRef} />
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const body = draft.trim();
          if (!body || busy) return;
          setBusy(true);
          void onSend(body)
            .then(() => setDraft(""))
            .finally(() => setBusy(false));
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={4000}
          placeholder="Message the meeting"
          className="h-9 min-w-0 flex-1 rounded-sm border border-border bg-bg px-3 text-sm"
        />
        <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
          Send
        </Button>
      </form>
    </div>
  );
}
