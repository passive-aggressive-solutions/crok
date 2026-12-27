import { Mic, MicOff, PhoneOff, Video, VideoOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CALL_RING_TIMEOUT_MS } from "@/lib/call-phone-ring-core";
import { startCallTone } from "@/lib/call-ring-tone";
import { cn } from "@/lib/cn";
import { chatHeartbeat, pushSignal } from "@/lib/chat";
import { cachedIce, fallbackIce, forceRelay, loadIce } from "@/lib/ice-client";


export type CallMedia = "audio" | "video";

export type LiveCall = {
  conversationId: number;
  peerId: string;
  peerName: string;
  media: CallMedia;
  direction: "out" | "in";
  remoteSdp?: RTCSessionDescriptionInit;
  queuedIce?: RTCIceCandidateInit[];
};

export type Wire =
  | { t: "offer"; media: CallMedia; sdp: RTCSessionDescriptionInit }
  | { t: "answer"; sdp: RTCSessionDescriptionInit }
  | { t: "ice"; candidate: RTCIceCandidateInit }
  | { t: "hangup" }
  | { t: "group-call" }
  | { t: "group-end" };

export function parseWire(raw: string): Wire | null {
  try {
    const v = JSON.parse(raw) as Wire;
    if (v && typeof v === "object" && "t" in v) return v;
  } catch {
    /* ignore */
  }
  return null;
}

