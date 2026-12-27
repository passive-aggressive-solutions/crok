import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canUseWindows } from "./windows-core.ts";
import { clearWindowsRecoveryForTests, noteWindowsRecovery, windowsRecoveryDetail } from "./windows-recover-log.ts";
import { GUAC_STATUS } from "./windows-recover-core.ts";
import {
  claimSeat,
  decideTokenUse,
  exchangeGuacToken,
  guacDenyHeaders,
  mergeCookieHeader,
  parseTunnelQuery,
  planWindowsPass,
  releaseSeat,
  revokeGuacSession,
  tunnelConnectBody,
  tunnelResponseHeaders,
  windowsConnectQuery,
  windowsTunnelPath,
} from "./windows-tunnel-core.ts";

const root = join(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("Windows pass permission", () => {
  it("does not mint a pass without Windows access", () => {
    for (const role of ["estimator", "viewer", ""]) {
      const allowed = canUseWindows({ isOwner: false, isDeveloper: false, role });
      assert.equal(allowed, false, role);
      assert.deepEqual(planWindowsPass({ allowed, mode: "sso", rdpReady: true }), { ok: false, reason: "denied" });
    }
    assert.deepEqual(planWindowsPass({ allowed: true, mode: "manual", rdpReady: true }), { ok: false, reason: "manual" });
    assert.deepEqual(planWindowsPass({ allowed: true, mode: "off", rdpReady: true }), { ok: false, reason: "off" });
    assert.deepEqual(planWindowsPass({ allowed: true, mode: "sso", rdpReady: false }), { ok: false, reason: "signin" });
    assert.deepEqual(planWindowsPass({ allowed: true, mode: "sso", rdpReady: true }), { ok: true });
  });

  it("the tunnel checks the plan before it exchanges a pass", () => {
    const gate = read("src/lib/windows-launch.server.ts");
    const session = read("src/lib/windows-session.server.ts");
    const route = read("src/routes/api/windows/tunnel.$ticket.ts");
    const view = read("src/components/windows-view.tsx");
    assert.match(gate, /planWindowsPass/);
    assert.ok(session.indexOf("windowsDeskGate") < session.indexOf("exchangeGuacToken"));
    assert.match(route, /authorizeRoute\(/);
    assert.doesNotMatch(session, /console\./);
    assert.equal(session.includes("GUAC_RDP_PASSWORD"), false);
    assert.equal(view.includes("GUAC_RDP_PASSWORD"), false);
    assert.doesNotMatch(view, /windows-session\.server|windows-launch\.server/);
    assert.doesNotMatch(view, /authToken/);
  });
});

describe("Windows pass refresh", () => {
  it("reuses the same pass, then mints another and drops a pass the browser tried to send", async () => {
    assert.equal(decideTokenUse({ hasToken: true, takeover: false, clientMatches: true }), "reuse");
    assert.equal(decideTokenUse({ hasToken: true, takeover: true, clientMatches: true }), "mint");
    assert.equal(decideTokenUse({ hasToken: false, takeover: false, clientMatches: false }), "mint");
    const seen: string[] = [];
    let n = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push(`${init?.method || "GET"} ${url} ${String(init?.body ?? "")}`);
      n += 1;
      return new Response(JSON.stringify({ authToken: `pass-${n}`, dataSource: "json" }), {
        status: 200,
        headers: { "content-type": "application/json", "set-cookie": "JSESSIONID=abc; Path=/guacamole" },
      });
    };
    const first = await exchangeGuacToken("https://windows.example.test/guacamole", "blob-one", fetchImpl);
    const second = await exchangeGuacToken("https://windows.example.test/guacamole/", "blob-two", fetchImpl);
    assert.equal(first?.authToken, "pass-1");
    assert.equal(second?.authToken, "pass-2");
    assert.equal(first?.cookie, "JSESSIONID=abc");
    assert.match(seen[0], /POST https:\/\/windows\.example\.test\/guacamole\/api\/tokens/);
    assert.match(seen[0], /data=blob-one/);
    assert.equal(seen[0].includes("password"), false);
    const body = tunnelConnectBody("token=from-browser&password=nope&GUAC_ID=other&GUAC_WIDTH=800", {
      token: second!.authToken,
      connectionId: "win-bench",
      dataSource: "json",
    });
    const params = new URLSearchParams(body);
    assert.equal(params.get("token"), "pass-2");
    assert.equal(params.get("GUAC_ID"), "win-bench");
    assert.equal(params.get("GUAC_DATA_SOURCE"), "json");
    assert.equal(params.get("password"), null);
    assert.equal(params.getAll("token").length, 1);
    const refused = await exchangeGuacToken("https://windows.example.test/guacamole", "blob", async () =>
      new Response(null, { status: 302, headers: { location: "https://access.example/login" } }),
    );
    assert.equal(refused, null);
  });

  it("revokes the previous upstream session before the new pass is used", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push(`${init?.method || "GET"} ${String(input)}`);
      if (String(input).includes("activeConnections?")) {
        return new Response(JSON.stringify({ "1": { identifier: "1" } }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    };
    await revokeGuacSession("https://windows.example.test/guacamole", "pass-1", "json", fetchImpl);
    assert.equal(calls.some((line) => line.startsWith("DELETE ") && line.includes("/activeConnections/1")), true);
    assert.equal(calls.some((line) => line.startsWith("DELETE ") && line.includes("/api/tokens/pass-1")), true);
  });
});

describe("Windows single session", () => {
  it("a second window does not get the seat unless it takes over", () => {
    const first = claimSeat(null, { userId: "u1", clientId: "tab-a", ticket: "a".repeat(64), authToken: "pass-1", takeover: true });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.revokedToken, null);
    const blocked = claimSeat(first.seat, {
      userId: "u1",
      clientId: "tab-b",
      ticket: "b".repeat(64),
      authToken: "pass-2",
      takeover: false,
    });
    assert.deepEqual(blocked, { ok: false, reason: "handoff" });
    assert.equal(decideTokenUse({ hasToken: true, takeover: false, clientMatches: false }), "handoff");
    const taken = claimSeat(first.seat, {
      userId: "u1",
      clientId: "tab-b",
      ticket: "b".repeat(64),
      authToken: "pass-2",
      takeover: true,
    });
    assert.equal(taken.ok, true);
    if (!taken.ok) return;
    assert.equal(taken.revokedToken, "pass-1");
    assert.equal(taken.seat.clientId, "tab-b");
    assert.equal(taken.seat.generation, 2);
    assert.deepEqual(releaseSeat(taken.seat, "tab-a"), { drop: false, revokedToken: null });
    assert.deepEqual(releaseSeat(taken.seat, "tab-b"), { drop: true, revokedToken: "pass-2" });
  });

  it("parses tunnel ops and keeps upstream cookies off the browser response", () => {
    assert.equal(parseTunnelQuery("?connect").kind, "connect");
    assert.deepEqual(parseTunnelQuery("?read:abc-1:2"), { kind: "read", query: "read:abc-1:2" });
    assert.equal(parseTunnelQuery("?release=1").kind, "release");
    assert.equal(parseTunnelQuery("?data=secret").kind, "ignore");
    const ticket = "ab".repeat(32);
    assert.equal(windowsTunnelPath(ticket), `/api/windows/tunnel/${ticket}`);
    assert.equal(windowsTunnelPath("short"), null);
    const headers = tunnelResponseHeaders(
      new Headers({
        "Guacamole-Tunnel-Token": "tunnel-1",
        "Guacamole-Status-Code": "512",
        "Set-Cookie": "JSESSIONID=nope",
      }),
    );
    assert.equal(headers.get("guacamole-tunnel-token"), "tunnel-1");
    assert.equal(headers.get("set-cookie"), null);
    assert.equal(headers.get("cache-control"), "no-store");
    const handoff = guacDenyHeaders(GUAC_STATUS.SESSION_CONFLICT, "crok-handoff");
    assert.equal(handoff.get("guacamole-error-message"), "crok-handoff");
    assert.equal(mergeCookieHeader("JSESSIONID=old", ["JSESSIONID=new; Path=/", "other=1"]), "JSESSIONID=new; other=1");
    const query = windowsConnectQuery({ width: 1280, height: 720, dpi: 96, timezone: "America/New_York" });
    assert.equal(query.includes("token="), false);
    assert.equal(query.includes("password"), false);
    assert.match(query, /GUAC_WIDTH=1280/);
    assert.match(query, /GUAC_TIMEZONE=America%2FNew_York/);
  });
});

describe("Windows recovery log", () => {
  it("keeps the latest plain sentence and nothing else", () => {
    clearWindowsRecoveryForTests();
    assert.equal(windowsRecoveryDetail(), "");
    noteWindowsRecovery("reconnect");
    noteWindowsRecovery("reset");
    noteWindowsRecovery("gave-up");
    assert.equal(windowsRecoveryDetail(), "Stopped retrying Windows because the machine is not answering.");
    assert.equal(windowsRecoveryDetail().includes("pass-"), false);
  });
});
