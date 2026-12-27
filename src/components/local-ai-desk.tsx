import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { MutationStatus, SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Button } from "@/components/ui/button";
import { ContextMenu, menuPointFromButton, menuRowHandlers, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import {
  createAiThread,
  deleteAiModel,
  deleteAiThread,
  getAiAllowlist,
  getAiAudit,
  getAiChatImage,
  getAiDesk,
  getAiThread,
  renameAiModel,
  saveAiCaps,
  saveChatStudio,
  saveAiModel,
  setAiThreadModel,
  setDefaultAiModel,
} from "@/lib/ai-chat";
import {
  aiComposerPlaceholder,
  aiDeskNote,
  aiDeskTitle,
  chatModelChoices,
  displayNameForModel,
  modelIdField,
  noEnabledModelsNote,
  normModel,
  preferredChatModelId,
  type AiAuditRow,
  type AiCaps,
  type AiMessage,
  type AiModel,
  type AiThread,
} from "@/lib/ai-chat-core";
import { LocalAiDocuments } from "@/components/local-ai-documents";
import { LocalAiImages } from "@/components/local-ai-images";
import { LocalAiStudio } from "@/components/local-ai-studio";
import { ChatStudioCards } from "@/components/chat-studio-card";
import { CHAT_STUDIO_HINT, CHAT_STUDIO_LABEL, CHAT_STUDIO_OWNER_ONLY, MAKES_MEDIA_LABEL } from "@/lib/ai-chat-tools-core";
import { getAiLibrary } from "@/lib/ai-docs";
import { getHelperModelSetting, refreshHelperIndex, setHelperBackend, setHelperModelSetting } from "@/lib/helper-brain";
import { screenModelAnswer } from "@/lib/ai-guard";
import { declaredVideoMime, MAX_CHAT_VIDEO_BYTES, screenVisionAnswer, VIDEO_MODEL_MSG, VIDEO_SIZE_MSG, VIDEO_TYPE_MSG } from "@/lib/ai-vision-check";
import { attachChatFollow, sizePhoneLog } from "@/lib/ai-chat-scroll.js";
import { formatAnswerMeta, formatPromptNote, liveSpeed, modelWaitKind, readAiNdjson, speedFromCounts, tickGpuStatus, type SpeedFigures } from "@/lib/ai-speed";
import { GrokSettings } from "@/components/grok-settings";
import { LabGpuNotice, LabGpuSwitch } from "@/components/lab-gpu-notice";
import { getLocalAiAvailable, openLocalAi } from "@/lib/local-ai";
import type { GrokUsage } from "@/lib/grok-shop";
import { cn } from "@/lib/cn";
import { LEAVE_PROMPT, unsavedActive } from "@/lib/save-standard";
import { PHONE_TAPS } from "@/lib/tap";

type Desk = {
  threads: AiThread[];
  models: AiModel[];
  caps: AiCaps | null;
  isAdmin: boolean;
  grok: GrokUsage;
  chatStudio: { enabled: boolean; canChange: boolean; models: string[] };
  visionFallback: { modelId: string; displayName: string; seesVideo: boolean } | null;
};
type Tab = "chat" | "images" | "studio" | "documents" | "models" | "audit";

export function LocalAiDesk() {
  const qc = useQueryClient();
  const desk = useQuery({ queryKey: ["ai-desk"], queryFn: () => getAiDesk() });
  const anything = useQuery({ queryKey: ["local-ai-available"], queryFn: () => getLocalAiAvailable(), staleTime: 300_000 });
  const [tab, setTab] = useState<Tab>("chat");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [chatBackend, setChatBackend] = useState<"local" | "grok" | null>(null);
  const openAnything = useMutation({
    mutationFn: async () => {
      const popup = window.open("about:blank", "_blank");
      try {
        const { url } = await openLocalAi();
        if (popup) popup.location.href = url;
        else window.location.assign(url);
      } catch (err) {
        popup?.close();
        throw err;
      }
    },
  });

  function pick(next: Tab) {
    if (next === tab) return;
    if (unsavedActive() && !window.confirm(LEAVE_PROMPT)) return;
    setTab(next);
  }

  const data = desk.data;
  return (
    <div data-testid="local-ai" className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", PHONE_TAPS)}>
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-display text-xl font-semibold tracking-tight sm:text-2xl" data-testid="ai-title">{aiDeskTitle(chatBackend)}</h1>
          <p className="text-xs text-muted">{aiDeskNote(chatBackend)}</p>
        </div>
        <LabGpuSwitch />
        {anything.data?.enabled ? (
          <Button type="button" size="sm" variant="secondary" disabled={openAnything.isPending} onClick={() => openAnything.mutate()}>
            {openAnything.isPending ? "Opening…" : "Open AnythingLLM"}
          </Button>
        ) : null}
      </div>
      {openAnything.error ? <p className="mt-1 text-xs text-danger">{(openAnything.error as Error).message}</p> : null}
      {data ? (
        <div role="tablist" aria-label={aiDeskTitle(chatBackend)} className="mt-2 flex shrink-0 gap-1 overflow-x-auto border-b border-border pb-px">
          {(
            data.isAdmin
              ? ([
                  ["chat", "Chat"],
                  ["images", "Images"],
                  ["studio", "Studio"],
                  ["documents", "Documents"],
                  ["models", "Models"],
                  ["audit", "Audit"],
                ] as const)
              : ([
                  ["chat", "Chat"],
                  ["images", "Images"],
                  ["studio", "Studio"],
                ] as const)
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-help={id === "documents" ? "ai-documents" : id === "images" ? "ai-images" : id === "studio" ? "ai-studio" : undefined}
              aria-selected={tab === id}
              onClick={() => pick(id)}
              className={cn(
                "h-8 shrink-0 rounded-t-sm border border-b-0 px-3 text-xs font-medium max-sm:h-11 max-sm:min-w-11",
                tab === id ? "-mb-px border-border bg-surface text-fg" : "border-transparent text-muted hover:text-fg",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {tab === "chat" || tab === "documents" || tab === "studio" ? (
        <div className="mt-2 shrink-0 empty:hidden">
          <LabGpuNotice />
        </div>
      ) : null}
      {desk.isError ? <p className="mt-3 text-sm text-danger">{(desk.error as Error).message}</p> : null}
      {desk.isPending ? <p className="mt-3 text-sm text-muted">Loading…</p> : null}
      {data && tab === "images" ? <LocalAiImages /> : null}
      {data && tab === "studio" ? <LocalAiStudio /> : null}
      {data && tab === "chat" ? (
        <ChatPane
          desk={data}
          threadId={threadId}
          onThread={setThreadId}
          onThreads={() => void qc.invalidateQueries({ queryKey: ["ai-desk"] })}
          onOpenModels={data.isAdmin ? () => pick("models") : null}
          onBackend={setChatBackend}
        />
      ) : null}
      {data?.isAdmin && tab === "documents" ? <LocalAiDocuments /> : null}
      {data?.isAdmin && data.caps && tab === "models" ? <ModelsPane caps={data.caps} models={data.models} chatStudio={data.chatStudio} /> : null}
      {data?.isAdmin && tab === "audit" ? <AuditPane /> : null}
    </div>
  );
}

function ChatPane({
  desk,
  threadId,
  onThread,
  onThreads,
  onOpenModels,
  onBackend,
}: {
  desk: Desk;
  threadId: string | null;
  onThread: (id: string | null) => void;
  onThreads: () => void;
  onOpenModels: (() => void) | null;
  onBackend: (backend: "local" | "grok" | null) => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<{ name: string; base64: string }[]>([]);
  const [video, setVideo] = useState<{ name: string; type: string; base64: string } | null>(null);
  const [videoNote, setVideoNote] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const jumpRef = useRef<HTMLButtonElement>(null);
  const followRef = useRef<ReturnType<typeof attachChatFollow> | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const [pending, setPending] = useState("");
  const [waitNote, setWaitNote] = useState("");
  const [waitAt, setWaitAt] = useState(0);
  const [failedSend, setFailedSend] = useState<{ text: string; images: { name: string; base64: string }[]; video: { name: string; type: string; base64: string } | null } | null>(null);
  const [live, setLive] = useState<{ text: string; startedAt: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live?.startedAt && !waitNote) return;
    const id = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [live?.startedAt, waitNote]);
  const liveFigures = live?.startedAt ? liveSpeed(live.text.length, now - live.startedAt) : null;
  useEffect(() => {
    const scroller = scrollerRef.current;
    const jump = jumpRef.current;
    if (!threadId || !scroller || !jump) return;
    setAtLatest(true);
    const follow = attachChatFollow({ scroller, jump, onFollowing: setAtLatest });
    followRef.current = follow;
    return () => {
      follow.destroy();
      followRef.current = null;
    };
  }, [threadId]);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const apply = () => sizePhoneLog(frame);
    apply();
    const ro = new ResizeObserver(apply);
    const shell = frame.closest(".crok-shell");
    const form = frame.parentElement?.querySelector("[data-help='ai-composer']");
    const header = shell?.querySelector(":scope > .crok-column > header");
    if (shell instanceof Element) ro.observe(shell);
    if (form instanceof Element) ro.observe(form);
    if (header instanceof Element) ro.observe(header);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", apply);
    window.addEventListener("resize", apply);
    const mq = window.matchMedia("(max-width: 767px)");
    mq.addEventListener("change", apply);
    return () => {
      ro.disconnect();
      vv?.removeEventListener("resize", apply);
      window.removeEventListener("resize", apply);
      mq.removeEventListener("change", apply);
    };
  }, [threadId]);
  const thread = useQuery({
    queryKey: ["ai-thread", threadId],
    queryFn: () => getAiThread({ data: { id: threadId! } }),
    enabled: Boolean(threadId),
  });
  const preferred = preferredChatModelId(desk.models);
  const make = useMutation({
    mutationFn: () => createAiThread({ data: { modelId: preferred || undefined } }),
    onSuccess: (row) => {
      onThread(row.id);
      onThreads();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteAiThread({ data: { id } }),
    onSuccess: () => {
      onThread(null);
      onThreads();
    },
  });
  const pickModel = useMutation({
    mutationFn: (modelId: string) => setAiThreadModel({ data: { id: threadId!, modelId } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["ai-thread", threadId] });
      onThreads();
    },
  });
  const send = useMutation({
    mutationFn: async (payload: { text: string; images: { name: string; base64: string }[]; video: { name: string; type: string; base64: string } | null }) => {
      const res = await fetch("/api/ai-chat-stream", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/x-ndjson" },
        body: JSON.stringify({ threadId, text: payload.text, images: payload.images, video: payload.video ?? undefined }),
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: unknown };
        throw new Error(typeof data.error === "string" ? data.error : "The model did not answer.");
      }
      let messages: AiMessage[] | null = null;
      await readAiNdjson(res.body, (event) => {
        if (event.type === "delta") {
          setWaitNote("");
          setLive((cur) => ({ text: `${cur?.text ?? ""}${event.text}`, startedAt: cur?.startedAt || Date.now() }));
          return;
        }
        if (event.type === "status") {
          setWaitNote(event.message);
          setWaitAt(Date.now());
          return;
        }
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "done") messages = event.messages as AiMessage[];
      });
      if (!messages) throw new Error("The model did not answer.");
      return { messages };
    },
    onMutate: (payload) => {
      setDraft("");
      setFailedSend(null);
      setPending(payload.text || (payload.video ? "Video" : payload.images.length ? "Image" : ""));
      setWaitNote("");
      setWaitAt(0);
      setLive({ text: "", startedAt: 0 });
      setAtLatest(true);
      followRef.current?.pin("send");
    },
    onSuccess: (res) => {
      setPending("");
      setWaitNote("");
      setWaitAt(0);
      setFailedSend(null);
      setFiles([]);
      setVideo(null);
      setVideoNote("");
      setLive(null);
      qc.setQueryData(["ai-thread", threadId], (old: { thread: { id: string; title: string; modelId: string }; messages: unknown[] } | undefined) =>
        old ? { ...old, messages: res.messages } : old,
      );
      onThreads();
    },
    onError: (_err, payload) => {
      setPending("");
      setLive(null);
      setWaitNote("");
      setWaitAt(0);
      setDraft(payload.text);
      setFailedSend(payload);
    },
  });
  const enabled = desk.models.filter((m) => m.enabled);
  const savedChoice = thread.data?.thread.modelId || desk.threads.find((t) => t.id === threadId)?.modelId || "";
  const current = savedChoice || preferred;
  const picked = enabled.find((m) => m.modelId === current) ?? null;
  const appliedDefault = useRef<string | null>(null);
  useEffect(() => {
    if (!threadId || !thread.isSuccess || thread.data?.thread.modelId || !preferred) return;
    const key = `${threadId}:${preferred}`;
    if (appliedDefault.current === key) return;
    appliedDefault.current = key;
    pickModel.mutate(preferred);
  }, [preferred, thread.data?.thread.modelId, thread.isSuccess, threadId]);
  const seesImages = picked?.seesImages === true;
  const seesVideo = picked?.seesVideo === true;
  // A picture for a text-only model goes to the picture-reading model for that one message.
  const fallback = desk.visionFallback && desk.visionFallback.modelId !== picked?.modelId ? desk.visionFallback : null;
  const imagesGo = seesImages || Boolean(fallback);
  const videoGoes = seesVideo || Boolean(fallback?.seesVideo);
  useEffect(() => {
    onBackend(threadId ? picked?.backend ?? null : null);
  }, [onBackend, picked?.backend, threadId]);
  const noModels = enabled.length === 0 ? noEnabledModelsNote(Boolean(onOpenModels)) : null;
  const canSend = (draft.trim().length > 0 || files.length > 0 || Boolean(video)) && !send.isPending && (files.length === 0 || imagesGo) && (!video || videoGoes);
  const waitKind = waitNote ? modelWaitKind(waitNote) : "stop";
  const waitShown = waitNote && waitKind !== "stop" ? tickGpuStatus(waitNote, waitAt ? (now - waitAt) / 1000 : 0) : waitNote;

  return (
    <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2 sm:flex-row">
      <div data-help="ai-threads" className="flex shrink-0 gap-1 overflow-x-auto sm:w-56 sm:flex-col sm:overflow-y-auto sm:overflow-x-hidden">
        <Button type="button" size="sm" variant="secondary" data-testid="ai-new" onClick={() => make.mutate()} disabled={make.isPending}>
          New chat
        </Button>
        {make.error ? <p className="text-xs text-danger">{(make.error as Error).message}</p> : null}
        {desk.threads.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onThread(t.id)}
            className={cn(
              "shrink-0 rounded-sm border px-3 text-left text-xs max-sm:min-h-11 sm:w-full sm:py-2",
              t.id === threadId ? "border-border-strong bg-surface text-fg" : "border-transparent text-muted hover:bg-raised hover:text-fg",
            )}
          >
            <span className="line-clamp-2">{t.title}</span>
          </button>
        ))}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {noModels ? (
          <p className="text-sm text-muted">
            {noModels.message}
            {noModels.openModels && onOpenModels ? (
              <>
                {" "}
                <button type="button" className="underline" onClick={onOpenModels}>
                  Models
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        {!threadId && !noModels ? <p className="text-sm text-muted">Start a chat. Pick a model your owner has turned on.</p> : null}
        {threadId ? (
          <>
            <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2">
              <Label className="sr-only" htmlFor="ai-model">Model</Label>
              <select
                id="ai-model"
                data-testid="ai-model-pick"
                className="h-8 max-w-full rounded-sm border border-border bg-bg px-2 text-xs max-sm:h-11"
                value={current}
                onChange={(e) => pickModel.mutate(e.target.value)}
              >
                <option value="" disabled>Pick a model</option>
                {enabled.map((m) => (
                  <option key={m.modelId} value={m.modelId}>
                    {m.displayName}{m.isDefault ? " · Default" : ""}{m.backend === "grok" ? " · Grok" : ""}{m.seesImages ? " · Reads images" : ""}{m.seesVideo ? " · Reads video" : ""}{m.makesMedia ? ` · ${MAKES_MEDIA_LABEL}` : ""}
                  </option>
                ))}
              </select>
              {desk.grok.enabled && picked?.backend === "grok" && desk.grok.level !== "ok" ? (
                <p className="text-xs text-danger" data-testid="grok-cap-note">
                  {desk.grok.level === "block"
                    ? "Grok is blocked at 90% of this month's token cap."
                    : "Grok has used at least 70% of this month's token cap."}
                </p>
              ) : null}
              <MutationStatus pending={pickModel.isPending} error={pickModel.isError} success={pickModel.isSuccess} onRetry={() => current && pickModel.mutate(current)} />
              <Button
                type="button"
                size="sm"
                variant="danger"
                data-testid="ai-delete"
                onClick={() => {
                  if (window.confirm("Delete this chat? This cannot be undone.")) remove.mutate(threadId);
                }}
              >
                Delete
              </Button>
            </div>
            <div ref={frameRef} className="ai-log-frame relative min-h-0 flex-1">
              <div
                ref={scrollerRef}
                data-testid="ai-log"
                className="absolute inset-0 overflow-y-auto overscroll-contain pr-1 [overflow-anchor:none]"
              >
                <div data-chat-follow-content className="space-y-2" style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}>
                  {(thread.data?.messages ?? []).map((m) => (
                    <ChatLine
                      key={m.id}
                      role={m.role}
                      text={m.text}
                      speed={m.speed}
                      servedModel={m.servedModel}
                      backend={m.backend}
                      prompt={formatPromptNote(m.prompt)}
                      source="server"
                      citations={m.citations}
                      images={m.images}
                      studio={m.studio}
                      onMedia={() => followRef.current?.nudge("media")}
                    />
                  ))}
                  {pending ? <ChatLine role="user" text={pending} speed={null} servedModel={null} backend={null} prompt={null} source="server" /> : null}
                  {live?.text ? (
                    <ChatLine
                      role="assistant"
                      text={screenModelAnswer(files.length || video ? screenVisionAnswer(live.text) : live.text)}
                      speed={liveFigures}
                      servedModel={null}
                      backend={null}
                      prompt={null}
                      source="live"
                      onMedia={() => followRef.current?.nudge("media")}
                    />
                  ) : null}
                  {waitShown ? (
                    <p className="text-sm text-muted" data-testid="ai-gpu-wait">
                      {waitShown}
                    </p>
                  ) : null}
                  {send.isPending && !live?.text && !waitShown ? <p className="text-sm text-muted">Thinking…</p> : null}
                  {thread.isError ? <p className="text-sm text-danger">{(thread.error as Error).message}</p> : null}
                  <div data-testid="ai-log-end" />
                </div>
              </div>
              <button
                ref={jumpRef}
                type="button"
                hidden={atLatest}
                data-testid="ai-jump"
                className="absolute bottom-2 left-1/2 z-10 h-11 -translate-x-1/2 rounded-full border border-border bg-surface px-3 text-xs font-medium text-fg shadow-md sm:h-9"
              >
                Jump to latest
              </button>
            </div>
            <form
              data-help="ai-composer"
              className="mt-2 shrink-0 space-y-2"
              style={{ paddingBottom: "max(0px, env(safe-area-inset-bottom))" }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!canSend) return;
                send.mutate({ text: draft, images: files, video });
              }}
            >
              <div className="flex items-end gap-2">
                <Textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={2}
                  placeholder={desk.chatStudio.enabled ? `${aiComposerPlaceholder(picked?.displayName)} Type /image or /video to make one.` : aiComposerPlaceholder(picked?.displayName)}
                  className="min-h-11 flex-1 py-2"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      if (canSend) send.mutate({ text: draft, images: files, video });
                    }
                  }}
                />
                <Button type="button" size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
                  Image
                </Button>
                <Button type="button" size="sm" variant="secondary" data-testid="ai-video" onClick={() => videoRef.current?.click()}>
                  Video
                </Button>
                <Button type="submit" size="sm" data-testid="ai-send" disabled={!canSend}>
                  Send
                </Button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/heic,image/heif,application/pdf"
                multiple
                className="hidden"
                onChange={(e) => {
                  const picked = [...(e.target.files ?? [])].slice(0, 4);
                  e.target.value = "";
                  void Promise.all(picked.map(async (file) => ({ name: file.name, base64: await fileToBase64(file) }))).then((next) => {
                    setFiles((cur) => [...cur, ...next].slice(0, 4));
                  });
                }}
              />
              <input
                ref={videoRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.webm,.mov,.mkv"
                className="hidden"
                data-testid="ai-video-file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  const type = declaredVideoMime(file.name, file.type);
                  if (!type) {
                    setVideo(null);
                    setVideoNote(VIDEO_TYPE_MSG);
                    return;
                  }
                  if (file.size > MAX_CHAT_VIDEO_BYTES) {
                    setVideo(null);
                    setVideoNote(VIDEO_SIZE_MSG);
                    return;
                  }
                  void fileToBase64(file).then((base64) => {
                    setVideoNote("");
                    setVideo({ name: file.name, type, base64 });
                  });
                }}
              />
              {files.length ? (
                <p className="text-xs text-muted">
                  {files.map((file) => file.name).join(", ")}. An image is sent with this message only, then sealed for you.
                  <button type="button" className="ml-2 underline" onClick={() => setFiles([])}>Remove</button>
                </p>
              ) : (
                <p className="text-xs text-muted">PNG, JPEG, WebP, HEIC, or one PDF page. At most 4, and 8 MB each. Location data is removed before the model sees it.</p>
              )}
              {video ? (
                <p className="text-xs text-muted" role="status">
                  Video: {video.name}. It is scanned, sent with this message, and not kept in the chat.
                  <button type="button" className="ml-2 underline" onClick={() => { setVideo(null); setVideoNote(""); }}>Remove</button>
                </p>
              ) : (
                <p className="text-xs text-muted">One MP4, WebM, MOV, or MKV, up to 64 MB.</p>
              )}
              {videoNote ? <p className="text-xs text-danger" role="status">{videoNote}</p> : null}
              {files.length && !seesImages && fallback ? (
                <p className="text-xs text-muted" role="status" data-testid="ai-vision-route">
                  {picked?.displayName || "This model"} reads text only. This message goes to {fallback.displayName}, which reads pictures.
                </p>
              ) : null}
              {files.length && !imagesGo ? (
                <p className="text-xs text-danger" role="status">Text only. This model reads text only, and no picture-reading model is turned on. Pick a model marked Reads images.</p>
              ) : null}
              {video && !videoGoes ? (
                <p className="text-xs text-danger" role="status">Text only. {VIDEO_MODEL_MSG}</p>
              ) : null}
            </form>
            {send.error && !send.isPending ? (
              <div className="mt-1 flex flex-wrap items-center gap-2" role="alert">
                <p className="text-sm text-danger">{(send.error as Error).message}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="ai-retry"
                  disabled={!failedSend}
                  onClick={() => {
                    if (failedSend) send.mutate(failedSend);
                  }}
                >
                  Retry
                </Button>
              </div>
            ) : null}
            {pickModel.error ? <p className="mt-1 text-xs text-danger">{(pickModel.error as Error).message}</p> : null}
            {remove.error ? <p className="mt-1 text-xs text-danger">{(remove.error as Error).message}</p> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

function ChatLine({
  role,
  text,
  speed,
  servedModel,
  backend,
  prompt,
  source,
  citations,
  images,
  studio,
  onMedia,
}: {
  role: "user" | "assistant";
  text: string;
  speed: SpeedFigures | null;
  servedModel?: string | null;
  backend?: "local" | "grok" | null;
  prompt: string | null;
  source: "live" | "server";
  citations?: AiMessage["citations"];
  images?: AiMessage["images"];
  studio?: AiMessage["studio"];
  onMedia?: () => void;
}) {
  const meta = role === "assistant" ? formatAnswerMeta(speed, servedModel, backend) : null;
  return (
    <div className="max-w-[42rem]">
      <p className={cn("whitespace-pre-wrap text-sm", role === "user" ? "text-fg" : "text-muted")}>
        <span className="mr-2 text-[10px] font-medium uppercase tracking-wide">{role === "user" ? "You" : "Model"}</span>
        {text}
      </p>
      {images?.length ? (
        <div className="mt-1 flex flex-wrap gap-2">
          {images.map((image) => (
            <ChatImage key={image.id} id={image.id} mime={image.mime} onLoad={onMedia} />
          ))}
        </div>
      ) : null}
      {studio?.length ? <ChatStudioCards refs={studio} onMedia={onMedia} /> : null}
      {citations?.length ? (
        <p data-testid="ai-citations" className="mt-1 text-[11px] text-muted">
          {citations.map((c) => (
            <span key={`${c.chunkId}-${c.n}`} className="mr-2">
              [{c.n}] {c.filename}
              {c.page ? `, p. ${c.page}` : ""}
            </span>
          ))}
        </p>
      ) : null}
      {meta ? (
        <p className="mt-0.5 text-[11px] leading-4 text-muted" data-testid="ai-speed" data-source={source} title={prompt ?? undefined}>
          {meta}
        </p>
      ) : null}
    </div>
  );
}

function ChatImage({ id, mime, onLoad }: { id: number; mime: string; onLoad?: () => void }) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  return (
    <div>
      {src ? <img src={src} alt="" data-testid="ai-chat-image" className="max-h-40 rounded-sm border border-border" onLoad={onLoad} /> : null}
      {!src ? (
        <button
          type="button"
          className="text-xs underline"
          onClick={() => {
            void getAiChatImage({ data: { id } })
              .then((image) => setSrc(`data:${image.mime || mime};base64,${image.base64}`))
              .catch((err: unknown) => setError(err instanceof Error ? err.message : "That image could not be opened."));
          }}
        >
          View image
        </button>
      ) : null}
      {error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}

function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
}

function GatewayAllowlist({ models, choices }: { models: string[]; choices: string[] }) {
  if (models.length === 0) {
    return <p className="text-xs text-muted">Allowed on the gateway: any well-formed id.</p>;
  }
  return (
    <div data-testid="ai-gateway-allowlist">
      <p className="text-xs text-muted">Allowed on the gateway ({choices.length})</p>
      {choices.length ? (
        <ul className="mt-1 flex flex-wrap gap-1">
          {choices.map((id) => (
            <li key={id} className="w-fit rounded-sm border border-border bg-raised px-1.5 py-0.5 text-xs text-fg">
              {id}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-xs text-muted">No chat models.</p>
      )}
    </div>
  );
}

function ModelRename({ model, onDone }: { model: AiModel; onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(model.displayName);
  const next = displayNameForModel(name, model.modelId);
  const save = useAutoSave({
    value: next,
    saved: model.displayName,
    mode: "text",
    onSave: async (displayName) => {
      await renameAiModel({ data: { modelId: model.modelId, displayName } });
      await qc.invalidateQueries({ queryKey: ["ai-desk"] });
    },
  });
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Input
        value={name}
        maxLength={60}
        autoFocus
        aria-label={`Display name for ${model.modelId}`}
        data-testid="ai-model-rename"
        className="h-8 w-fit max-w-full py-1"
        style={{ width: `${Math.min(60, Math.max(name.length, 8)) + 2}ch` }}
        onChange={(event) => setName(event.target.value.slice(0, 60))}
        onBlur={save.onBlur}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            save.flush();
            onDone();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onDone();
          }
        }}
      />
      <SaveStatus status={save.status} onRetry={save.retry} />
    </span>
  );
}

function SavedModels({
  models,
  onRemove,
  removeError,
}: {
  models: AiModel[];
  onRemove: (modelId: string) => void;
  removeError: string | null;
}) {
  const qc = useQueryClient();
  const [menu, setMenu] = useState<{ point: MenuPoint; items: ContextMenuItem[] } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const setDefault = useMutation({
    mutationFn: (modelId: string) => setDefaultAiModel({ data: { modelId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ai-desk"] }),
  });
  function openMenu(point: MenuPoint, model: AiModel) {
    const items: ContextMenuItem[] = [
      { id: "rename", label: "Rename", testId: "ai-model-rename-item", onSelect: () => setRenaming(model.modelId) },
    ];
    if (model.backend !== "grok" && model.enabled && !model.isDefault) {
      items.push({
        id: "default",
        label: "Set as default",
        testId: "ai-model-default-item",
        onSelect: () => setDefault.mutate(model.modelId),
      });
    }
    items.push({ id: "remove", label: "Remove", testId: "ai-model-remove-item", onSelect: () => onRemove(model.modelId) });
    setMenu({ point, items });
  }
  return (
    <>
      <ul className="mt-3 divide-y divide-border text-sm">
        {models.map((model) => {
          const same = model.displayName === model.modelId;
          return (
            <li
              key={model.modelId}
              tabIndex={0}
              data-testid="ai-model-row"
              className="flex items-center justify-between gap-2 py-2 outline-none"
              {...menuRowHandlers((point) => openMenu(point, model))}
            >
              {renaming === model.modelId ? (
                <ModelRename model={model} onDone={() => setRenaming(null)} />
              ) : (
                <span className="min-w-0">
                  {model.displayName}
                  {model.isDefault ? (
                    <span className="ml-2 text-xs font-medium" data-testid="ai-model-default">Default</span>
                  ) : null}
                  <span className="text-xs text-muted">
                    {same ? "" : ` ${model.modelId}`}
                    {model.backend === "grok" ? " · Grok" : ""}
                    {model.seesImages ? " · Reads images" : " · text only"}
                    {model.seesVideo ? " · Reads video" : ""}
                    {model.makesMedia ? ` · ${MAKES_MEDIA_LABEL}` : ""}
                    {model.enabled ? "" : " · off"}
                    {model.avgTokensPerSecond != null ? (
                      <span data-testid="ai-model-speed"> · {model.avgTokensPerSecond.toFixed(1)} tok/s avg</span>
                    ) : null}
                  </span>
                </span>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="w-fit px-2"
                aria-haspopup="menu"
                aria-label={`More for ${model.displayName}`}
                data-testid="ai-model-actions"
                onClick={(event) => openMenu(menuPointFromButton(event), model)}
              >
                …
              </Button>
            </li>
          );
        })}
      </ul>
      {setDefault.isError ? <p className="text-xs text-danger">{(setDefault.error as Error).message}</p> : null}
      {removeError ? <p className="text-xs text-danger">{removeError}</p> : null}
      {menu ? (
        <ContextMenu
          x={menu.point.clientX}
          y={menu.point.clientY}
          items={menu.items}
          testId="ai-model-menu"
          onClose={() => setMenu(null)}
        />
      ) : null}
    </>
  );
}

function ModelsPane({ caps, models, chatStudio }: { caps: AiCaps; models: AiModel[]; chatStudio: Desk["chatStudio"] }) {
  const qc = useQueryClient();
  const allow = useQuery({ queryKey: ["ai-allowlist"], queryFn: () => getAiAllowlist() });
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [cap, setCap] = useState(caps);
  const savedCaps = JSON.stringify(caps);
  const capsDirty = JSON.stringify(cap) !== savedCaps;
  const modelDirty = name !== "" || modelId !== "" || enabled !== true;
  const modelValid = Boolean(normModel(modelId));
  // A failed list load lets the owner type a model id, instead of "Loading models…" forever.
  const field = allow.isError ? "text" : modelIdField(allow.isSuccess ? allow.data.models : null);
  const choices = chatModelChoices(allow.data?.models ?? [], allow.data?.catalog);
  function onModelId(next: string) {
    setName((cur) => {
      const typed = cur.trim();
      if (!typed || typed === modelId.trim()) return next;
      return cur;
    });
    setModelId(next);
  }
  const saveModel = useMutation({
    mutationFn: () =>
      saveAiModel({
        data: { displayName: displayNameForModel(name, modelId), modelId: modelId.trim(), enabled },
      }),
    onSuccess: () => {
      setName("");
      setModelId("");
      setEnabled(true);
      void qc.invalidateQueries({ queryKey: ["ai-desk"] });
    },
  });
  const drop = useMutation({
    mutationFn: (id: string) => deleteAiModel({ data: { modelId: id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ai-desk"] }),
  });
  const saveCap = useMutation({
    mutationFn: () => saveAiCaps({ data: cap }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ai-desk"] }),
  });

  return (
    <div className="mt-3 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
    <div className="grid gap-4 lg:grid-cols-2">
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (modelDirty && modelValid) saveModel.mutate();
        }}
      >
        <StickySaveBar
          edge="inline"
          dirty={modelDirty}
          valid={modelValid}
          pending={saveModel.isPending}
          error={saveModel.isError ? (saveModel.error as Error).message : null}
          saveLabel="Save model"
          onSave={() => saveModel.mutate()}
          onDiscard={() => {
            setName("");
            setModelId("");
            setEnabled(true);
          }}
        />
        <div className="grid gap-2">
          <div>
            <Label htmlFor="ai-name">Display name</Label>
            <Input id="ai-name" value={name} maxLength={60} aria-describedby="ai-name-hint" onChange={(e) => setName(e.target.value)} />
            <p id="ai-name-hint" className="mt-1 text-xs text-muted" data-testid="ai-name-hint">
              Shown to people in the model picker. Blank uses the model ID.
            </p>
          </div>
          <div>
            <Label htmlFor="ai-id">Model id</Label>
            {field === "text" ? (
              <Input id="ai-id" value={modelId} onChange={(e) => onModelId(e.target.value)} />
            ) : (
              <Select
                id="ai-id"
                value={field === "select" && choices.includes(modelId) ? modelId : ""}
                disabled={field === "wait"}
                onChange={(e) => onModelId(e.target.value)}
              >
                <option value="">{field === "wait" ? "Loading models…" : "Choose a model"}</option>
                {field === "select"
                  ? choices.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))
                  : null}
              </Select>
            )}
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Enabled for people in this shop
          </label>
          {allow.data ? <GatewayAllowlist models={allow.data.models} choices={choices} /> : null}
          {allow.isError ? <p className="text-xs text-danger">{(allow.error as Error).message}</p> : null}
        </div>
        <SavedModels models={models} onRemove={(id) => drop.mutate(id)} removeError={drop.isError ? (drop.error as Error).message : null} />
        <HelperModelPick />
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (capsDirty) saveCap.mutate();
        }}
      >
        <StickySaveBar
          edge="inline"
          dirty={capsDirty}
          pending={saveCap.isPending}
          error={saveCap.isError ? (saveCap.error as Error).message : null}
          saveLabel="Save caps"
          onSave={() => saveCap.mutate()}
          onDiscard={() => setCap(caps)}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <CapField label="Requests per person per day" value={cap.userDailyRequests} onChange={(n) => setCap({ ...cap, userDailyRequests: n ?? 1 })} />
          <CapField label="Requests per shop per day" value={cap.shopDailyRequests} onChange={(n) => setCap({ ...cap, shopDailyRequests: n ?? 1 })} />
          <CapField label="Tokens per person per day" value={cap.userDailyTokens} optional onChange={(n) => setCap({ ...cap, userDailyTokens: n })} />
          <CapField label="Tokens per shop per day" value={cap.shopDailyTokens} optional onChange={(n) => setCap({ ...cap, shopDailyTokens: n })} />
        </div>
        <p className="mt-2 text-xs text-muted">Blank token caps mean no token limit. Requests are counted before the model is called. The busy queue is unchanged.</p>
      </form>
    </div>
    <ChatStudioSwitch setting={chatStudio} />
    <GrokSettings />
    </div>
  );
}

/** Owner toggle, saved on change. Admins see it but cannot change it. */
function ChatStudioSwitch({ setting }: { setting: Desk["chatStudio"] }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (enabled: boolean) => saveChatStudio({ data: { enabled } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ai-desk"] }),
  });
  const on = save.isPending && save.variables != null ? save.variables : setting.enabled;
  return (
    <section data-testid="ai-chat-studio" className="rounded-sm border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={on}
            disabled={!setting.canChange || save.isPending}
            onChange={(e) => save.mutate(e.target.checked)}
          />
          {CHAT_STUDIO_LABEL}
        </label>
        <span className="rounded-sm border border-border px-1.5 text-[10px] uppercase tracking-wide text-muted">Experimental</span>
        <MutationStatus pending={save.isPending} error={save.isError} success={save.isSuccess} onRetry={() => save.mutate(!setting.enabled)} />
      </div>
      <p className="mt-1 text-xs text-muted">{CHAT_STUDIO_HINT}</p>
      <p className="mt-1 text-xs text-muted">Models that can: {setting.models.join(", ")}.</p>
      {!setting.canChange ? <p className="mt-1 text-xs text-muted">{CHAT_STUDIO_OWNER_ONLY}</p> : null}
      {save.isError ? <p className="mt-1 text-xs text-danger">{(save.error as Error).message}</p> : null}
    </section>
  );
}

function HelperModelPick() {
  const qc = useQueryClient();
  const setting = useQuery({ queryKey: ["helper-model"], queryFn: () => getHelperModelSetting() });
  const saveBackend = useMutation({
    mutationFn: (backend: "modalix" | "ollama") => setHelperBackend({ data: { backend } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["helper-model"] });
      void qc.invalidateQueries({ queryKey: ["helper-ready"] });
    },
  });
  const save = useMutation({
    mutationFn: (modelId: string) => setHelperModelSetting({ data: { modelId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["helper-model"] }),
  });
  const refresh = useMutation({ mutationFn: () => refreshHelperIndex() });
  const backend = setting.data?.backend ?? "ollama";
  const using = setting.data?.using ?? "";
  return (
    <div className="mt-4 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="helper-backend">Helper backend</Label>
        <MutationStatus pending={saveBackend.isPending || save.isPending || refresh.isPending} error={saveBackend.isError || save.isError || refresh.isError} success={saveBackend.isSuccess || save.isSuccess || refresh.isSuccess} />
      </div>
      <Select
        id="helper-backend"
        className="mt-2"
        value={backend}
        onChange={(event) => saveBackend.mutate(event.target.value === "modalix" ? "modalix" : "ollama")}
        data-testid="helper-backend"
      >
        <option value="ollama">GPU gateway</option>
        {setting.data?.modalixConfigured ? <option value="modalix">Modalix</option> : null}
      </Select>
      {backend === "modalix" ? (
        <p className="mt-2 text-xs text-muted">Questions go to the optional Modalix box. The GPU gateway answers if that box times out or cannot be reached. Notes are ranked by words.</p>
      ) : (
        <>
          <Label htmlFor="helper-model" className="mt-3">Helper model</Label>
          <p className="mt-1 text-xs text-muted">An enabled chat model on the GPU gateway. When none is saved, the helper uses HELPER_LLM_MODEL, or qwen3-vl:30b-a3b-instruct.</p>
          {setting.data ? (
            <Select
              id="helper-model"
              className="mt-2"
              value={using}
              onChange={(event) => save.mutate(event.target.value)}
              data-testid="helper-model"
            >
              {setting.data.choices.length ? null : <option value="">No chat model is turned on</option>}
              {setting.data.choices.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </Select>
          ) : null}
          <Button type="button" className="mt-2" variant="secondary" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            Refresh helper index
          </Button>
          {refresh.isSuccess ? <p className="mt-1 text-xs text-muted">Indexed {refresh.data?.chunks ?? 0} notes.</p> : null}
        </>
      )}
      {saveBackend.isError || save.isError || refresh.isError ? (
        <p className="mt-1 text-xs text-danger">{((saveBackend.error || save.error || refresh.error) as Error).message}</p>
      ) : null}
    </div>
  );
}

function CapField({
  label,
  value,
  optional,
  onChange,
}: {
  label: string;
  value: number | null;
  optional?: boolean;
  onChange: (n: number | null) => void;
}) {
  const id = label.replace(/\s+/g, "-").toLowerCase();
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="numeric"
        value={value ?? ""}
        onChange={(e) => {
          const raw = e.target.value.trim();
          if (!raw) {
            onChange(optional ? null : 1);
            return;
          }
          const n = Number(raw);
          onChange(Number.isInteger(n) ? n : value);
        }}
      />
    </div>
  );
}

function auditTokens(row: AiAuditRow): string {
  if (row.promptTokens == null && row.completionTokens == null && row.totalTokens == null) return "—";
  const base = `${row.promptTokens ?? 0} / ${row.completionTokens ?? 0}${row.totalTokens != null ? ` / ${row.totalTokens}` : ""}`;
  const speed = speedFromCounts(row.completionTokens, row.evalDurationNs);
  const feature = row.feature && row.feature !== "chat" ? ` · ${row.feature}` : "";
  return speed ? `${base}${feature} · ${speed.tokensPerSecond.toFixed(1)} tok/s` : `${base}${feature}`;
}

function AuditPane() {
  const audit = useQuery({ queryKey: ["ai-audit"], queryFn: () => getAiAudit() });
  if (audit.isPending) return <p className="mt-3 text-sm text-muted">Loading the audit…</p>;
  if (audit.isError) return <p className="mt-3 text-sm text-danger">{(audit.error as Error).message}</p>;
  const grok = audit.data?.grok;
  return (
    <div className="mt-3 min-h-0 flex-1 overflow-auto">
      {grok ? (
        <p className="mb-2 text-xs text-muted" data-testid="grok-audit-usage">
          Grok this month: {grok.monthTokens.toLocaleString()} token{grok.monthTokens === 1 ? "" : "s"}
          {grok.monthlyCap != null ? ` of ${grok.monthlyCap.toLocaleString()}` : ""}.
          {grok.enabled ? "" : " Grok is off."}
          {grok.level === "warn" ? " Warning starts at 70%." : ""}
          {grok.level === "block" ? " Grok is blocked at 90%." : ""}
        </p>
      ) : null}
      <table className="w-full min-w-[40rem] text-left text-xs">
        <thead className="text-muted">
          <tr>
            <th className="py-2 pr-3 font-medium">When</th>
            <th className="py-2 pr-3 font-medium">Person</th>
            <th className="py-2 pr-3 font-medium">Model</th>
            <th className="py-2 pr-3 font-medium">Tokens</th>
            <th className="py-2 pr-3 font-medium">Outcome</th>
            <th className="py-2 font-medium">Chat</th>
          </tr>
        </thead>
        <tbody>
          {audit.data?.rows.map((r) => (
            <tr key={r.id} className="border-t border-border">
              <td className="py-2 pr-3">{r.createdAt.replace("T", " ").slice(0, 19)}</td>
              <td className="py-2 pr-3">{r.userId}</td>
              <td className="py-2 pr-3">{r.modelId}</td>
              <td className="py-2 pr-3">{auditTokens(r)}</td>
              <td className="py-2 pr-3">{r.outcome}</td>
              <td className="py-2">{r.threadId ?? "deleted"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {audit.data?.rows.length === 0 ? <p className="mt-2 text-sm text-muted">No model calls yet.</p> : null}
      <AccessTable />
    </div>
  );
}

function AccessTable() {
  const access = useQuery({ queryKey: ["ai-library"], queryFn: () => getAiLibrary() });
  if (!access.data) return null;
  return (
    <div className="mt-4">
      <h2 className="text-sm font-medium">Document access</h2>
      <p className="text-xs text-muted">Who opened which document. The question and the answer are not stored here.</p>
      <table className="mt-2 w-full min-w-[40rem] text-left text-xs">
        <thead className="text-muted">
          <tr>
            <th className="py-2 pr-3 font-medium">When</th>
            <th className="py-2 pr-3 font-medium">Person</th>
            <th className="py-2 pr-3 font-medium">Action</th>
            <th className="py-2 pr-3 font-medium">Label</th>
            <th className="py-2 pr-3 font-medium">Documents</th>
            <th className="py-2 font-medium">Chunks</th>
          </tr>
        </thead>
        <tbody>
          {access.data.access.map((row) => (
            <tr key={row.id} className="border-t border-border">
              <td className="py-2 pr-3">{row.createdAt.replace("T", " ").slice(0, 19)}</td>
              <td className="py-2 pr-3">{row.userId}</td>
              <td className="py-2 pr-3">{row.action}</td>
              <td className="py-2 pr-3">{row.classification || "—"}</td>
              <td className="py-2 pr-3">{row.documentIds.join(", ") || "—"}</td>
              <td className="py-2">{row.chunkIds.join(", ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
