import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Phone, PhoneOff } from "lucide-react";
import { parseWire, type CallMedia } from "@/components/chat-stage";
import { Button } from "@/components/ui/button";
import { startCallTone } from "@/lib/call-ring-tone";
import { chatHeartbeat, getChatPrefs, listChatPeople, pullSignals, pushSignal } from "@/lib/chat";
import { declineCallRing } from "@/lib/call-phone-ring";
import { readStored, removeStored } from "@/lib/legacy-keys";

const SIGNAL_KEY = "crok.chatSignalAfter";
const OPEN_KEY = "crok.chatOpenId";
const GROUP_KEY = "crok.chatGroupJoin";

function readAfter() {
  try {
    const n = Number(readStored(sessionStorage, SIGNAL_KEY) || "0");
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeAfter(n: number) {
  try {
    sessionStorage.setItem(SIGNAL_KEY, String(n));
  } catch {
    /* private mode */
  }
}

export function rememberOpenThread(id: number) {
  try {
    sessionStorage.setItem(OPEN_KEY, String(id));
  } catch {
    /* private mode */
  }
}

export function rememberGroupJoin(id: number) {
  try {
    sessionStorage.setItem(GROUP_KEY, String(id));
  } catch {
    /* private mode */
  }
}

export function peekGroupJoin() {
  try {
    const n = Number(sessionStorage.getItem(GROUP_KEY) || "");
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function clearGroupJoin() {
  try {
    sessionStorage.removeItem(GROUP_KEY);
  } catch {
    /* private mode */
  }
}

export function takeOpenThread() {
  try {
    const raw = readStored(sessionStorage, OPEN_KEY);
    if (!raw) return null;
    removeStored(sessionStorage, OPEN_KEY);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

type Ring = {
  conversationId: number;
  fromUser: string;
  peerName: string;
  media: CallMedia | "group";
};

/** Presence + signaling while the desk is open. ShopChat still polls faster in a live call. */
export function ChatBus() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const last = useRef(readAfter());
  const [ring, setRing] = useState<Ring | null>(null);
  const [toneOn, setToneOn] = useState(true);

  useEffect(() => {
    if (pathname.startsWith("/chat")) return;
    void chatHeartbeat({ data: { inCall: false } });
    const t = window.setInterval(() => {
      void chatHeartbeat({ data: { inCall: false } });
    }, 15_000);
    return () => window.clearInterval(t);
  }, [pathname]);

  useEffect(() => {
    let alive = true;
    async function tick() {
      try {
        const batch = await pullSignals({ data: { after: last.current } });
        if (!alive) return;
        for (const s of batch) {
          last.current = Math.max(last.current, s.id);
          writeAfter(last.current);
          const msg = parseWire(s.payload);
          if (!msg) continue;
          if (msg.t === "hangup") {
            setRing((cur) => (cur && cur.conversationId === s.conversationId ? null : cur));
          }
          if (msg.t === "group-end") {
            setRing((cur) => (cur && cur.media === "group" && cur.conversationId === s.conversationId ? null : cur));
          }
          if (msg.t === "offer" || msg.t === "group-call") {
            const people = await listChatPeople();
            if (!alive) return;
            const person = people.find((p) => p.userId === s.fromUser);
            setRing({
              conversationId: s.conversationId,
              fromUser: s.fromUser,
              peerName: person?.name || "Teammate",
              media: msg.t === "group-call" ? "group" : msg.media,
            });
            rememberOpenThread(s.conversationId);
          }
        }
      } catch {
        /* poll again */
      }
    }
    void tick();
    const t = window.setInterval(tick, 2_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);

  useEffect(() => {
    void getChatPrefs()
      .then((prefs) => setToneOn(prefs.ring !== false))
      .catch(() => setToneOn(true));
  }, []);

  useEffect(() => {
    if (!ring || !toneOn || pathname.startsWith("/chat")) return;
    return startCallTone("ring");
  }, [ring, toneOn, pathname]);

  if (!ring || pathname.startsWith("/chat")) return null;

  const label =
    ring.media === "group"
      ? `${ring.peerName} started a group call`
      : `${ring.peerName} is calling · ${ring.media === "video" ? "video" : "voice"}`;

  return (
    <div className="no-print border-b border-border bg-raised" data-testid="incoming-call-banner" role="status">
      <div className="mx-auto flex max-w-[88rem] items-center justify-between gap-2 px-3 py-2 sm:px-4">
        <p className="flex min-w-0 items-center gap-1.5 text-sm">
          <Phone className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              rememberOpenThread(ring.conversationId);
              if (ring.media === "group") {
                rememberGroupJoin(ring.conversationId);
                void navigate({ to: "/chat", search: { call: ring.conversationId } });
                return;
              }
              void navigate({ to: "/chat", search: { call: ring.conversationId, accept: 1 } });
            }}
          >
            {ring.media === "group" ? "Join" : "Answer"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              if (ring.media === "group") {
                void declineCallRing({ data: { conversationId: ring.conversationId } });
              } else {
                void pushSignal({
                  data: {
                    conversationId: ring.conversationId,
                    toUser: ring.fromUser,
                    payload: JSON.stringify({ t: "hangup" }),
                  },
                });
              }
              setRing(null);
            }}
          >
            <PhoneOff className="size-3.5" aria-hidden />
            Decline
          </Button>
        </div>
      </div>
    </div>
  );
}
