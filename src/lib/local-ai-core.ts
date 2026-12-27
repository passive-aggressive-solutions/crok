import { createHash } from "node:crypto";

/**
 * "Open Local AI": sign a CROK user into the shop's AnythingLLM (the GPU container, ai.crok.us.com) with
 * AnythingLLM's Simple SSO. Server-only. CROK on the app container and the staging container calls through the
 * Cloudflare tunnel and needs a Cloudflare Access service token plus an AnythingLLM API key.
 */

export type LocalAiConfig = {
  /** Base URL CROK's server calls, e.g. https://ai.crok.us.com */
  url: string;
  /** Base URL the browser is sent to (defaults to url). */
  publicUrl: string;
  apiKey: string;
  cfId: string;
  cfSecret: string;
};

export type LocalAiUser = { id: string; email: string | null; name: string | null };

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class LocalAiError extends Error {}

const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");

/** null when any required variable is missing: the button stays hidden. */
export function localAiConfig(env: Record<string, string | undefined>): LocalAiConfig | null {
  const url = trimSlash(env.ANYTHINGLLM_URL || "");
  const apiKey = (env.ANYTHINGLLM_API_KEY || "").trim();
  const cfId = (env.CF_ACCESS_CLIENT_ID || "").trim();
  const cfSecret = (env.CF_ACCESS_CLIENT_SECRET || "").trim();
  if (!/^https:\/\//.test(url) || !apiKey || !cfId || !cfSecret) return null;
  return { url, publicUrl: trimSlash(env.ANYTHINGLLM_PUBLIC_URL || "") || url, apiKey, cfId, cfSecret };
}

/**
 * Stable AnythingLLM username for a CROK user: "crok-<email name>-<6 hex of the user id>".
 * Fits AnythingLLM's rules (2-32 chars, /^[a-z][a-z0-9._@-]*$/) and never collides between users.
 */
export function anythingUsername(user: LocalAiUser): string {
  const hash = createHash("sha256").update(user.id).digest("hex").slice(0, 6);
  const base = (user.email?.split("@")[0] || user.name || "user")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+/g, "-")
    .replace(/[-.]+$/, "")
    .slice(0, 18);
  return `crok-${base || "user"}-${hash}`;
}

export function privateWorkspaceName(username: string): string {
  return `Private ${username}`;
}

type AUser = { id: number; username: string; suspended?: number | boolean };
type AWorkspace = { id: number; name: string; slug: string };

/** Find or create the user and their private workspace, then return a one-time sign-in URL. */
export async function openLocalAiSession(
  cfg: LocalAiConfig,
  user: LocalAiUser,
  fetchImpl: Fetch,
  newPassword: () => string,
): Promise<string> {
  async function api<T>(path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${cfg.url}/api${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          "CF-Access-Client-Id": cfg.cfId,
          "CF-Access-Client-Secret": cfg.cfSecret,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
      });
    } catch {
      throw new LocalAiError("Local AI is not reachable right now.");
    }
    if (res.status >= 300 && res.status < 400) throw new LocalAiError("Local AI rejected CROK's access token.");
    const data = (await res.json().catch(() => ({}))) as T & { error?: string | null };
    if (!res.ok || data?.error) throw new LocalAiError(`Local AI said: ${data?.error || res.status}`);
    return data;
  }

  const username = anythingUsername(user);
  const { users = [] } = await api<{ users?: AUser[] }>("/v1/admin/users");
  let account = users.find((u) => u.username === username);
  if (account?.suspended) throw new LocalAiError("Your Local AI account is suspended. Ask an admin.");
  if (!account) {
    const made = await api<{ user?: AUser }>("/v1/admin/users/new", { username, password: newPassword(), role: "default" });
    if (!made.user) throw new LocalAiError("Local AI could not create your account.");
    account = made.user;
  }

  const name = privateWorkspaceName(username);
  const { workspaces = [] } = await api<{ workspaces?: AWorkspace[] }>("/v1/workspaces");
  let space = workspaces.find((w) => w.name === name);
  if (!space) {
    const made = await api<{ workspace?: AWorkspace }>("/v1/workspace/new", { name });
    if (!made.workspace) throw new LocalAiError("Local AI could not create your workspace.");
    space = made.workspace;
  }
  await api(`/v1/admin/workspaces/${encodeURIComponent(space.slug)}/manage-users`, { userIds: [account.id], reset: false });

  const { loginPath } = await api<{ loginPath?: string }>(`/v1/users/${account.id}/issue-auth-token`);
  if (!loginPath || !loginPath.startsWith("/sso/simple?")) throw new LocalAiError("Local AI did not issue a sign-in link.");
  return `${cfg.publicUrl}${loginPath}&redirectTo=${encodeURIComponent(`/workspace/${space.slug}`)}`;
}
