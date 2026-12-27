/**
 * Who may receive a live chat event, when the desk should fall back to polling,
 * and what a browser notification is allowed to say.
 * No database and no network. The SSE route applies these rules per connection.
 */

export const LIVE_BACKOFF_START_MS = 1_000;
export const LIVE_BACKOFF_MAX_MS = 30_000;

export type LiveKind =
  | "channels"
  | "topics"
  | "topic-messages"
  | "threads"
  | "thread-messages"
  | "presence"
  | "signal"
  | "mention";

export type LiveEvent = {
  companyId: string;
  /** Shops that may see this. Ignored when companyWide is set. */
  shopIds: string[];
  companyWide: boolean;
  channelId: number;
  topicId: number;
  conversationId: number;
  privateChannel: boolean;
  toUser: string;
  mentionUserIds: string[];
  kind: LiveKind;
  title: string;
  preview: string;
  signal?: { id: number; conversationId: number; fromUser: string; payload: string };
};

export type LiveViewer = {
  userId: string;
  companyId: string;
  shopIds: string[];
  privateChannelIds: number[];
  managesChannels: boolean;
  threadIds: number[];
};

export type NotifyPrefs = {
  messages: boolean;
  mentions: boolean;
  calls: boolean;
  /** When set, a private channel notification may include the message text. */
  privateBody: boolean;
};

export type NotifyPermission = "default" | "granted" | "denied";

const EMPTY_EVENT: LiveEvent = {
  companyId: "",
  shopIds: [],
  companyWide: false,
  channelId: 0,
  topicId: 0,
  conversationId: 0,
  privateChannel: false,
  toUser: "",
  mentionUserIds: [],
  kind: "channels",
  title: "",
  preview: "",
};

export function liveEvent(over: Partial<LiveEvent> & Pick<LiveEvent, "companyId" | "kind">): LiveEvent {
  return { ...EMPTY_EVENT, ...over };
}

/** A signed-out caller never gets a stream. LAN is not an exception. */
export function refuseAnonymousLive(userId: string | null | undefined): void {
  if (!userId) {
    const err = new Error("Sign in required.");
    (err as { status?: number }).status = 401;
    throw err;
  }
}

export function canSeeLiveEvent(event: LiveEvent, viewer: LiveViewer): boolean {
  if (!viewer.userId || event.companyId !== viewer.companyId) return false;
  if (!viewer.shopIds.length) return false;
  if (event.toUser && event.toUser !== viewer.userId) return false;
  if (!event.companyWide) {
    const shops = new Set(viewer.shopIds);
    if (!event.shopIds.some((id) => shops.has(id))) return false;
  }
  if (event.kind === "signal") return event.toUser === viewer.userId;
  if (event.conversationId) return viewer.threadIds.includes(event.conversationId);
  if (event.privateChannel && event.channelId) {
    if (viewer.managesChannels) return true;
    return viewer.privateChannelIds.includes(event.channelId);
  }
  return true;
}

export function nextLiveBackoff(current: number): number {
  const base = current > 0 ? current : LIVE_BACKOFF_START_MS;
  return Math.min(base * 2, LIVE_BACKOFF_MAX_MS);
}

/** While the stream is up, the desk does not poll. A dropped stream uses the old interval. */
export function pollInterval(live: boolean, baseMs: number): number | false {
  return live ? false : baseMs;
}

export function notificationFor(input: {
  prefs: NotifyPrefs;
  permission: NotifyPermission;
  kind: "message" | "mention" | "call";
  muted: boolean;
  privateChannel: boolean;
  title: string;
  preview: string;
}): { title: string; body: string } | null {
  if (input.permission !== "granted") return null;
  if (input.muted) return null;
  if (input.kind === "message" && !input.prefs.messages) return null;
  if (input.kind === "mention" && !input.prefs.mentions) return null;
  if (input.kind === "call" && !input.prefs.calls) return null;
  const label = input.kind === "call" ? "Incoming call" : input.kind === "mention" ? "You were mentioned" : "New message";
  const where = input.title.trim();
  const title = where ? `CROK · ${label} · ${where}` : `CROK · ${label}`;
  let body = input.preview.trim();
  if (input.privateChannel && !input.prefs.privateBody) {
    body = input.kind === "call" ? "Incoming call" : "New message in a private channel";
  }
  if (!body) body = label;
  return { title: title.slice(0, 120), body: body.slice(0, 140) };
}

export type LiveFrame = {
  kind: LiveKind;
  channelId: number;
  topicId: number;
  conversationId: number;
  title: string;
  preview: string;
  notify: "" | "message" | "mention" | "call";
  signal?: LiveEvent["signal"];
};

/** Frame for one viewer. Private text stays off the wire unless they opted in. */
export function frameFor(
  event: LiveEvent,
  viewer: LiveViewer,
  prefs: NotifyPrefs,
  muted: boolean,
): LiveFrame | null {
  if (!canSeeLiveEvent(event, viewer)) return null;
  const mentioned = event.mentionUserIds.includes(viewer.userId);
  const kind: "message" | "mention" | "call" | "" =
    event.kind === "signal" ? "call" : mentioned ? "mention" : event.kind === "topic-messages" || event.kind === "thread-messages" ? "message" : "";
  const note =
    kind === ""
      ? null
      : notificationFor({
          prefs,
          permission: "granted",
          kind,
          muted,
          privateChannel: event.privateChannel,
          title: event.title,
          preview: event.preview,
        });
  return {
    kind: event.kind,
    channelId: event.channelId,
    topicId: event.topicId,
    conversationId: event.conversationId,
    title: event.title,
    preview: note?.body && !(event.privateChannel && !prefs.privateBody) ? event.preview.slice(0, 140) : "",
    notify: note ? kind : "",
    signal: event.kind === "signal" && event.toUser === viewer.userId ? event.signal : undefined,
  };
}
