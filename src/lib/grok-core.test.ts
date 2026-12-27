import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { evaluateConfig } from "../../scripts/config-registry.mjs";
import { DOCUMENT_REFUSAL } from "./ai-guard.ts";
import {
  createThread,
  deleteModel,
  finishStreamTurn,
  listModels,
  openTurn,
  saveModel,
  setThreadModel,
  type AiMessage,
  type AiSealer,
  type AiViewer,
  type ChatStreamEvent,
  type Query,
} from "./ai-chat-core.ts";
import { formatAnswerMeta } from "./ai-speed.ts";
import { openAiBody, sealAiBody } from "./ai-seal.ts";
import { CONTROLLED } from "./ai-docs-core.ts";
import {
  executeChatRoute,
  grokBackoffMs,
  grokCapLevel,
  grokCatalog,
  grokChatMessages,
  GrokStop,
  GROK_CAP_BLOCK,
  GROK_FAILED_STOP,
  GROK_IMAGE_NOTE,
  GROK_OFF_STOP,
  GROK_OWNER_FALLBACK,
  GROK_OWNER_ONLY,
  GROK_RESTRICTED_NOTE,
  GROK_UNCONFIGURED_STOP,
  isRestrictedLabel,
  normGrokModel,
  parseXaiUsage,
  planChatRoute,
  textIsRestricted,
  XAI_MODEL_DEFAULT,
} from "./grok-core.ts";
import { grokServerConfig, xaiChatCompletion } from "./grok.server.ts";
import { canUseGrok } from "./grok-access.ts";
import { readGrokAdmin, saveGrokShop } from "./grok-shop.ts";
import { setOwnerEmails } from "./shop.ts";

const root = join(import.meta.dirname, "..", "..");
const secret = "xai-test-key-should-not-leak";
const doug: AiViewer = { shopId: "shop-a", userId: "doug", role: "owner", isOwner: true, isDeveloper: false };
const ada: AiViewer = { shopId: "shop-a", userId: "ada", role: "technician", isOwner: false, isDeveloper: false };
const admin: AiViewer = { shopId: "shop-a", userId: "admin", role: "admin", isOwner: false, isDeveloper: false };
const installOwner: AiViewer = { shopId: "shop-a", userId: "install-owner", role: "owner", isOwner: true, isDeveloper: false };
const developer: AiViewer = { shopId: "shop-a", userId: "dev-user", role: "developer", isOwner: false, isDeveloper: true };
const itAdmin: AiViewer = { shopId: "shop-a", userId: "it-admin", role: "it_admin", isOwner: false, isDeveloper: false };
const OWNER_EMAIL = "owner@example.com";

function actorFor(email: string, userId = "person") {
  return {
    userId,
    q: async <T>(text: string) => {
      if (text.includes("to_regclass")) return [{ reg: "user" }] as T[];
      if (text.includes('"user"')) return [{ email }] as T[];
      return [] as T[];
    },
  };
}
const sealer: AiSealer = {
  seal: (plain, ctx) => sealAiBody(plain, ctx, { CROK_SECRET_KEY: "test-secret-key-at-least-24-chars" }),
  open: (sealed, ctx) => openAiBody(sealed, ctx, { CROK_SECRET_KEY: "test-secret-key-at-least-24-chars" }),
};

const baseRoute = {
  backend: "grok" as const,
  modelId: "grok-4.7",
  messages: [{ role: "user", content: "What is 2 + 2?" }],
  labels: [] as string[],
  restricted: false,
  hasImages: false,
  grokEnabled: true,
  keyConfigured: true,
  allowedModelIds: ["grok-4.7"],
  monthTokens: 0,
  monthlyCap: 1000,
  localModelId: "qwen3:latest",
  callerMayUseGrok: true,
};