export function ChatStage({
  call,
  onHangup,
  onWire,
  onNoAnswer,
  onRetry,
  hangupRef,
}: {
  call: LiveCall;
  onHangup: () => void;
  onWire: (handler: (from: string, msg: Wire) => void) => () => void;
  onNoAnswer?: () => void;
  onRetry?: () => void;
  /** When false, unmount does not send hangup. Retry uses this so the next offer is not cancelled. */
  hangupRef?: { current: boolean };
}) {
  const localRef = useRef<HTMLVideoElement>(null);
  const remoteRef = useRef<HTMLVideoElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(call.media === "audio");
  const [status, setStatus] = useState(call.direction === "out" ? "Calling…" : "Connecting…");
  const [noAnswer, setNoAnswer] = useState(false);
  const [failed, setFailed] = useState("");
  const statusRef = useRef(status);
  statusRef.current = status;
  const told = useRef(false);
  const noAnswerRef = useRef(onNoAnswer);
  noAnswerRef.current = onNoAnswer;

  useEffect(() => {
    void loadIce();
  }, []);

  useEffect(() => {
    if (status === "Live") setNoAnswer(false);
  }, [status]);

  useEffect(() => {
    told.current = false;
    if (call.direction !== "out") return;
    const timer = window.setTimeout(() => {
      if (statusRef.current !== "Calling…" || told.current) return;
      told.current = true;
      setNoAnswer(true);
      noAnswerRef.current?.();
    }, CALL_RING_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [call.conversationId, call.peerId, call.direction]);

  useEffect(() => {
    if (call.direction !== "out" || noAnswer || status !== "Calling…") return;
    return startCallTone("ringback");
  }, [call.conversationId, call.direction, noAnswer, status]);

  useEffect(() => {
    let gone = false;
    // /api/ice is prefetched when chat opens; use it if ready, else STUN fallback.
    const ice = cachedIce() ?? fallbackIce();
    const pc = new RTCPeerConnection({
      iceServers: ice.iceServers,
      iceTransportPolicy: forceRelay() && ice.turn ? "relay" : "all",
    });
    pcRef.current = pc;
    const pendingIce: RTCIceCandidateInit[] = [];

    async function send(payload: Wire) {
      await pushSignal({
        data: {
          conversationId: call.conversationId,
          toUser: call.peerId,
          payload: JSON.stringify(payload),
        },
      });
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) void send({ t: "ice", candidate: ev.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") setStatus("Live");
      if (pc.connectionState === "failed") setFailed("Could not connect. Same shop network works best.");
      if (pc.connectionState === "disconnected" || pc.connectionState === "closed") setStatus("Ended");
    };
    pc.ontrack = (ev) => {
      const el = remoteRef.current;
      if (el) el.srcObject = ev.streams[0] || new MediaStream(ev.track ? [ev.track] : []);
    };

    async function boot() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: call.media === "video",
        });
        if (gone) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (localRef.current) localRef.current.srcObject = stream;
        for (const track of stream.getTracks()) pc.addTrack(track, stream);
        await chatHeartbeat({ data: { inCall: true } });
        if (call.direction === "out") {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          await send({ t: "offer", media: call.media, sdp: offer });
        } else if (call.remoteSdp) {
          await pc.setRemoteDescription(call.remoteSdp);
          for (const c of [...pendingIce, ...(call.queuedIce ?? [])]) await pc.addIceCandidate(c);
          pendingIce.length = 0;
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await send({ t: "answer", sdp: answer });
          setStatus("Live");
        }
      } catch (err) {
        setFailed(err instanceof Error ? err.message : "Microphone or camera blocked.");
      }
    }

    const stopListen = onWire(async (from, msg) => {
      if (from !== call.peerId) return;
      if (msg.t === "hangup") {
        onHangup();
        return;
      }
      if (msg.t === "ice") {
        if (pc.remoteDescription) await pc.addIceCandidate(msg.candidate);
        else pendingIce.push(msg.candidate);
        return;
      }
      if (msg.t === "answer" && call.direction === "out") {
        await pc.setRemoteDescription(msg.sdp);
        for (const c of pendingIce) await pc.addIceCandidate(c);
        pendingIce.length = 0;
        setStatus("Live");
      }
      if (msg.t === "offer" && call.direction === "in" && !pc.currentRemoteDescription) {
        await pc.setRemoteDescription(msg.sdp);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await send({ t: "answer", sdp: answer });
      }
    });

    void boot();
    return () => {
      gone = true;
      stopListen();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      pc.close();
      pcRef.current = null;
      void chatHeartbeat({ data: { inCall: false } });
      if (hangupRef?.current === false) return;
      void pushSignal({
        data: {
          conversationId: call.conversationId,
          toUser: call.peerId,
          payload: JSON.stringify({ t: "hangup" } satisfies Wire),
        },
      }).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.conversationId, call.peerId, call.media, call.direction]);

  function toggleMute() {
    const next = !muted;
    streamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    setMuted(next);
  }

  function toggleCam() {
    if (call.media !== "video") return;
    const next = !camOff;
    streamRef.current?.getVideoTracks().forEach((t) => {
      t.enabled = !next;
    });
    setCamOff(next);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-black">
      <div className="relative min-h-0 flex-1">
        <video
          ref={remoteRef}
          autoPlay
          playsInline
          className={cn("h-full w-full object-cover", call.media === "audio" && "hidden")}
        />
        {call.media === "audio" ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <p className="font-display text-2xl font-semibold text-white">{call.peerName}</p>
            <p className="flex items-center justify-center gap-1.5 text-sm text-white/70">
              {noAnswer ? <PhoneOff className="size-4" aria-hidden /> : null}
              {noAnswer ? "No answer" : status}
            </p>
          </div>
        ) : (
          <p className="absolute left-3 top-3 rounded-sm bg-black/50 px-2 py-1 text-xs text-white">
            {call.peerName} · {noAnswer ? "No answer" : status}
          </p>
        )}
        <video
          ref={localRef}
          autoPlay
          muted
          playsInline
          className={cn(
            "absolute bottom-3 right-3 w-28 rounded-sm border border-white/20 object-cover sm:w-36",
            (camOff || call.media === "audio") && "hidden",
          )}
        />
      </div>
      {failed ? <p className="px-3 py-2 text-center text-xs text-danger">{failed}</p> : null}
      {noAnswer ? (
        <div className="flex flex-wrap items-center justify-center gap-2 px-3 py-3" role="status" data-testid="no-answer-panel">
          <p className="flex items-center gap-1.5 text-sm text-white">
            <PhoneOff className="size-4" aria-hidden />
            No answer
          </p>
          {onRetry ? (
            <Button type="button" size="sm" onClick={onRetry}>
              Retry
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="secondary" onClick={onHangup}>
            Close
          </Button>
        </div>
      ) : null}
      <div className={cn("flex items-center justify-center gap-2 px-3 py-3", noAnswer && "hidden")}>
        <Button type="button" size="icon" variant="secondary" onClick={toggleMute} aria-label="Mute">
          {muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
        </Button>
        {call.media === "video" ? (
          <Button type="button" size="icon" variant="secondary" onClick={toggleCam} aria-label="Camera">
            {camOff ? <VideoOff className="size-4" /> : <Video className="size-4" />}
          </Button>
        ) : null}
        <Button type="button" size="icon" variant="danger" onClick={onHangup} aria-label="Hang up">
          <PhoneOff className="size-4" />
        </Button>
      </div>
    </div>
  );
}
