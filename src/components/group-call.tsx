import { useEffect, useState, type JSX } from "react";
import type { ChatMessage } from "@/lib/chat";
import { LAZY_LOAD_TIMEOUT_MS, loadWithTimeout } from "@/lib/chunk-reload";

export type GroupSession = {
  conversationId: number;
  token: string;
  url: string;
  role: "host" | "participant";
  publish: boolean;
};

export type GroupCallRoomProps = {
  session: GroupSession;
  title: string;
  me: string;
  messages: ChatMessage[];
  onSend: (body: string) => Promise<void>;
  onLeave: () => void;
};

/** Loads the meeting room in the browser. The page stays usable when the video server is off. */
export function GroupCall(props: GroupCallRoomProps) {
  const [Room, setRoom] = useState<((p: GroupCallRoomProps) => JSX.Element) | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    loadWithTimeout(import("@/components/group-call-room"), LAZY_LOAD_TIMEOUT_MS, "The meeting room")
      .then((mod) => {
        if (alive) setRoom(() => mod.GroupCallRoom);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [attempt]);
  if (failed) {
    return (
      <p className="p-4 text-sm text-muted" role="alert">
        Could not open the meeting.{" "}
        <button type="button" className="underline" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
        {" · "}
        <button type="button" className="underline" onClick={() => window.location.reload()}>
          Reload
        </button>
      </p>
    );
  }
  if (!Room) return <p className="p-4 text-sm text-muted">Opening the meeting…</p>;
  return <Room {...props} />;
}