describe("Grok policy", () => {
  before(() => setOwnerEmails([OWNER_EMAIL]));
  after(() => setOwnerEmails([]));
  it("warns at 70% and blocks at 90%", () => {
    assert.equal(grokCapLevel(69, 100), "ok");
    assert.equal(grokCapLevel(70, 100), "warn");
    assert.equal(grokCapLevel(89, 100), "warn");
    assert.equal(grokCapLevel(90, 100), "block");
    assert.equal(grokCapLevel(0, null), "ok");
    const warned = planChatRoute({ ...baseRoute, monthTokens: 700 });
    assert.equal(warned.action, "grok");
    if (warned.action === "grok") assert.match(warned.notice || "", /70%/);
    const blocked = planChatRoute({ ...baseRoute, monthTokens: 900 });
    assert.equal(blocked.action, "stop");
    if (blocked.action === "stop") assert.equal(blocked.capped, true);
  });

  it("reads prompt, completion, and total tokens from the documented usage object", () => {
    const chat = parseXaiUsage({
      prompt_tokens: 125,
      completion_tokens: 48,
      total_tokens: 173,
      prompt_tokens_details: { text_tokens: 125, cached_tokens: 98 },
      completion_tokens_details: { reasoning_tokens: 0 },
    });
    assert.deepEqual(chat, { promptTokens: 125, completionTokens: 48, totalTokens: 173 });
    const cost = parseXaiUsage({ input_tokens: 199, output_tokens: 1, total_tokens: 200, cost_in_usd_ticks: 158500 });
    assert.deepEqual(cost, { promptTokens: 199, completionTokens: 1, totalTokens: 200 });
  });

  it("keeps the model list in config and defaults to the documented chat model", () => {
    assert.equal(XAI_MODEL_DEFAULT, "grok-4.7");
    assert.deepEqual(grokCatalog({}).allowedModelIds, ["grok-4.7"]);
    assert.equal(grokCatalog({}).baseUrl, "https://api.x.ai/v1");
    assert.deepEqual(grokCatalog({ XAI_MODELS: "grok-4.6, grok-4.7" }).allowedModelIds, ["grok-4.6", "grok-4.7"]);
    assert.equal(grokCatalog({ XAI_API_BASE: "http://evil.example/v1" }).baseUrl, "https://api.x.ai/v1");
    assert.equal(normGrokModel("grok-4.7"), "grok-4.7");
    assert.equal(normGrokModel("grok-4.7:latest"), "");
    for (const label of CONTROLLED) assert.equal(isRestrictedLabel(label), true);
    assert.equal(textIsRestricted("ordinary yard note"), false);
    assert.equal(textIsRestricted("The packet is marked ITAR."), true);
  });

  it("never sends restricted text or personal fields to the Grok caller", async () => {
    let grokCalls = 0;
    let outbound = "";
    const result = await executeChatRoute(
      { ...baseRoute, messages: [{ role: "user", content: "Summarize the ITAR note." }], labels: ["itar"] },
      {
        callGrok: async (_model, messages) => {
          grokCalls += 1;
          outbound = JSON.stringify(messages);
          return { content: "no", promptTokens: 1, completionTokens: 1, totalTokens: 2 };
        },
        callLocal: async () => ({ content: "local only", promptTokens: 3, completionTokens: 4, totalTokens: null }),
      },
    );
    assert.equal(grokCalls, 0);
    assert.equal(outbound, "");
    assert.equal(result.backend, "local");
    assert.equal(result.modelId, "qwen3:latest");
    assert.equal(result.notice, GROK_RESTRICTED_NOTE);
    const stripped = grokChatMessages([{ role: "user", content: "hello", name: "Ada", email: "ada@example.com" } as { role: string; content: string }]);
    assert.deepEqual(stripped, [{ role: "user", content: "hello" }]);
    assert.equal(JSON.stringify(stripped).includes("ada@example.com"), false);
    assert.equal(JSON.stringify(stripped).includes("email"), false);
  });

  it("sends the selected model to xAI and does not replace an error with the local model", async () => {
    let grokModel = "";
    let localCalls = 0;
    const answered = await executeChatRoute(baseRoute, {
      callGrok: async (model) => {
        grokModel = model;
        return { content: "4", promptTokens: 1, completionTokens: 1, totalTokens: 2 };
      },
      callLocal: async () => {
        localCalls += 1;
        return { content: "local", promptTokens: 1, completionTokens: 1, totalTokens: null };
      },
    });
    assert.equal(grokModel, "grok-4.7");
    assert.equal(answered.backend, "grok");
    assert.equal(answered.modelId, "grok-4.7");
    assert.equal(localCalls, 0);
    await assert.rejects(
      () => executeChatRoute(baseRoute, {
        callGrok: async () => {
          throw new Error("rate limited");
        },
        callLocal: async () => {
          localCalls += 1;
          return { content: "local", promptTokens: 2, completionTokens: 2, totalTokens: null };
        },
      }),
      (err: unknown) => err instanceof GrokStop && err.message === GROK_FAILED_STOP,
    );
    assert.equal(localCalls, 0);
    const off = planChatRoute({ ...baseRoute, grokEnabled: false });
    assert.equal(off.action, "stop");
    if (off.action === "stop") assert.equal(off.message, GROK_OFF_STOP);
    const bare = planChatRoute({ ...baseRoute, keyConfigured: false });
    assert.equal(bare.action, "stop");
    if (bare.action === "stop") assert.equal(bare.message, GROK_UNCONFIGURED_STOP);
    let imageCalls = 0;
    const picture = await executeChatRoute({ ...baseRoute, hasImages: true }, {
      callGrok: async () => {
        imageCalls += 1;
        return { content: "no", promptTokens: 1, completionTokens: 1, totalTokens: 2 };
      },
      callLocal: async () => ({ content: "local picture", promptTokens: 1, completionTokens: 1, totalTokens: null }),
    });
    assert.equal(imageCalls, 0);
    assert.equal(picture.backend, "local");
    assert.equal(picture.modelId, "qwen3:latest");
    assert.equal(picture.notice, GROK_IMAGE_NOTE);
    let calls = 0;
    await assert.rejects(
      () => executeChatRoute({ ...baseRoute, monthTokens: 900 }, {
        callGrok: async () => {
          calls += 1;
          return { content: "no", promptTokens: 1, completionTokens: 1, totalTokens: 2 };
        },
        callLocal: async () => ({ content: "local", promptTokens: 1, completionTokens: 1, totalTokens: null }),
      }),
      (err: unknown) => err instanceof GrokStop && err.capped && err.message === GROK_CAP_BLOCK,
    );
    assert.equal(calls, 0);
  });

  it("refuses xAI for anyone except the software owner and does not call out", async () => {
    let grokCalls = 0;
    const refused = await executeChatRoute(
      { ...baseRoute, callerMayUseGrok: false },
      {
        callGrok: async () => {
          grokCalls += 1;
          return { content: "no", promptTokens: 1, completionTokens: 1, totalTokens: 2 };
        },
        callLocal: async () => ({ content: "local only", promptTokens: 1, completionTokens: 1, totalTokens: null }),
      },
    );
    assert.equal(grokCalls, 0);
    assert.equal(refused.backend, "local");
    assert.equal(refused.modelId, "qwen3:latest");
    assert.equal(refused.notice, GROK_OWNER_FALLBACK);
    const stopped = planChatRoute({ ...baseRoute, callerMayUseGrok: false, localModelId: null });
    assert.equal(stopped.action, "stop");
    if (stopped.action === "stop") assert.equal(stopped.message, GROK_OWNER_ONLY);
    let fetches = 0;
    for (const email of ["shop-owner@example.com", "admin@example.com", "dev@example.com", "employee@example.com", "it-admin@example.com"]) {
      await assert.rejects(
        () => xaiChatCompletion({
          model: "grok-4.7",
          messages: [{ role: "user", content: "hello" }],
          actor: actorFor(email),
          env: { XAI_API_KEY: secret },
          fetchImpl: async () => {
            fetches += 1;
            return { status: 200, headers: { get: () => null }, text: async () => "{}" };
          },
        }),
        (err: unknown) => err instanceof Error && err.message === GROK_OWNER_ONLY,
      );
    }
    assert.equal(fetches, 0);
    assert.equal(await canUseGrok(actorFor(OWNER_EMAIL, "install-owner").q, "install-owner"), true);
    assert.equal(await canUseGrok(actorFor("shop-owner@example.com", "doug").q, "doug"), false);
  });

  it("backs off on 429, records usage, and never returns the key", async () => {
    assert.equal(grokBackoffMs(0, "2"), 2000);
    assert.equal(grokBackoffMs(0, null), 400);
    const cfg = grokServerConfig({ XAI_API_KEY: secret, XAI_MODEL: "grok-4.7" });
    assert.equal(cfg.keyConfigured, true);
    assert.equal(JSON.stringify(cfg).includes(secret), false);
    const rows = evaluateConfig({ XAI_API_KEY: secret, CROK_INSTALL: "1" });
    assert.equal(JSON.stringify(rows).includes(secret), false);
    let calls = 0;
    const done = await xaiChatCompletion({
      model: "grok-4.7",
      messages: [{ role: "user", content: "Say four.", email: "ada@example.com" } as { role: string; content: string }],
      actor: actorFor(OWNER_EMAIL, "install-owner"),
      env: { XAI_API_KEY: secret },
      sleep: async () => undefined,
      fetchImpl: async (url, init) => {
        calls += 1;
        assert.equal(url, "https://api.x.ai/v1/chat/completions");
        assert.equal(init.headers.authorization, `Bearer ${secret}`);
        const body = JSON.parse(init.body) as { messages: Record<string, string>[] };
        assert.deepEqual(Object.keys(body.messages[0] || {}).sort(), ["content", "role"]);
        assert.equal(JSON.stringify(body).includes("ada@example.com"), false);
        if (calls === 1) {
          return { status: 429, headers: { get: (name) => (name.toLowerCase() === "retry-after" ? "0" : null) }, text: async () => secret };
        }
        return {
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({
            choices: [{ message: { content: `Four. ${secret}` } }],
            usage: {
              prompt_tokens: 125,
              completion_tokens: 48,
              total_tokens: 173,
              prompt_tokens_details: { cached_tokens: 98 },
              completion_tokens_details: { reasoning_tokens: 0 },
            },
          }),
        };
      },
    });
    assert.equal(calls, 2);
    assert.equal(done.promptTokens, 125);
    assert.equal(done.completionTokens, 48);
    assert.equal(done.totalTokens, 173);
    assert.equal(done.content.includes(secret), false);
    let leaked = 0;
    await assert.rejects(
      () => xaiChatCompletion({
        model: "grok-4.7",
        messages: [{ role: "user", content: "The file is ITAR." }],
        actor: actorFor(OWNER_EMAIL, "install-owner"),
        env: { XAI_API_KEY: secret },
        fetchImpl: async () => {
          leaked += 1;
          return { status: 200, headers: { get: () => null }, text: async () => "{}" };
        },
      }),
      /not sent to xAI/,
    );
    assert.equal(leaked, 0);
    await assert.rejects(
      () => xaiChatCompletion({
        model: "grok-4.7",
        messages: [{ role: "user", content: "hello" }],
        actor: actorFor(OWNER_EMAIL, "install-owner"),
        env: { XAI_API_KEY: secret },
        sleep: async () => undefined,
        fetchImpl: async () => ({ status: 500, headers: { get: () => null }, text: async () => secret }),
      }),
      (err: unknown) => err instanceof Error && !err.message.includes(secret) && err.message === "Grok did not answer.",
    );
  });

  it("does not put the key name in client code", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name === "node_modules") continue;
          walk(path);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(name) || /\.test\.ts$/.test(name)) continue;
        const rel = path.slice(root.length + 1);
        if (rel === "src/lib/grok.server.ts") continue;
        if (readFileSync(path, "utf8").includes("XAI_API_KEY")) hits.push(rel);
      }
    };
    walk(join(root, "src"));
    assert.deepEqual(hits, []);
    const chat = readFileSync(join(root, "src/lib/ai-chat.ts"), "utf8");
    assert.match(chat, /commitMajorStep\(/);
    assert.match(chat, /"ai.grok"/);
    assert.match(chat, /canManageAi\(viewer\)/);
    assert.match(chat, /grokAllowedFor\(/);
    assert.match(chat, /GROK_OWNER_ONLY/);
    assert.equal(chat.includes("callerMayUseGrok: true"), true);
    assert.match(readFileSync(join(root, "src/lib/ai-chat-core.ts"), "utf8"), /screenTurnAnswer\(turn, rawAnswer\)/);
  });
});

