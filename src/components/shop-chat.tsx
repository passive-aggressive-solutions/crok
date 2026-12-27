import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Phone, PhoneOff, Video } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { peekGroupJoin, clearGroupJoin, takeOpenThread } from "@/components/chat-bus";
import { useChatLiveOn } from "@/components/chat-live";
import { ChannelRail, ChannelStage as ChannelBoard, CreateChannelDialog } from "@/components/chat-board";
import { ChatStage, parseWire, type CallMedia, type LiveCall, type Wire } from "@/components/chat-stage";
import { GroupCall, type GroupSession } from "@/components/group-call";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { Input } from "@/components/ui/input";
import { listChatChannels } from "@/lib/chat-channels";
import {
  deleteChatThreadMessage,
  editChatThreadMessage,
  markChatThreadRead,
  searchChat,
  uploadChatFile,
} from "@/lib/chat-stage2";
import { ChatText, MentionField, MessageActions, MuteToggle, UnreadCount, fileToBase64 } from "@/components/chat-text";
import { onChatSignal } from "@/lib/chat-live-client";
import { formatLocalTime } from "@/lib/clock-time";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import {
  chatHeartbeat,
  getChatPrefs,
  listChatMessages,
  listChatPeople,
  listChatThreads,
  openDirect,
  openGroup,
  pullSignals,
  pushSignal,
  sendChat,
  type ChatMessage,
} from "@/lib/chat";
import { answerCallRing, declineCallRing, reportNoAnswer } from "@/lib/call-phone-ring";
import { startCallTone } from "@/lib/call-ring-tone";
import { canEditModule } from "@/lib/module-grant-core";
import { groupCallStatus, leaveGroupCall, listOpenGroupCalls } from "@/lib/rtc";
import { useMyAccess } from "@/lib/use-access";
import { cn } from "@/lib/cn";
import { PHONE_TAPS } from "@/lib/tap";

