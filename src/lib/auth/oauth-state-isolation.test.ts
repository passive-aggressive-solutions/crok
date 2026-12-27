/**
 * GHSA-965c-763c-88jm: an OAuth state value must not finish a magic-link sign-in.
 * GHSA-r4xp-prcw-77qf: this app does not mount the OAuth Proxy plugin.
 * Fake mailboxes only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { genericOAuth } from "better-auth/plugins";
import { magicLink } from "better-auth/plugins/magic-link";
import { brokerCallbackPath, legacyOAuthCallbackRequest } from "./oauth-callback-path.ts";

const ORIGIN = "http://127.0.0.1:4010";
const VICTIM = "victim@example.test";
const STRANGER = "stranger@example.test";
const SECRET = "test-secret-test-secret-test-secret-0123";

type Sent = { email: string; url: string };

function makeAuth(sent: Sent[], mode: "plain" | "hashed") {
  const db: Record<string, unknown[]> = { user: [], session: [], account: [], verification: [] };
  const auth = betterAuth({
    baseURL: ORIGIN,
    secret: SECRET,
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    emailAndPassword: { enabled: true },
    trustedOrigins: [ORIGIN],
    verification: mode === "hashed" ? { storeIdentifier: "hashed" } : undefined,
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "grok-google",
            clientId: "test-client",
            clientSecret: "test-client-secret",
            authorizationUrl: "https://idp.example.test/authorize",
            tokenUrl: "https://idp.example.test/token",
            pkce: false,
            authorizationUrlParams: { idp: "google", prompt: "login" },
          },
        ],
      }),
      brokerCallbackPath(),
      magicLink({
        storeToken: mode === "hashed" ? "hashed" : "plain",
        async sendMagicLink({ email, url }) {
          sent.push({ email, url });
        },
      }),
    ],
  });
  return { auth, db };
}

const headers = { "content-type": "application/json", origin: ORIGIN };

async function signUp(auth: ReturnType<typeof makeAuth>["auth"], email: string) {
  const res = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-up/email`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password: "example-password-example-01", name: "Example Visitor" }),
    }),
  );
  assert.equal(res.status, 200, await res.clone().text());
  return res;
}

async function startOAuth(auth: ReturnType<typeof makeAuth>["auth"], email: string) {
  const res = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        provider: "grok-google",
        disableRedirect: true,
        callbackURL: `${ORIGIN}/desk`,
        additionalData: { type: "magic-link", email },
      }),
    }),
  );
  assert.equal(res.status, 200, await res.clone().text());
  const body = (await res.json()) as { url?: string };
  const state = new URL(body.url ?? "").searchParams.get("state");
  assert.ok(state, "oauth state");
  const redirect = new URL(body.url ?? "");
  assert.equal(redirect.searchParams.get("redirect_uri"), `${ORIGIN}/api/auth/oauth2/callback/grok-google`);
  assert.equal(redirect.searchParams.get("code_challenge"), null);
  assert.equal(redirect.searchParams.get("idp"), "google");
  return state;
}

async function verifyMagic(auth: ReturnType<typeof makeAuth>["auth"], token: string) {
  return auth.handler(
    new Request(`${ORIGIN}/api/auth/magic-link/verify?token=${encodeURIComponent(token)}&callbackURL=${encodeURIComponent(`${ORIGIN}/desk`)}`, {
      headers: { origin: ORIGIN },
    }),
  );
}

function sessionCount(db: Record<string, unknown[]>) {
  return db.session?.length ?? 0;
}

function refused(res: Response) {
  const location = res.headers.get("location") ?? "";
  assert.match(location, /error=INVALID_TOKEN/);
  assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /session_token=/);
}

async function attack(mode: "plain" | "hashed") {
  const sent: Sent[] = [];
  const { auth, db } = makeAuth(sent, mode);
  await signUp(auth, VICTIM);
  await signUp(auth, STRANGER);
  const before = sessionCount(db);
  const state = await startOAuth(auth, VICTIM);
  const adapter = (await auth.$context).internalAdapter;
  const stored = await adapter.findVerificationValue(`auth-state:${state}`);
  assert.ok(stored, "state is stored under its own purpose");

  const first = await verifyMagic(auth, state);
  refused(first);
  const replay = await verifyMagic(auth, state);
  refused(replay);
  const forged = await verifyMagic(auth, "forged-oauth-state-not-issued");
  refused(forged);
  assert.equal(sessionCount(db), before, "oauth state did not open a session");
  assert.ok(await adapter.findVerificationValue(`auth-state:${state}`), "replay did not consume the oauth state");

  const link = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email: STRANGER, callbackURL: `${ORIGIN}/desk` }),
    }),
  );
  assert.equal(link.status, 200);
  assert.equal(sent.at(-1)?.email, STRANGER);
  const token = new URL(sent.at(-1)?.url ?? "").searchParams.get("token");
  assert.ok(token);
  const ok = await verifyMagic(auth, token);
  assert.match(ok.headers.get("set-cookie") ?? "", /session_token=/);
  assert.doesNotMatch(ok.headers.get("location") ?? "", /error=/);
  const cookie = ok.headers.get("set-cookie") ?? "";
  const session = await auth.handler(
    new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie, origin: ORIGIN } }),
  );
  const who = (await session.json()) as { user?: { email?: string } };
  assert.equal(who.user?.email, STRANGER);
  assert.notEqual(who.user?.email, VICTIM);
  const again = await verifyMagic(auth, token);
  refused(again);
}

test("oauth state cannot sign in as another user when magic-link tokens are plain", async () => {
  await attack("plain");
});

test("oauth state cannot sign in as another user when both stores hash identifiers", async () => {
  await attack("hashed");
});

test("legacy broker callback reaches the social handler and is not a session", async () => {
  const { auth } = makeAuth([], "plain");
  const hit = new Request(`${ORIGIN}/api/auth/oauth2/callback/grok-google?code=not-a-real-code`);
  const res = await auth.handler(legacyOAuthCallbackRequest(hit));
  assert.notEqual(res.status, 404);
  assert.match(res.headers.get("location") ?? "", /error=/);
  assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /session_token=/);
});

test("shop auth does not mount the oauth proxy plugin", () => {
  const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  const client = readFileSync(new URL("./client.ts", import.meta.url), "utf8");
  const seeker = readFileSync(new URL("../seeker/auth.server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(server, /oauthProxy|oAuthProxy/);
  assert.doesNotMatch(client, /oauthProxy|oAuthProxy/);
  assert.doesNotMatch(seeker, /oauthProxy|oAuthProxy/);
  assert.match(server, /pkce:\s*false/);
  assert.match(server, /brokerCallbackPath\(\)/);
});
