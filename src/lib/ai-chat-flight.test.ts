import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chatFlightKey, claimChatFlight, releaseChatFlight } from "./ai-chat-flight.ts";

describe("chat flight", () => {
  it("lets one send through and holds the next until that one finishes", () => {
    const key = chatFlightKey("person-a", "thread-1");
    const other = chatFlightKey("person-a", "thread-2");
    assert.equal(claimChatFlight(key), true);
    assert.equal(claimChatFlight(key), false);
    assert.equal(claimChatFlight(other), true);
    releaseChatFlight(key);
    assert.equal(claimChatFlight(key), true);
    releaseChatFlight(key);
    releaseChatFlight(other);
    assert.equal(claimChatFlight("  "), false);
  });
});