export function ShopChat({ focusCall, acceptCall = false }: { focusCall?: number; acceptCall?: boolean }) {
  const canWrite = canEditModule(useMyAccess(), "chat");
  const { user } = useCurrentUserState();
  const me = user?.id || "";
  const qc = useQueryClient();
  const [openId, setOpenId] = useState<number | null>(null);
  const [channelId, setChannelId] = useState<number | null>(null);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<{ surface: string; messageId: number; title: string; body: string; channelId: number | null; topicId: number | null; conversationId: number | null }[]>([]);
  const [draft, setDraft] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [groupTitle, setGroupTitle] = useState("");
  const [call, setCall] = useState<LiveCall | null>(null);
  const [callTry, setCallTry] = useState(0);
  const [incoming, setIncoming] = useState<LiveCall | null>(null);
  const [group, setGroup] = useState<GroupSession | null>(null);
  const [groupInvite, setGroupInvite] = useState<{ conversationId: number; fromName: string } | null>(null);
  const [groupNote, setGroupNote] = useState("");
  const groupJoined = useRef<number | null>(null);
  const acceptedCall = useRef(false);
  const hangupRef = useRef(true);
  const lastSignal = useRef(0);
  const iceHold = useRef<RTCIceCandidateInit[]>([]);
  const wireHandler = useRef<((from: string, msg: Wire) => void) | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const live = useChatLiveOn();

  const peopleQ = useQuery({
    queryKey: ["chat-people"],
    queryFn: () => listChatPeople(),
    refetchInterval: live ? false : 12_000,
  });
  const threadsQ = useQuery({
    queryKey: ["chat-threads"],
    queryFn: () => listChatThreads(),
    refetchInterval: live ? false : 4_000,
  });
  const channelsQ = useQuery({
    queryKey: ["chat-channels"],
    queryFn: () => listChatChannels(),
    refetchInterval: live ? false : 2_000,
  });
  const msgsQ = useQuery({
    queryKey: ["chat-msgs", openId],
    queryFn: () => listChatMessages({ data: { conversationId: openId! } }),
    enabled: Boolean(openId),
    refetchInterval: live ? false : group ? 2_000 : call ? 8_000 : 2_000,
  });

  const prefsQ = useQuery({
    queryKey: ["chat-prefs"],
    queryFn: () => getChatPrefs(),
    staleTime: 30_000,
  });
  const gateQ = useQuery({
    queryKey: ["group-call-gate"],
    queryFn: () => groupCallStatus(),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const groupOn = gateQ.data?.available === true;
  const openCallsQ = useQuery({
    queryKey: ["group-calls-open"],
    queryFn: () => listOpenGroupCalls(),
    enabled: groupOn,
    refetchInterval: 8_000,
  });

  useEffect(() => {
    void chatHeartbeat({ data: { inCall: Boolean(call) } });
    const t = window.setInterval(() => {
      void chatHeartbeat({ data: { inCall: Boolean(call) } });
    }, 15_000);
    return () => window.clearInterval(t);
  }, [call]);

  useEffect(() => {
    if (prefsQ.data?.ring === false) return;
    if (!incoming && !groupInvite) return;
    return startCallTone("ring");
  }, [incoming, groupInvite, prefsQ.data?.ring]);

  useEffect(() => {
    let alive = true;
    function handle(s: { id: number; fromUser: string; conversationId: number; payload: string }) {
      if (!alive) return;
      if (s.id && s.id <= lastSignal.current) return;
      if (s.id) lastSignal.current = Math.max(lastSignal.current, s.id);
      const msg = parseWire(s.payload);
      if (!msg) return;
      wireHandler.current?.(s.fromUser, msg);
      if (msg.t === "ice") iceHold.current.push(msg.candidate);
      if (msg.t === "offer" && !call) {
        iceHold.current = msg.sdp ? iceHold.current.slice(-12) : [];
        const person = (peopleQ.data ?? []).find((p) => p.userId === s.fromUser);
        setIncoming({
          conversationId: s.conversationId,
          peerId: s.fromUser,
          peerName: person?.name || "Teammate",
          media: msg.media,
          direction: "in",
          remoteSdp: msg.sdp,
          queuedIce: [...iceHold.current],
        });
        setOpenId(s.conversationId);
      }
      if (msg.t === "hangup") {
        setIncoming((cur) => (cur && cur.peerId === s.fromUser ? null : cur));
        setCall((cur) => (cur && cur.peerId === s.fromUser ? null : cur));
      }
      if (msg.t === "group-call") {
        const person = (peopleQ.data ?? []).find((p) => p.userId === s.fromUser);
        setGroupInvite({ conversationId: s.conversationId, fromName: person?.name || "Teammate" });
        setOpenId(s.conversationId);
      }
      if (msg.t === "group-end") {
        setGroupInvite((cur) => (cur && cur.conversationId === s.conversationId ? null : cur));
        setGroup((cur) => (cur && cur.conversationId === s.conversationId ? null : cur));
      }
    }
    if (live) return onChatSignal(handle);
    let timer = 0;
    async function tick() {
      try {
        const batch = await pullSignals({ data: { after: lastSignal.current } });
        if (!alive) return;
        for (const s of batch) handle(s);
      } catch {
        /* poll again */
      }
    }
    void tick();
    timer = window.setInterval(tick, call || incoming ? 800 : 2_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [live, call, incoming, peopleQ.data, group]);

  useEffect(() => {
    if (openId) setChannelId(null);
  }, [openId]);

  useEffect(() => {
    const id = focusCall || takeOpenThread();
    if (id) setOpenId(id);
  }, [focusCall]);

  useEffect(() => {
    const id = peekGroupJoin();
    if (!id || !groupOn || groupJoined.current === id) return;
    groupJoined.current = id;
    void joinGroup(id).finally(() => clearGroupJoin());
  }, [groupOn]);

  useEffect(() => {
    if (!acceptCall || acceptedCall.current || !incoming || (focusCall && incoming.conversationId !== focusCall)) return;
    acceptedCall.current = true;
    setCall({ ...incoming, queuedIce: [...iceHold.current] });
    setIncoming(null);
    void answerCallRing({ data: { conversationId: incoming.conversationId } });
  }, [acceptCall, incoming, focusCall]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [msgsQ.data?.length, openId]);

  const people = peopleQ.data ?? [];
  const threads = threadsQ.data ?? [];
  const messages = msgsQ.data ?? [];
  const channels = channelsQ.data?.channels ?? [];
  const canManageChannels = channelsQ.data?.canManage === true;
  const activeChannel = channels.find((channel) => channel.id === channelId) ?? null;
  const thread = threads.find((t) => t.id === openId) ?? null;
  const lastMsgId = messages.at(-1)?.id ?? 0;

  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) {
      setHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchChat({ data: { term } }).then(setHits).catch(() => setHits([]));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!openId || !lastMsgId || channelId) return;
    void markChatThreadRead({ data: { conversationId: openId, messageId: lastMsgId } }).then(() => {
      void qc.invalidateQueries({ queryKey: ["chat-threads"] });
    });
  }, [openId, lastMsgId, channelId, qc]);

  function focusChannel(id: number) {
    setChannelId(id);
    setOpenId(null);
    setPicking(false);
  }
  const others = useMemo(() => people.filter((p) => p.userId !== me), [people, me]);

  const send = useMutation({
    mutationFn: (body: string) => sendChat({ data: { conversationId: openId!, body } }),
    onSuccess: (rows) => {
      qc.setQueryData(["chat-msgs", openId], rows);
      void qc.invalidateQueries({ queryKey: ["chat-threads"] });
      setDraft("");
    },
  });
  const startDirect = useMutation({
    mutationFn: (userId: string) => openDirect({ data: { userId } }),
    onSuccess: (res) => {
      setOpenId(res.id);
      setPicking(false);
      void qc.invalidateQueries({ queryKey: ["chat-threads"] });
    },
  });
  const startGroup = useMutation({
    mutationFn: () => openGroup({ data: { title: groupTitle, userIds: picked } }),
    onSuccess: (res) => {
      setOpenId(res.id);
      setPicking(false);
      setPicked([]);
      setGroupTitle("");
      void qc.invalidateQueries({ queryKey: ["chat-threads"] });
    },
  });

  const peer = thread?.members.find((m) => m.userId !== me);
  const canCall = Boolean(thread && thread.kind === "direct" && peer);
  const canGroup = Boolean(thread && thread.kind === "group" && groupOn);
  const liveThreads = new Set((openCallsQ.data ?? []).map((c) => c.threadId));

  async function joinGroup(conversationId: number) {
    setGroupNote("");
    let body: {
      error?: string;
      token?: string;
      url?: string;
      role?: string;
      publish?: boolean;
      created?: boolean;
    } = {};
    try {
      const res = await fetch("/api/rtc/token", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId }),
      });
      body = (await res.json().catch(() => ({}))) as typeof body;
      if (!res.ok || !body.token || !body.url) {
        if (body.error === "group_calls_off") {
          void qc.invalidateQueries({ queryKey: ["group-call-gate"] });
          return;
        }
        setGroupNote(body.error && body.error !== "unauthorized" && body.error !== "not_found" ? body.error : "Could not join the meeting.");
        return;
      }
    } catch {
      setGroupNote("Could not join the meeting.");
      return;
    }
    if (body.created) {
      void sendChat({ data: { conversationId, body: "started a group call", kind: "call" } });
    }
    setCall(null);
    setIncoming(null);
    setGroupInvite(null);
    setOpenId(conversationId);
    setGroup({
      conversationId,
      token: body.token,
      url: body.url,
      role: body.role === "host" ? "host" : "participant",
      publish: body.publish !== false,
    });
    void qc.invalidateQueries({ queryKey: ["group-calls-open"] });
    void qc.invalidateQueries({ queryKey: ["chat-msgs", conversationId] });
  }

  function startCall(media: CallMedia) {
    if (!thread || !peer) return;
    void sendChat({
      data: {
        conversationId: thread.id,
        body: media === "video" ? "started a video call" : "started a voice call",
        kind: "call",
      },
    });
    setIncoming(null);
    setCall({
      conversationId: thread.id,
      peerId: peer.userId,
      peerName: peer.name,
      media,
      direction: "out",
    });
  }

  return (
    <div className={cn("relative flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-surface", PHONE_TAPS)}>
      <aside className={cn("flex w-full shrink-0 flex-col border-r border-border sm:w-72", (openId || channelId) && "hidden sm:flex")}>
        <form className="border-b border-border p-2" onSubmit={(event) => event.preventDefault()}>
          <div className="flex items-center gap-2">
            <Input
              data-help="chat-search"
              value={search}
              placeholder="Search messages"
              aria-label="Search messages"
              onChange={(event) => setSearch(event.target.value)}
            />
            <span className="shrink-0 text-[10px] uppercase tracking-wide text-muted">{live ? "Live" : "Polling"}</span>
          </div>
          {hits.length > 0 ? (
            <ul className="mt-1 max-h-36 overflow-auto">
              {hits.map((hit) => (
                <li key={`${hit.surface}-${hit.messageId}`}>
                  <button
                    type="button"
                    className="block w-full truncate px-1 py-1 text-left text-xs hover:bg-raised"
                    onClick={() => {
                      if (hit.surface === "channel" && hit.channelId) focusChannel(hit.channelId);
                      if (hit.surface === "thread" && hit.conversationId) {
                        setOpenId(hit.conversationId);
                        setChannelId(null);
                      }
                      setSearch("");
                      setHits([]);
                    }}
                  >
                    <span className="font-medium">{hit.title}</span>
                    <span className="text-muted"> {hit.body}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </form>
        <ChannelRail
          channels={channels}
          activeId={channelId}
          canManage={canManageChannels && canWrite}
          onSelect={focusChannel}
          onAdd={() => setCreatingChannel(true)}
        />
        <div className="flex min-h-0 flex-1 basis-0 flex-col border-t border-border" data-help="chat-threads">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Direct and groups</p>
          {canWrite ? (
          <Button type="button" size="sm" variant="secondary" data-help="chat-new" onClick={() => setPicking((v) => !v)}>
            {picking ? "Close" : "New"}
          </Button>
          ) : (
            <span className="text-xs text-muted">View only</span>
          )}
        </div>
        {canWrite && picking ? (
          <div className="border-b border-border p-3">
            <p className="text-xs text-muted">Private thread. Pick one person, or a few for a group.</p>
            <Input
              className="mt-2 h-9"
              placeholder="Group name (optional)"
              value={groupTitle}
              onChange={(e) => setGroupTitle(e.target.value)}
            />
            <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
              {others.map((p) => (
                <li key={p.userId}>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={picked.includes(p.userId)}
                      onChange={() =>
                        setPicked((cur) =>
                          cur.includes(p.userId) ? cur.filter((id) => id !== p.userId) : [...cur, p.userId],
                        )
                      }
                    />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <Dot on={p.online} busy={p.inCall} />
                  </label>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex gap-2">
              <Button
                type="button"
                size="sm"
                disabled={picked.length !== 1 || startDirect.isPending}
                onClick={() => startDirect.mutate(picked[0])}
              >
                Message
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={picked.length < 2 || startGroup.isPending}
                onClick={() => startGroup.mutate()}
              >
                Group
              </Button>
            </div>
          </div>
        ) : null}
        <ul className="min-h-0 flex-1 overflow-auto">
          {threads.length === 0 ? (
            <li className="px-3 py-6 text-sm text-muted">No threads yet. New starts one.</li>
          ) : (
            threads.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => {
                    setOpenId(t.id);
                    setChannelId(null);
                  }}
                  className={cn(
                    "flex w-full flex-col items-start gap-0.5 px-3 py-2.5 text-left hover:bg-raised",
                    openId === t.id && "bg-raised",
                  )}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm font-medium">{t.title}</span>
                      <UnreadCount count={t.unreadCount} />
                    </span>
                    <span className="shrink-0 text-[10px] uppercase tracking-wide text-muted">
                      {liveThreads.has(t.id) ? "live" : t.kind === "group" ? "group" : ""}
                    </span>
                  </span>
                  <span className="w-full truncate text-xs text-muted">{t.lastBody || "—"}</span>
                </button>
              </li>
            ))
          )}
        </ul>
        </div>
      </aside>

      {creatingChannel && canManageChannels && canWrite ? (
        <CreateChannelDialog
          onClose={() => setCreatingChannel(false)}
          onCreated={(id) => {
            setCreatingChannel(false);
            focusChannel(id);
            void qc.invalidateQueries({ queryKey: ["chat-channels"] });
          }}
        />
      ) : null}

      {activeChannel ? (
        <ChannelBoard
          channel={activeChannel}
          canManage={canManageChannels && canWrite}
          canWrite={canWrite}
          people={people}
          me={me}
          onBack={() => setChannelId(null)}
          onChanged={() => void qc.invalidateQueries({ queryKey: ["chat-channels"] })}
        />
      ) : null}

      <section className={cn("flex min-w-0 flex-1 flex-col", (activeChannel || !openId) && "hidden sm:flex", activeChannel && "sm:hidden")}>
        {!openId ? (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">
            Pick a channel or a person. Channels are for the company. Threads stay in the shop.
          </div>
        ) : group && group.conversationId === openId ? (
          <GroupCall
            session={group}
            title={thread?.title || "Group meeting"}
            me={me}
            messages={messages}
            onSend={async (body) => {
              const rows = await sendChat({ data: { conversationId: openId, body } });
              qc.setQueryData(["chat-msgs", openId], rows);
              void qc.invalidateQueries({ queryKey: ["chat-threads"] });
            }}
            onLeave={() => {
              const id = group.conversationId;
              void leaveGroupCall({ data: { conversationId: id } });
              setGroup(null);
              void qc.invalidateQueries({ queryKey: ["group-calls-open"] });
            }}
          />
        ) : call && call.conversationId === openId ? (
          <ChatStage
            key={`${call.conversationId}-${call.peerId}-${callTry}`}
            call={call}
            onNoAnswer={() => {
              void reportNoAnswer({ data: { conversationId: call.conversationId } }).then(() => {
                void qc.invalidateQueries({ queryKey: ["chat-msgs", call.conversationId] });
              });
            }}
            hangupRef={hangupRef}
            onRetry={() => {
              const media = call.media;
              hangupRef.current = false;
              setCall(null);
              setCallTry((n) => n + 1);
              window.setTimeout(() => {
                hangupRef.current = true;
                startCall(media);
              }, 0);
            }}
            onHangup={() => {
              if (peer) {
                void sendChat({
                  data: { conversationId: openId, body: "ended the call", kind: "hangup" },
                });
              }
              setCall(null);
            }}
            onWire={(fn) => {
              wireHandler.current = fn;
              return () => {
                wireHandler.current = null;
              };
            }}
          />
        ) : (
          <>
            <header className="flex items-center gap-2 border-b border-border px-3 py-2">
              <button
                type="button"
                className="text-sm text-muted sm:hidden"
                onClick={() => setOpenId(null)}
              >
                Back
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{thread?.title || "Thread"}</p>
                {openId ? <MuteToggle surface="thread" targetId={openId} /> : null}
                <p className="text-xs text-muted">
                  {canCall
                    ? "Private. Voice or video when you both pick up."
                    : canGroup
                      ? liveThreads.has(thread!.id)
                        ? "Meeting in progress."
                        : "Group. Start a meeting, or keep typing."
                      : "Group text. Voice and video stay 1:1."}
                </p>
              </div>
              {canWrite && canGroup && thread ? (
                <Button type="button" size="sm" data-help="chat-group-call" onClick={() => void joinGroup(thread.id)}>
                  {liveThreads.has(thread.id) ? "Join meeting" : "Group call"}
                </Button>
              ) : null}
              {canWrite && canCall ? (
                <>
                  <Button type="button" size="icon" variant="secondary" aria-label="Voice call" data-help="chat-call" onClick={() => startCall("audio")}>
                    <Phone className="size-4" />
                  </Button>
                  <Button type="button" size="icon" variant="secondary" aria-label="Video call" onClick={() => startCall("video")}>
                    <Video className="size-4" />
                  </Button>
                </>
              ) : null}
            </header>
            {groupNote ? <p className="border-b border-border px-3 py-2 text-sm text-danger">{groupNote}</p> : null}
            {groupInvite && groupInvite.conversationId === openId && !group ? (
              <div className="flex items-center justify-between gap-2 border-b border-border bg-raised px-3 py-2">
                <p className="text-sm">{groupInvite.fromName} started a group call</p>
                <div className="flex gap-2">
                  {canWrite ? (
                  <Button type="button" size="sm" onClick={() => void joinGroup(groupInvite.conversationId)}>
                    Join
                  </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void declineCallRing({ data: { conversationId: groupInvite.conversationId } });
                      setGroupInvite(null);
                    }}
                  >
                    Decline
                  </Button>
                </div>
              </div>
            ) : null}
            {incoming && incoming.conversationId === openId ? (
              <div className="flex items-center justify-between gap-2 border-b border-border bg-raised px-3 py-2" data-testid="incoming-call-bar" role="status">
                <p className="flex min-w-0 items-center gap-1.5 text-sm">
                  <Phone className="size-4 shrink-0" aria-hidden />
                  <span className="truncate">
                    {incoming.peerName} is calling · {incoming.media === "video" ? "video" : "voice"}
                  </span>
                </p>
                <div className="flex gap-2">
                  {canWrite ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      const next = incoming;
                      setCall({ ...next, queuedIce: [...iceHold.current] });
                      setIncoming(null);
                      void answerCallRing({ data: { conversationId: next.conversationId } });
                    }}
                  >
                    Answer
                  </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void pushSignal({
                        data: {
                          conversationId: incoming.conversationId,
                          toUser: incoming.peerId,
                          payload: JSON.stringify({ t: "hangup" }),
                        },
                      });
                      setIncoming(null);
                    }}
                  >
                    <PhoneOff className="size-3.5" aria-hidden />
                    Decline
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
              {messages.map((m) => (
                <Bubble
                  key={m.id}
                  msg={m}
                  mine={m.userId === me}
                  me={me}
                  canWrite={canWrite}
                  canDelete={canWrite && (m.userId === me || canManageChannels)}
                  onChanged={() => void qc.invalidateQueries({ queryKey: ["chat-msgs", openId] })}
                />
              ))}
              <div ref={bottomRef} />
            </div>
            {canWrite ? <form
              data-help="chat-compose"
              className="flex gap-2 border-t border-border p-3"
              onSubmit={(e) => {
                e.preventDefault();
                const body = draft.trim();
                if (!body || !openId) return;
                send.mutate(body);
              }}
            >
              <MentionField
                value={draft}
                placeholder="Message. Type @ to mention someone."
                people={people}
                me={me}
                onChange={setDraft}
                onAttach={(file) => {
                  if (!openId) return;
                  if (file.size > 25 * 1024 * 1024) return;
                  void fileToBase64(file).then((bytes) =>
                    uploadChatFile({
                      data: {
                        surface: "thread",
                        conversationId: openId,
                        filename: file.name,
                        contentType: file.type,
                        caption: draft.trim(),
                        bytes,
                      },
                    }),
                  ).then(() => {
                    setDraft("");
                    void qc.invalidateQueries({ queryKey: ["chat-msgs", openId] });
                  });
                }}
              />
              <Button type="submit" disabled={send.isPending || !draft.trim()}>
                Send
              </Button>
            </form> : <p className="border-t border-border p-3 text-xs text-muted">View only</p>}
          </>
        )}
      </section>
    </div>
  );
}

function Dot({ on, busy }: { on: boolean; busy: boolean }) {
  const tone = busy ? "warn" : on ? "ok" : "off";
  const label = busy ? "In a call" : on ? "Active" : "Away";
  return <StatusDot tone={tone} label={label} />;
}

function Bubble({
  msg,
  mine,
  me,
  canWrite,
  canDelete,
  onChanged,
}: {
  msg: ChatMessage;
  mine: boolean;
  me: string;
  canWrite: boolean;
  canDelete: boolean;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editBody, setEditBody] = useState(msg.body);
  const [error, setError] = useState("");
  if (msg.kind === "missed") {
    return (
      <p className="my-2 text-center text-[11px] text-muted" data-testid="missed-call-line">
        {msg.body} · {when(msg.createdAt)}
      </p>
    );
  }
  const system = msg.kind === "call" || msg.kind === "hangup";
  if (system) {
    return (
      <p className="my-2 text-center text-[11px] text-muted">
        {msg.name} {msg.body} · {when(msg.createdAt)}
      </p>
    );
  }
  return (
    <div className={cn("mb-2 flex", mine ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-md px-3 py-1.5 text-sm",
          mine ? "bg-primary text-primary-fg" : "bg-raised text-fg",
        )}
      >
        {!mine ? <p className="text-[10px] font-medium uppercase tracking-wide opacity-70">{msg.name}</p> : null}
        {msg.deleted ? (
          <p className="italic text-muted">This message was deleted.</p>
        ) : (
          <p>
            <ChatText body={msg.body} me={me} />
            {msg.editedAt ? <span className="ml-1 text-[10px] opacity-70">edited</span> : null}
          </p>
        )}
        {editing ? (
          <form
            className="mt-1 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void editChatThreadMessage({ data: { messageId: msg.id, body: editBody.trim() } })
                .then(() => {
                  setEditing(false);
                  onChanged();
                })
                .catch((err) => setError(err instanceof Error ? err.message : "Couldn't save."));
            }}
          >
            <Input value={editBody} maxLength={4000} onChange={(event) => setEditBody(event.target.value)} />
            <Button type="submit" size="sm" disabled={!editBody.trim()}>
              Save
            </Button>
          </form>
        ) : null}
        {canWrite && !msg.deleted && !editing ? (
          <MessageActions
            mine={mine}
            canDelete={canDelete}
            deleted={msg.deleted}
            onEdit={() => {
              setEditBody(msg.body);
              setEditing(true);
            }}
            onDelete={() => {
              void deleteChatThreadMessage({ data: { messageId: msg.id } })
                .then(() => onChanged())
                .catch((err) => setError(err instanceof Error ? err.message : "Couldn't delete."));
            }}
          />
        ) : null}
        {msg.attachments?.map((file) => (
          <a key={file.id} className="mt-1 block text-xs underline" href={`/api/chat-file?id=${file.id}`}>
            {file.filename}
          </a>
        ))}
        {error ? <p className="text-[10px] text-danger">{error}</p> : null}
        <p className={cn("mt-0.5 text-[10px]", mine ? "opacity-70" : "text-muted")}>{when(msg.createdAt)}</p>
      </div>
    </div>
  );
}

function when(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return formatLocalTime(d);
}
