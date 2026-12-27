import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LocalAiError, anythingUsername, localAiConfig, openLocalAiSession, privateWorkspaceName } from "./local-ai-core.ts";

const env = {
  ANYTHINGLLM_URL: "https://ai.example.test/",
  ANYTHINGLLM_API_KEY: "k",
  CF_ACCESS_CLIENT_ID: "id",
  CF_ACCESS_CLIENT_SECRET: "sec",
};

describe("localAiConfig", () => {
  it("is null when any variable is missing (button hidden)", () => {
    for (const k of Object.keys(env)) assert.equal(localAiConfig({ ...env, [k]: "" }), null, k);
    assert.equal(localAiConfig({ ...env, ANYTHINGLLM_URL: "http://plain.example" }), null);
  });
  it("trims slashes and defaults the public URL", () => {
    const c = localAiConfig(env)!;
    assert.equal(c.url, "https://ai.example.test");
    assert.equal(c.publicUrl, "https://ai.example.test");
  });
});

describe("anythingUsername", () => {
  it("fits AnythingLLM rules and is stable per user", () => {
    const a = anythingUsername({ id: "u1", email: "Pat.Sample+x@Example.com", name: null });
    assert.match(a, /^[a-z][a-z0-9._@-]*$/);
    assert.ok(a.length >= 2 && a.length <= 32, a);
    assert.equal(a, anythingUsername({ id: "u1", email: "Pat.Sample+x@Example.com", name: null }));
    assert.notEqual(a, anythingUsername({ id: "u2", email: "Pat.Sample+x@Example.com", name: null }));
    assert.match(anythingUsername({ id: "u3", email: null, name: "123 !!" }), /^crok-user-[0-9a-f]{6}$/);
  });
});

type FakeState = { users: { id: number; username: string; suspended?: number }[]; workspaces: { id: number; name: string; slug: string }[] };

function fakeAnything(state: FakeState) {
  const calls: { path: string; body: unknown; headers: Record<string, string> }[] = [];
  const fetchImpl = async (input: string, init?: RequestInit) => {
    const path = input.replace("https://ai.example.test/api", "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body, headers: init?.headers as Record<string, string> });
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (path === "/v1/admin/users") return json({ users: state.users });
    if (path === "/v1/admin/users/new") {
      const user = { id: 7, username: body.username };
      state.users.push(user);
      return json({ user, error: null });
    }
    if (path === "/v1/workspaces") return json({ workspaces: state.workspaces });
    if (path === "/v1/workspace/new") {
      const workspace = { id: 9, name: body.name, slug: "private-x" };
      state.workspaces.push(workspace);
      return json({ workspace });
    }
    if (path.startsWith("/v1/admin/workspaces/")) return json({ success: true, error: null });
    if (/^\/v1\/users\/\d+\/issue-auth-token$/.test(path)) return json({ token: "t", loginPath: "/sso/simple?token=t" });
    return new Response("{}", { status: 404 });
  };
  return { calls, fetchImpl };
}

describe("openLocalAiSession", () => {
  const cfg = localAiConfig(env)!;
  const user = { id: "u1", email: "sam@shop.test", name: "Sam" };

  it("creates the user and private workspace once, then returns the SSO link", async () => {
    const state: FakeState = { users: [], workspaces: [] };
    const { calls, fetchImpl } = fakeAnything(state);
    const url = await openLocalAiSession(cfg, user, fetchImpl, () => "pw");
    assert.equal(url, "https://ai.example.test/sso/simple?token=t&redirectTo=%2Fworkspace%2Fprivate-x");
    assert.ok(calls.every((c) => c.headers["CF-Access-Client-Id"] === "id" && c.headers.Authorization === "Bearer k"));
    const manage = calls.find((c) => c.path.includes("manage-users"))!;
    assert.deepEqual(manage.body, { userIds: [7], reset: false });
    assert.equal(state.workspaces[0].name, privateWorkspaceName(anythingUsername(user)));
    const again = fakeAnything(state);
    await openLocalAiSession(cfg, user, again.fetchImpl, () => "pw");
    assert.ok(!again.calls.some((c) => c.path.endsWith("/new")), "second open reuses user and workspace");
  });

  it("refuses suspended users and Access redirects", async () => {
    const state: FakeState = { users: [{ id: 3, username: anythingUsername(user), suspended: 1 }], workspaces: [] };
    await assert.rejects(openLocalAiSession(cfg, user, fakeAnything(state).fetchImpl, () => "pw"), LocalAiError);
    const redirect = async () => new Response("", { status: 302, headers: { Location: "https://x.cloudflareaccess.com" } });
    await assert.rejects(openLocalAiSession(cfg, user, redirect, () => "pw"), /access token/);
  });
});