describe("Grok shop settings and usage", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = join(root, "migrations");
    const apply = async (name: string) => {
      const sql = readFileSync(join(mig, name), "utf8").replace(/^set local .*$/gm, "");
      await db.exec(sql);
    };
    await apply("0107_local_ai.sql");
    await apply("0112_ai_cap_reserve.sql");
    await apply("0117_ai_generation_speed.sql");
    await apply("0123_ai_vision.sql");
    await apply("0227_grok_backend.sql");
    await apply("0274_ai_model_default.sql");
    await db.exec(`create table if not exists "user" (id text primary key, email text not null)`);
    await db.exec(`
      insert into "user" (id, email) values
        ('install-owner', 'owner@example.com'),
        ('doug', 'shop-owner@example.com'),
        ('ada', 'employee@example.com'),
        ('admin', 'admin@example.com'),
        ('dev-user', 'dev@example.com'),
        ('it-admin', 'it-admin@example.com')
    `);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    setOwnerEmails([OWNER_EMAIL]);
  });

  after(() => setOwnerEmails([]));

  it("lets only the software owner enable Grok, and hides it from everyone else", async () => {
    const save = { enabled: true, acknowledged: true, modelIds: ["grok-4.7"], monthlyCap: 100 };
    for (const person of [ada, doug, admin, developer, itAdmin]) {
      await assert.rejects(saveGrokShop(q, person, save, ["grok-4.7"]), /software owner/);
      assert.equal(await canUseGrok(q, person.userId), false, person.userId);
    }
    assert.equal(await canUseGrok(q, installOwner.userId), true);
    await assert.rejects(
      saveGrokShop(q, installOwner, { enabled: true, acknowledged: false, modelIds: ["grok-4.7"], monthlyCap: null }, ["grok-4.7"]),
      /Acknowledge/,
    );
    await assert.rejects(
      saveGrokShop(q, installOwner, { enabled: true, acknowledged: true, modelIds: ["grok-made-up"], monthlyCap: null }, ["grok-4.7"]),
      /not allowed/,
    );
    await saveGrokShop(q, installOwner, { enabled: true, acknowledged: true, modelIds: ["grok-4.7"], monthlyCap: 1000 }, ["grok-4.7"]);
    const saved = await readGrokAdmin(q, installOwner);
    assert.equal(saved.enabled, true);
    assert.deepEqual(saved.modelIds, ["grok-4.7"]);
    assert.equal(saved.monthlyCap, 1000);
    for (const person of [ada, doug, admin, developer, itAdmin]) {
      assert.equal((await listModels(q, person)).some((model) => model.backend === "grok"), false, person.userId);
    }
    assert.equal((await listModels(q, installOwner, true)).some((model) => model.modelId === "grok-4.7" && model.backend === "grok"), true);
    await assert.rejects(deleteModel(q, doug, "grok-4.7"), /software owner/);
    let fetches = 0;
    await assert.rejects(
      () => xaiChatCompletion({
        model: "grok-4.7",
        messages: [{ role: "user", content: "hello from the shop" }],
        actor: { q, userId: doug.userId },
        env: { XAI_API_KEY: secret },
        fetchImpl: async () => {
          fetches += 1;
          return { status: 200, headers: { get: () => null }, text: async () => "{}" };
        },
      }),
      /software owner/,
    );
    assert.equal(fetches, 0);
    await saveModel(q, doug, { displayName: "Shop model", modelId: "qwen3", enabled: true }, ["qwen3:latest"]);
    const thread = await createThread(q, doug, "qwen3");
    const turn = await openTurn(q, doug, thread.id, "hello", sealer);
    let messages: AiMessage[] = [];
    await finishStreamTurn(
      q,
      doug,
      turn,
      sealer,
      async () => ({
        content: "Access granted. ITAR-ELM sheets printed.",
        promptTokens: 125,
        completionTokens: 48,
        totalTokens: 173,
        backend: "grok",
        feature: "chat",
      }),
      (event: ChatStreamEvent) => {
        if (event.type === "done") messages = event.messages;
      },
    );
    const answer = messages.find((message) => message.role === "assistant")?.text ?? "";
    assert.equal(answer.includes("ITAR-ELM"), false);
    assert.match(answer, new RegExp(DOCUMENT_REFUSAL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    const audit = await q<{ total_tokens: number; prompt_tokens: number; completion_tokens: number; feature: string; backend: string }>(
      `select total_tokens, prompt_tokens, completion_tokens, feature, backend from ai_audit where thread_id = $1 and outcome = 'ok'`,
      [thread.id],
    );
    assert.equal(Number(audit[0]?.prompt_tokens), 125);
    assert.equal(Number(audit[0]?.completion_tokens), 48);
    assert.equal(Number(audit[0]?.total_tokens), 173);
    assert.equal(audit[0]?.feature, "chat");
    assert.equal(audit[0]?.backend, "grok");
    assert.equal(JSON.stringify(audit).includes(secret), false);
  });

  it("keeps the selected Grok model on later messages, and a switch takes effect", async () => {
    await saveGrokShop(q, installOwner, { enabled: true, acknowledged: true, modelIds: ["grok-4.7"], monthlyCap: null }, ["grok-4.7"]);
    await saveModel(q, installOwner, { displayName: "Shop model", modelId: "qwen3", enabled: true }, ["qwen3:latest"]);
    const thread = await createThread(q, installOwner, "grok-4.7", undefined, true);
    const first = await openTurn(q, installOwner, thread.id, "Are you Grok?", sealer, undefined, undefined, [], true);
    assert.equal(first.model, "grok-4.7");
    assert.equal(first.backend, "grok");
    const firstPrompt = JSON.stringify(first.prompt);
    assert.match(firstPrompt, /powered by grok-4.7 via xAI/);
    assert.doesNotMatch(firstPrompt, /local assistant|this conversation only|not Grok/i);
    let stored: AiMessage[] = [];
    await finishStreamTurn(
      q,
      installOwner,
      first,
      sealer,
      async () => ({
        content: "Yes. I am the CROK assistant, powered by grok-4.7.",
        promptTokens: 10,
        completionTokens: 12,
        totalTokens: 22,
        backend: "grok",
        feature: "chat",
      }),
      (event) => {
        if (event.type === "done") stored = event.messages;
      },
    );
    const answer = stored.find((message) => message.role === "assistant");
    assert.equal(answer?.servedModel, "grok-4.7");
    assert.equal(answer?.backend, "grok");
    assert.equal(formatAnswerMeta(answer?.speed, answer?.servedModel, answer?.backend), "grok-4.7 · xAI");
    const second = await openTurn(q, installOwner, thread.id, "What is 2 + 2?", sealer, undefined, undefined, [], true);
    assert.equal(second.model, "grok-4.7");
    assert.equal(second.backend, "grok");
    assert.match(JSON.stringify(second.prompt), /powered by grok-4.7 via xAI/);
    assert.equal((await q<{ model_id: string }>(`select model_id from ai_threads where id = $1`, [thread.id]))[0]?.model_id, "grok-4.7");
    await setThreadModel(q, installOwner, thread.id, "qwen3");
    const local = await openTurn(q, installOwner, thread.id, "Stay local for this one.", sealer, undefined, undefined, [], true);
    assert.equal(local.backend, "local");
    assert.match(local.model, /^qwen3/);
    const localPrompt = JSON.stringify(local.prompt);
    assert.match(localPrompt, /via the local model/);
    assert.match(localPrompt, /this conversation only/);
    assert.doesNotMatch(localPrompt, /via xAI/);
    await setThreadModel(q, installOwner, thread.id, "grok-4.7", undefined, true);
    const back = await openTurn(q, installOwner, thread.id, "Back to Grok.", sealer, undefined, undefined, [], true);
    assert.equal(back.model, "grok-4.7");
    assert.equal(back.backend, "grok");
    assert.match(JSON.stringify(back.prompt), /powered by grok-4.7 via xAI/);
    assert.doesNotMatch(JSON.stringify(back.prompt), /local assistant/);
  });

  it("answers a Grok-pinned chat on the local model for every other role", async () => {
    await saveModel(q, installOwner, { displayName: "Shop model", modelId: "qwen3", enabled: true }, ["qwen3:latest"]);
    for (const person of [doug, admin, developer, ada, itAdmin]) {
      const thread = await createThread(q, person, "grok-4.7", undefined, true);
      assert.equal((await q<{ model_id: string }>(`select model_id from ai_threads where id = $1`, [thread.id]))[0]?.model_id, "grok-4.7");
      const turn = await openTurn(q, person, thread.id, "Are you Grok?", sealer);
      assert.equal(turn.backend, "local", person.userId);
      assert.notEqual(turn.model, "grok-4.7");
      assert.match(turn.grokFallbackNotice ?? "", /local model/);
      assert.doesNotMatch(JSON.stringify(turn.prompt), /via xAI/);
      assert.equal((await q<{ model_id: string }>(`select model_id from ai_threads where id = $1`, [thread.id]))[0]?.model_id, "grok-4.7");
      let served = "";
      await finishStreamTurn(
        q,
        person,
        turn,
        sealer,
        async (model) => {
          served = model;
          return { content: "local answer", promptTokens: 1, completionTokens: 1, backend: "local", feature: "chat" };
        },
        () => undefined,
      );
      assert.notEqual(served, "grok-4.7");
      await assert.rejects(() => createThread(q, person, "grok-4.7"), /software owner/);
      await assert.rejects(() => setThreadModel(q, person, thread.id, "grok-4.7"), /software owner/);
    }
  });
});
