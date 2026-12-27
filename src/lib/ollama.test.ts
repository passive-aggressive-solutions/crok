import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createAiLimiter } from "./ai-limit.ts";
import { formatSpeedLine, generationSpeed } from "./ai-speed.ts";
import { gatewayAllowlist, modelCatalogFromTags, modelKindFromTag, ollamaBaseUrl, ollamaChatStream, ollamaModelCatalog, ollamaRequest } from "./ollama.ts";

describe("ollama client", () => {
  it("uses OLLAMA_URL, then LOCAL_AI_URL", () => {
    assert.equal(ollamaBaseUrl({ OLLAMA_URL: "http://gpu:11434/" }), "http://gpu:11434");
    assert.equal(ollamaBaseUrl({ LOCAL_AI_URL: "http://127.0.0.1:11434" }), "http://127.0.0.1:11434");
    assert.equal(ollamaBaseUrl({}), null);
  });
  it("sets keep_alive and refuses a path that is not chat, generate, or embed", async () => {
    const seen: { url?: string; body?: string } = {};
    const limiter = createAiLimiter({ maxConcurrent: 1, maxQueue: 2, timeoutMs: 5_000 });
    const data = await ollamaRequest("/api/generate", { model: "qwen", prompt: "hi", keep_alive: -1 }, {
      env: { OLLAMA_URL: "http://ollama.local", CROK_AI_KEEP_ALIVE: "10m" },
      limiter,
      fetchImpl: async (url, init) => {
        seen.url = url;
        seen.body = String(init?.body ?? "");
        return new Response(JSON.stringify({ response: "ok" }), { status: 200 });
      },
    });
    assert.equal(seen.url, "http://ollama.local/api/generate");
    const body = JSON.parse(seen.body!) as { keep_alive: string; prompt: string };
    assert.equal(body.keep_alive, "10m");
    assert.equal(body.prompt, "hi");
    assert.deepEqual(data, { response: "ok" });
    await assert.rejects(ollamaRequest("/api/delete", {}, { env: { OLLAMA_URL: "http://ollama.local" }, limiter }), /not allowed/);
  });
  it("sends the gateway bearer token when LOCAL_AI_GATEWAY_TOKEN is set", async () => {
    const seen: { authorization?: string } = {};
    const limiter = createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 5_000 });
    await ollamaRequest("/api/chat", { model: "m", messages: [] }, {
      env: { OLLAMA_URL: "http://gpu.local", LOCAL_AI_GATEWAY_TOKEN: "gate-secret" },
      limiter,
      fetchImpl: async (_url, init) => {
        seen.authorization = new Headers(init?.headers).get("authorization") ?? "";
        return new Response(JSON.stringify({ message: { content: "ok" } }), { status: 200 });
      },
    });
    assert.equal(seen.authorization, "Bearer gate-secret");
    const list = await gatewayAllowlist({
      env: { OLLAMA_URL: "http://gpu.local", LOCAL_AI_GATEWAY_TOKEN: "gate-secret" },
      fetchImpl: async (url, init) => {
        assert.equal(url, "http://gpu.local/allowlist");
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer gate-secret");
        return new Response(JSON.stringify({ models: ["qwen3:latest"] }), { status: 200 });
      },
    });
    assert.deepEqual(list, ["qwen3:latest"]);
  });
  it("reads embedding vs completion from Ollama tags and ignores a failed tags call", async () => {
    const tags = {
      models: [
        { name: "bge-m3", capabilities: ["embedding"], details: { family: "bert", families: ["bert"] } },
        { name: "my-embedder:latest", details: { capabilities: ["completion"], family: "qwen3" } },
        { model: "nomic-embed-text", details: { families: ["nomic-embed"] } },
      ],
    };
    assert.deepEqual(modelKindFromTag(tags.models[0]), { families: ["bert"], capabilities: ["embedding"] });
    assert.deepEqual(modelCatalogFromTags(tags), {
      "bge-m3:latest": { families: ["bert"], capabilities: ["embedding"] },
      "my-embedder:latest": { families: ["qwen3"], capabilities: ["completion"] },
      "nomic-embed-text:latest": { families: ["nomic-embed"], capabilities: [] },
    });
    const shown: string[] = [];
    const catalog = await ollamaModelCatalog({
      env: { OLLAMA_URL: "http://gpu.local", LOCAL_AI_GATEWAY_TOKEN: "gate-secret" },
      fetchImpl: async (url, init) => {
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer gate-secret");
        if (url === "http://gpu.local/api/show") {
          shown.push(String(JSON.parse(String(init?.body)).model));
          return new Response(JSON.stringify({ capabilities: ["completion", "vision", "tools"] }), { status: 200 });
        }
        assert.equal(url, "http://gpu.local/api/tags");
        return new Response(JSON.stringify(tags), { status: 200 });
      },
    });
    assert.equal(catalog["bge-m3:latest"]?.capabilities?.[0], "embedding");
    // A tag row with no capabilities is asked once on /api/show, so a projector model is not judged by name.
    assert.deepEqual(shown, ["nomic-embed-text:latest"]);
    assert.deepEqual(catalog["nomic-embed-text:latest"]?.capabilities, ["completion", "vision", "tools"]);
    const empty = await ollamaModelCatalog({
      env: { OLLAMA_URL: "http://gpu.local" },
      fetchImpl: async () => new Response("no", { status: 500 }),
    });
    assert.deepEqual(empty, {});
    assert.deepEqual(await ollamaModelCatalog({ env: {} }), {});
  });
  it("streams chat deltas and returns Ollama's final eval counts", async () => {
    const lines = [
      JSON.stringify({ message: { role: "assistant", content: "Hi" }, done: false }),
      JSON.stringify({ message: { role: "assistant", content: " there" }, done: false }),
      JSON.stringify({
        message: { content: "" },
        done: true,
        eval_count: 512,
        eval_duration: 12_100_000_000,
        prompt_eval_count: 26,
        prompt_eval_duration: 300_000_000,
      }),
    ].join("\n") + "\n";
    const cut = Math.floor(lines.length / 2);
    const encoder = new TextEncoder();
    const chunks = [encoder.encode(lines.slice(0, cut)), encoder.encode(lines.slice(cut))];
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i >= chunks.length) controller.close();
        else controller.enqueue(chunks[i++]!);
      },
    });
    const limiter = createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 5_000 });
    const deltas: string[] = [];
    const done = await ollamaChatStream("/api/chat", { model: "qwen", messages: [{ role: "user", content: "secret prompt" }] }, (delta) => deltas.push(delta), {
      env: { OLLAMA_URL: "http://ollama.local", CROK_AI_KEEP_ALIVE: "10m" },
      limiter,
      fetchImpl: async (url, init) => {
        const payload = JSON.parse(String(init?.body)) as { stream?: boolean; keep_alive?: string; messages?: unknown };
        assert.equal(url, "http://ollama.local/api/chat");
        assert.equal(payload.stream, true);
        assert.equal(payload.keep_alive, "10m");
        return new Response(body, { status: 200 });
      },
    });
    assert.deepEqual(deltas, ["Hi", " there"]);
    assert.equal(done.content, "Hi there");
    assert.equal(formatSpeedLine(generationSpeed(done)!), "42.3 tok/s · 512 tokens · 12.1 s");
    assert.equal(done.promptTokens, 26);
    await assert.rejects(
      ollamaChatStream("/api/chat", { model: "qwen", messages: [] }, () => {}, {
        env: { OLLAMA_URL: "http://ollama.local" },
        limiter: createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 5_000 }),
        fetchImpl: async () => new Response(JSON.stringify({ error: "model missing" }), { status: 500 }),
      }),
      /model missing/,
    );
  });
  it("turns a raw image-wait 429 and a timeout during a drawing into the GPU busy notice", async () => {
    const env = { OLLAMA_URL: "http://gpu.local" };
    const notice = "GPU busy making an image, about 17 s";
    const limiter = createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 5_000 });
    await assert.rejects(
      ollamaRequest("/api/chat", { model: "m", messages: [] }, {
        env,
        limiter,
        fetchImpl: async (url) => {
          if (String(url).endsWith("/gpu")) {
            return new Response(JSON.stringify({ busy: true, message: notice }), { status: 200 });
          }
          return new Response("not json", { status: 429 });
        },
      }),
      /GPU busy making an image, about 17 s/,
    );
    await assert.rejects(
      ollamaChatStream("/api/chat", { model: "m", messages: [] }, () => {}, {
        env,
        limiter: createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 5_000 }),
        fetchImpl: async () => new Response(JSON.stringify({ error: notice, retry_after: 17, waiting: true }), { status: 429 }),
      }),
      /GPU busy making an image, about 17 s/,
    );
    let chats = 0;
    await assert.rejects(
      ollamaRequest("/api/chat", { model: "m", messages: [] }, {
        env,
        limiter: createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 20 }),
        fetchImpl: async (url, init) => {
          if (String(url).endsWith("/api/chat")) chats += 1;
          await new Promise((resolve) => setTimeout(resolve, 40));
          if (init?.signal?.aborted) throw new Error("aborted");
          throw new Error("expected the queue timer to abort");
        },
      }),
      /The model took too long and the request stopped/,
    );
    assert.equal(chats, 1);
    const statuses: string[] = [];
    const streamed = await ollamaChatStream(
      "/api/chat",
      { model: "m", messages: [] },
      () => {},
      {
        env,
        limiter: createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 5_000 }),
        onStatus: (message) => statuses.push(message),
        fetchImpl: async () =>
          new Response(
            `${JSON.stringify({ status: "loading model", message: "Loading shop-model:latest... (0:02)" })}\n${JSON.stringify({ message: { content: "ok" }, done: true, eval_count: 1, eval_duration: 1_000_000_000 })}\n`,
            { status: 200 },
          ),
      },
    );
    assert.deepEqual(statuses, ["Loading shop-model:latest... (0:02)"]);
    assert.equal(streamed.content, "ok");
  });
});
