/**
 * Same-origin tunnel to Guacamole.
 * The browser sends an opaque ticket. The Guacamole pass stays in this process.
 */
import { noteChange } from "@/lib/changelog";
import { guacUsername, jsonAuthPayload, signAndEncrypt, validTicketId } from "@/lib/windows-core";
import { prepareWindowsDrive, spendWindowsTicket, windowsActor, windowsDeskGate, windowsScopeFor } from "@/lib/windows-launch.server";
import { isClientAbort } from "@/lib/client-abort";
import { noteWindowsRecovery } from "@/lib/windows-recover-log";
import { GUAC_STATUS } from "@/lib/windows-recover-core";
import {
  claimSeat,
  decideTokenUse,
  exchangeGuacToken,
  guacDenyHeaders,
  guacHttpUrl,
  handoffHeaders,
  mergeCookieHeader,
  parseTunnelQuery,
  releaseSeat,
  revokeGuacSession,
  tunnelConnectBody,
  tunnelResponseHeaders,
  unavailableHeaders,
  WINDOWS_CLIENT_HEADER,
  WINDOWS_TAKEOVER_HEADER,
  type WindowsSeat,
} from "@/lib/windows-tunnel-core";

type LiveSeat = WindowsSeat & {
  sessionId: string;
  cookie: string;
  dataSource: string;
  connectionId: string;
};

const byUser = new Map<string, LiveSeat>();
const byTicket = new Map<string, LiveSeat>();

function remember(seat: LiveSeat, previous: LiveSeat | null) {
  if (previous && previous.ticket !== seat.ticket) byTicket.delete(previous.ticket);
  byUser.set(seat.userId, seat);
  byTicket.set(seat.ticket, seat);
}

function forget(seat: LiveSeat) {
  if (byUser.get(seat.userId)?.ticket === seat.ticket) byUser.delete(seat.userId);
  byTicket.delete(seat.ticket);
}

function deny(status: number, headers: Headers): Response {
  return new Response(null, { status, headers });
}

function clientIdOf(request: Request): string | null {
  const id = (request.headers.get(WINDOWS_CLIENT_HEADER) || "").trim();
  return /^[A-Za-z0-9-]{8,80}$/.test(id) ? id : null;
}

function safeTunnelQuery(query: string): boolean {
  return query === "connect" || /^(read|write):[A-Za-z0-9-]{1,80}(?::\d{1,10})?$/.test(query);
}

async function forward(
  base: string,
  query: string,
  connectBody: string | null,
  request: Request,
  seat: LiveSeat,
): Promise<Response> {
  if (!safeTunnelQuery(query)) return deny(404, unavailableHeaders());
  const url = guacHttpUrl(base, `/tunnel?${query}`);
  if (!url) return deny(502, unavailableHeaders());
  const headers = new Headers();
  if (connectBody != null) headers.set("content-type", "application/x-www-form-urlencoded; charset=UTF-8");
  else {
    const type = request.headers.get("content-type");
    if (type && type.length < 120) headers.set("content-type", type);
  }
  const tunnelToken = request.headers.get("guacamole-tunnel-token");
  if (tunnelToken && tunnelToken.length <= 500) headers.set("guacamole-tunnel-token", tunnelToken);
  if (seat.cookie) headers.set("cookie", seat.cookie);
  const method = connectBody != null || query.startsWith("write:") ? "POST" : "GET";
  const bytes = method === "POST" && connectBody == null ? await request.arrayBuffer() : null;
  if (bytes && bytes.byteLength > 1_000_000) return deny(413, unavailableHeaders());
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method,
      headers,
      body: connectBody != null ? connectBody : bytes ?? undefined,
      redirect: "manual",
      signal: request.signal,
    });
  } catch (err) {
    if (isClientAbort(err) || request.signal.aborted) return new Response(null, { status: 499 });
    return deny(502, unavailableHeaders());
  }
  const setCookies = typeof upstream.headers.getSetCookie === "function" ? upstream.headers.getSetCookie() : [];
  if (setCookies.length) seat.cookie = mergeCookieHeader(seat.cookie, setCookies);
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel().catch(() => undefined);
    return deny(502, unavailableHeaders());
  }
  if (upstream.status !== 200) {
    await upstream.body?.cancel().catch(() => undefined);
    const headersOut = tunnelResponseHeaders(upstream.headers);
    if (!headersOut.get("guacamole-status-code")) {
      headersOut.set("guacamole-status-code", String(GUAC_STATUS.UPSTREAM_UNAVAILABLE));
    }
    const message = headersOut.get("guacamole-error-message") || "";
    if (/password|secret|token|data=/i.test(message)) headersOut.set("guacamole-error-message", "upstream");
    return new Response(null, { status: upstream.status, headers: headersOut });
  }
  return new Response(quietTunnelBody(upstream.body, request.signal), { status: 200, headers: tunnelResponseHeaders(upstream.headers) });
}

