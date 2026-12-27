/**
 * Server side of "mail only on the home network or overlay VPN" (mail-network-core.ts).
 */
import { currentSocketAddress } from "./client-peer.ts";
import { classifyIngress, INGRESS_HEADER } from "./ingress-core.ts";
import { CLOUDFLARE_HEADERS, decideMailNetwork, MailOffNetworkError, type MailNetworkDecision } from "./mail-network-core.ts";

type Env = Record<string, string | undefined>;

export function mailNetworkFor(headers: Headers, socketAddress: string, env: Env = process.env): MailNetworkDecision {
  const lanIngress =
    classifyIngress({
      presentedSecret: headers.get(INGRESS_HEADER) ?? "",
      expectedSecret: env.CROK_INGRESS_SECRET ?? "",
      cfRay: headers.get("cf-ray") ?? "",
      cfConnectingIp: headers.get("cf-connecting-ip") ?? "",
    }) === "lan";
  return decideMailNetwork({
    cloudflare: CLOUDFLARE_HEADERS.map((name) => headers.get(name)),
    socketAddress,
    lanIngress,
    forwardedFor: headers.get("x-forwarded-for"),
    realIp: headers.get("x-real-ip"),
  });
}

/** The current server function request. No request or no socket: refused. */
export async function requestMailNetwork(): Promise<MailNetworkDecision> {
  const { getRequest } = await import("@tanstack/react-start/server");
  let headers: Headers;
  try {
    headers = getRequest().headers;
  } catch {
    return { allowed: false, reason: "outside", ip: "" };
  }
  return mailNetworkFor(headers, currentSocketAddress());
}

/** Second layer behind server/middleware/crok-mail-network.ts. Every mail server function calls it. */
export async function assertMailNetwork(): Promise<void> {
  const decision = await requestMailNetwork();
  if (!decision.allowed) throw new MailOffNetworkError();
}
