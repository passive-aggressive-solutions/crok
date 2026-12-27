/**
 * Mail only on the home network or overlay VPN (src/lib/mail-network-core.ts).
 * Mail pages answer a friendly 403 page; mail APIs and mail server functions
 * answer 403 JSON. Runs before the remote gate (names sort that way).
 * Fails closed: a check that throws refuses the mail request.
 */
import { socketAddressFrom } from "../../src/lib/client-ip.ts";
import { moduleForServerFnId } from "../../src/lib/dependencies/server-fn-map.ts";
import { mailNetworkPath, mailOffNetworkJson, mailOffNetworkPage } from "../../src/lib/mail-network-core.ts";
import { mailNetworkFor } from "../../src/lib/mail-network.server.ts";

interface MailNetworkEvent {
  url: URL;
  req: Request;
}

export function mailRequestKind(pathname: string): "page" | "api" | null {
  const kind = mailNetworkPath(pathname);
  if (kind) return kind;
  const fn = /^\/_serverFn\/([^/?]+)/.exec(pathname || "");
  if (!fn?.[1]) return null;
  let id = fn[1];
  try {
    id = decodeURIComponent(id);
  } catch {
    return null;
  }
  return moduleForServerFnId(id) === "mail" ? "api" : null;
}

export default async function crokMailNetwork(
  event: MailNetworkEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const kind = mailRequestKind(event.url?.pathname || "/");
  if (!kind) return next();
  let allowed = false;
  try {
    allowed = mailNetworkFor(event.req.headers, socketAddressFrom(event)).allowed;
  } catch (err) {
    console.error("mail-network: check failed", err instanceof Error ? err.name : "unknown");
  }
  if (allowed) return next();
  return kind === "page" ? mailOffNetworkPage() : mailOffNetworkJson();
}
