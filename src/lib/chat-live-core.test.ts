/**
 * Live chat: the stream is signed-in only, and a connection only hears
 * events that person can already see. Notifications stay opt-in.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emitChatLive, subscribeChatLive } from "./chat-live-bus.ts";
import {
  canSeeLiveEvent,
  frameFor,
  liveEvent,
  nextLiveBackoff,
  notificationFor,
  pollInterval,
  refuseAnonymousLive,
  LIVE_BACKOFF_MAX_MS,
  type LiveViewer,
  type NotifyPrefs,
} from "./chat-live-core.ts";

const off: NotifyPrefs = { messages: false, mentions: false, calls: false, privateBody: false };
const on: NotifyPrefs = { messages: true, mentions: true, calls: true, privateBody: false };

function viewer(over: Partial<LiveViewer> = {}): LiveViewer {
  return {
    userId: "ada",
    companyId: "1",
    shopIds: ["shop-a"],
    privateChannelIds: [9],
    managesChannels: false,
    threadIds: [4],
    ...over,
  };
}

describe("chat live stream", () => {
  it("refuses a signed-out caller and the route does not take a device token", () => {
    assert.throws(() => refuseAnonymousLive(null), /Sign in required/);
    assert.throws(() => refuseAnonymousLive(""), /Sign in required/);
    assert.doesNotThrow(() => refuseAnonymousLive("ada"));
    const route = readFileSync(join(import.meta.dirname, "../routes/api/chat-live.ts"), "utf8");
    assert.match(route, /authorizeRoute\(/);
    assert.match(route, /refuseAnonymousLive/);
    assert.match(route, /text\/event-stream/);
    assert.match(route, /x-accel-buffering/);
    assert.doesNotMatch(route, /deviceTokenOk/);
    assert.doesNotMatch(route, /cronSecret/);
  });

  it("delivers only events the caller can already see", () => {
    const ada = viewer();
    const heard: string[] = [];
    const stop = subscribeChatLive((event) => {
      if (canSeeLiveEvent(event, ada)) heard.push(event.preview || event.kind);
    });
    emitChatLive(liveEvent({ companyId: "2", kind: "topic-messages", companyWide: true, preview: "other company", channelId: 1 }));
    emitChatLive(liveEvent({ companyId: "1", kind: "topic-messages", companyWide: false, shopIds: ["shop-b"], preview: "other shop", channelId: 2 }));
    emitChatLive(liveEvent({ companyId: "1", kind: "topic-messages", companyWide: true, privateChannel: true, channelId: 8, preview: "private not mine" }));
    emitChatLive(liveEvent({ companyId: "1", kind: "thread-messages", companyWide: false, shopIds: ["shop-a"], conversationId: 99, preview: "other thread" }));
    emitChatLive(liveEvent({ companyId: "1", kind: "signal", companyWide: false, shopIds: ["shop-a"], toUser: "bea", preview: "bea's call" }));
    emitChatLive(liveEvent({ companyId: "1", kind: "topic-messages", companyWide: true, channelId: 3, preview: "general" }));
    emitChatLive(liveEvent({ companyId: "1", kind: "topic-messages", companyWide: true, privateChannel: true, channelId: 9, preview: "my private" }));
    emitChatLive(liveEvent({ companyId: "1", kind: "thread-messages", companyWide: false, shopIds: ["shop-a"], conversationId: 4, preview: "my thread" }));
    emitChatLive(liveEvent({ companyId: "1", kind: "signal", companyWide: false, shopIds: ["shop-a"], toUser: "ada", conversationId: 4, preview: "my call" }));
    stop();
    assert.deepEqual(heard, ["general", "my private", "my thread", "my call"]);
    const admin = viewer({ managesChannels: true, privateChannelIds: [] });
    assert.equal(
      canSeeLiveEvent(liveEvent({ companyId: "1", kind: "topic-messages", companyWide: true, privateChannel: true, channelId: 8, preview: "x" }), admin),
      true,
    );
    assert.equal(canSeeLiveEvent(liveEvent({ companyId: "1", kind: "presence", companyWide: true, preview: "" }), viewer({ shopIds: [] })), false);
  });

  it("falls back to polling with a capped reconnect delay", () => {
    assert.equal(pollInterval(true, 2_000), false);
    assert.equal(pollInterval(false, 2_000), 2_000);
    assert.equal(nextLiveBackoff(0), 2_000);
    assert.equal(nextLiveBackoff(2_000), 4_000);
    assert.equal(nextLiveBackoff(LIVE_BACKOFF_MAX_MS), LIVE_BACKOFF_MAX_MS);
  });

  it("keeps notification text opt-in and strips private bodies", () => {
    const base = { prefs: on, permission: "granted" as const, muted: false, privateChannel: false, title: "general", preview: "Panel is live" };
    assert.equal(notificationFor({ ...base, prefs: off, kind: "message" }), null);
    assert.equal(notificationFor({ ...base, permission: "denied", kind: "message" }), null);
    assert.equal(notificationFor({ ...base, permission: "default", kind: "mention" }), null);
    assert.equal(notificationFor({ ...base, muted: true, kind: "call" }), null);
    const pub = notificationFor({ ...base, kind: "message" });
    assert.match(pub?.body ?? "", /Panel is live/);
    const hidden = notificationFor({ ...base, kind: "message", privateChannel: true });
    assert.equal(hidden?.body, "New message in a private channel");
    assert.doesNotMatch(hidden?.body ?? "", /Panel/);
    const shown = notificationFor({ ...base, kind: "message", privateChannel: true, prefs: { ...on, privateBody: true } });
    assert.match(shown?.body ?? "", /Panel is live/);
    const ada = viewer();
    const frame = frameFor(
      liveEvent({ companyId: "1", kind: "topic-messages", companyWide: true, privateChannel: true, channelId: 9, title: "leads", preview: "secret bid", mentionUserIds: ["ada"] }),
      ada,
      on,
      false,
    );
    assert.equal(frame?.notify, "mention");
    assert.equal(frame?.preview, "");
    const opted = frameFor(
      liveEvent({ companyId: "1", kind: "topic-messages", companyWide: true, privateChannel: true, channelId: 9, title: "leads", preview: "secret bid", mentionUserIds: ["ada"] }),
      ada,
      { ...on, privateBody: true },
      false,
    );
    assert.equal(opted?.preview, "secret bid");
    assert.equal(
      frameFor(liveEvent({ companyId: "1", kind: "topic-messages", companyWide: true, channelId: 3, preview: "nope" }), ada, on, true)?.notify,
      "",
    );
  });
});
