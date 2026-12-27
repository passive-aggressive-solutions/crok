/**
 * Client address for rate limits and the sign-in log.
 *
 * The app listens on the loopback interface. cloudflared and the local proxy
 * are the only peers that should connect. Their socket is 127.0.0.1 or ::1,
 * and only then is Cloudflare's cf-connecting-ip the client.
 * A request that did not come from that local peer keeps the socket address.
 * X-Forwarded-For and X-Real-IP are never read: a client can set both.
 */

export function socketAddressFrom(event: unknown): string {
  if (!event || typeof event !== "object") return "";
  const bag = event as {
    node?: { req?: { socket?: { remoteAddress?: string }; connection?: { remoteAddress?: string } } };
    context?: { clientAddress?: string };
    req?: { socket?: { remoteAddress?: string } };
  };
  const fromNode = bag.node?.req?.socket?.remoteAddress || bag.node?.req?.connection?.remoteAddress;
  if (fromNode) return fromNode;
  if (bag.context?.clientAddress) return bag.context.clientAddress;
  if (bag.req?.socket?.remoteAddress) return bag.req.socket.remoteAddress;
  return "";
}

export function normalizeIp(raw: string | null | undefined): string {
  let value = String(raw ?? "").trim().toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  if (value.startsWith("::ffff:")) value = value.slice(7);
  return value;
}

export function isLocalProxyPeer(socketAddress: string | null | undefined): boolean {
  const ip = normalizeIp(socketAddress);
  return ip === "127.0.0.1" || ip === "::1";
}

function looksLikeIp(value: string): boolean {
  if (!value || value.length > 64 || /[\s,]/.test(value)) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return value.split(".").every((part) => {
      const n = Number(part);
      return n >= 0 && n <= 255 && String(n) === String(Number(part));
    });
  }
  return value.includes(":") && /^[0-9a-f:]+$/i.test(value);
}

/**
 * cf-connecting-ip when the socket is the local tunnel or proxy.
 * Otherwise the socket address. Missing peer is "unknown".
 */
export function trustedClientIp(headers: Headers | null | undefined, socketAddress: string | null | undefined): string {
  const socket = normalizeIp(socketAddress);
  if (isLocalProxyPeer(socket)) {
    const cf = normalizeIp(headers?.get("cf-connecting-ip"));
    if (looksLikeIp(cf)) return cf;
  }
  return socket || "unknown";
}