/** A page leaving mid-read is not a server fault. Close the stream and stay quiet. */
function quietTunnelBody(body: ReadableStream<Uint8Array> | null, signal: AbortSignal): ReadableStream<Uint8Array> | null {
  if (!body) return null;
  const reader = body.getReader();
  const closeReader = () => reader.cancel().then(() => undefined, () => undefined);
  if (signal.aborted) {
    void closeReader();
    return null;
  }
  const onAbort = () => {
    void closeReader();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal.aborted) {
        controller.close();
        await closeReader();
        return;
      }
      try {
        const step = await reader.read();
        if (step.done) controller.close();
        else controller.enqueue(step.value);
      } catch (err) {
        if (isClientAbort(err) || signal.aborted) controller.close();
        else controller.error(err);
      }
    },
    cancel() {
      signal.removeEventListener("abort", onAbort);
      return closeReader();
    },
  });
}

/** Proxy one tunnel read, write, connect, or release. The caller already checked the CROK session. */
export async function proxyWindowsTunnel(request: Request, ticket: string): Promise<Response> {
  const who = await windowsActor();
  if (!who || !validTicketId(ticket)) return deny(401, guacDenyHeaders(GUAC_STATUS.CLIENT_UNAUTHORIZED, "signin"));
  const clientId = clientIdOf(request);
  if (!clientId) return deny(403, guacDenyHeaders(GUAC_STATUS.CLIENT_FORBIDDEN, "client"));
  const gate = await windowsDeskGate(who.userId);
  if (!gate.ok || !gate.cfg.key) return deny(403, guacDenyHeaders(GUAC_STATUS.CLIENT_FORBIDDEN, "denied"));

  const op = parseTunnelQuery(new URL(request.url).search);
  const owned = byUser.get(who.userId) ?? null;
  const ownedHere = owned && owned.sessionId === who.sessionId ? owned : null;

  if (op.kind === "release") {
    const seat = byTicket.get(ticket) ?? null;
    if (seat && seat.userId === who.userId && seat.sessionId === who.sessionId) {
      const released = releaseSeat(seat, clientId);
      if (released.drop) {
        forget(seat);
        if (released.revokedToken) void revokeGuacSession(gate.cfg.url, released.revokedToken, seat.dataSource, fetch);
      }
    }
    return new Response(null, { status: 204, headers: tunnelResponseHeaders({ get: () => null }) });
  }

  if (op.kind === "ignore") return deny(404, unavailableHeaders());

  if (op.kind === "connect") {
    const same = ownedHere && ownedHere.ticket === ticket ? ownedHere : null;
    const use = decideTokenUse({
      hasToken: Boolean(same?.authToken),
      takeover: request.headers.get(WINDOWS_TAKEOVER_HEADER) === "1",
      clientMatches: same?.clientId === clientId,
    });
    if (use === "handoff" || (ownedHere && ownedHere.ticket !== ticket && ownedHere.clientId !== clientId && request.headers.get(WINDOWS_TAKEOVER_HEADER) !== "1")) {
      return deny(409, handoffHeaders());
    }
    let seat = same;
    if (use === "mint") {
      if (!(await spendWindowsTicket(ticket, who.userId, who.sessionId))) {
        return deny(401, guacDenyHeaders(GUAC_STATUS.CLIENT_UNAUTHORIZED, "ticket"));
      }
      const scope = await windowsScopeFor(who.userId, (gate.email || "").trim().toLowerCase());
      await prepareWindowsDrive(gate.cfg, scope);
      const blob = signAndEncrypt(
        JSON.stringify(jsonAuthPayload(gate.cfg, guacUsername({ id: who.userId, email: gate.email }), Date.now(), scope)),
        gate.cfg.key,
      );
      const exchanged = await exchangeGuacToken(gate.cfg.url, blob, fetch);
      if (!exchanged) return deny(502, unavailableHeaders());
      if (ownedHere?.authToken) await revokeGuacSession(gate.cfg.url, ownedHere.authToken, ownedHere.dataSource, fetch);
      const claimed = claimSeat(ownedHere, {
        userId: who.userId,
        clientId,
        ticket,
        authToken: exchanged.authToken,
        takeover: true,
      });
      if (!claimed.ok) return deny(409, handoffHeaders());
      const live: LiveSeat = {
        ...claimed.seat,
        sessionId: who.sessionId,
        cookie: exchanged.cookie || ownedHere?.cookie || "",
        dataSource: exchanged.dataSource,
        connectionId: gate.cfg.connectionId,
      };
      remember(live, ownedHere);
      seat = live;
      if (ownedHere?.authToken) {
        noteWindowsRecovery("reset");
        void noteChange(who.userId, "windows", "{who} reset the Windows session and opened it again.");
      }
    } else if (same) {
      noteWindowsRecovery("reconnect");
      void noteChange(who.userId, "windows", "{who} reconnected Windows with the same pass.");
    }
    if (!seat) return deny(502, unavailableHeaders());
    const clientBody = await request.text();
    if (clientBody.length > 16_384) return deny(413, unavailableHeaders());
    const body = tunnelConnectBody(clientBody, {
      token: seat.authToken,
      connectionId: gate.cfg.connectionId,
      dataSource: seat.dataSource,
    });
    return forward(gate.cfg.url, "connect", body, request, seat);
  }

  const seat = byTicket.get(ticket) ?? null;
  if (!seat || seat.userId !== who.userId || seat.sessionId !== who.sessionId || seat.clientId !== clientId) {
    if (ownedHere && ownedHere.clientId !== clientId) return deny(409, handoffHeaders());
    return deny(401, guacDenyHeaders(GUAC_STATUS.CLIENT_UNAUTHORIZED, "ticket"));
  }
  return forward(gate.cfg.url, op.query, null, request, seat);
}
