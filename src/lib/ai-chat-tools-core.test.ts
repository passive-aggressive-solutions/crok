import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_STUDIO_LABEL,
  KNOWN_TOOL_MODELS,
  STUDIO_TOOLS,
  canChangeChatStudio,
  chatStudioOffered,
  dailyStudioCaps,
  modelMakesMedia,
  parseStudioSlash,
  pickStudioCall,
  textOnlyModels,
  toolModels,
  visionFallbackModel,
} from "./ai-chat-tools-core.ts";
import { packAnswer, unpackAnswer } from "./ai-cite.ts";
import { foldOllamaPieces, parseOllamaChatLine, type OllamaPiece } from "./ai-speed.ts";
import { modelSeesImages, modelSeesVideo } from "./ai-vision-check.ts";

const here = import.meta.dirname;
const read = (...parts: string[]) => readFileSync(join(here, ...parts), "utf8");
const JOB = "4f5c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";

describe("chat makes Studio pictures and video", () => {
  it("keeps a server list of tool-capable models that env can replace", () => {
    assert.deepEqual(toolModels({}), [...KNOWN_TOOL_MODELS]);
    assert.ok(KNOWN_TOOL_MODELS.includes("qwen4:35b-a3b"));
    assert.deepEqual(toolModels({ CROK_CHAT_STUDIO_MODELS: "a-model, b:7b ,bad id" }), ["a-model", "b:7b"]);
    assert.equal(modelMakesMedia("qwen4-code:latest", toolModels({})), true);
    assert.equal(modelMakesMedia("qwen3-vl:30b-a3b-instruct", toolModels({})), false);
    assert.equal(CHAT_STUDIO_LABEL, "Let chat make images and video (experimental)");
  });

  it("offers the tools only on a local, uncited, unrestricted turn with the switch on", () => {
    const base = { enabled: true, backend: "local" as const, restricted: false, citations: 0, demo: false, settled: false, modelId: "qwen4:35b-a3b", models: KNOWN_TOOL_MODELS };
    assert.equal(chatStudioOffered(base), true);
    assert.equal(chatStudioOffered({ ...base, enabled: false }), false);
    assert.equal(chatStudioOffered({ ...base, backend: "cloud" }), false);
    assert.equal(chatStudioOffered({ ...base, restricted: true }), false);
    assert.equal(chatStudioOffered({ ...base, citations: 2 }), false);
    assert.equal(chatStudioOffered({ ...base, demo: true }), false);
    assert.equal(chatStudioOffered({ ...base, settled: true }), false);
    assert.equal(chatStudioOffered({ ...base, modelId: "qwen3-vl:30b-a3b-instruct" }), false);
  });

  it("lets only the business owner or the software owner change the switch", () => {
    assert.equal(canChangeChatStudio({ role: "owner", isOwner: false }), true);
    assert.equal(canChangeChatStudio({ role: "developer", isOwner: true }), true);
    assert.equal(canChangeChatStudio({ role: "admin", isOwner: false }), false);
    assert.equal(canChangeChatStudio({ role: "developer", isOwner: false }), false);
    assert.equal(canChangeChatStudio({ role: "user", isOwner: false }), false);
  });

  it("turns a tool call into a Studio request from the allowlist", () => {
    const image = pickStudioCall([{ name: "generate_image", arguments: { prompt: "  a girl holding a   pretty flower ", model: "nope" } }]);
    assert.deepEqual(image, { ok: true, input: { kind: "image", modelId: "z-image", prompt: "a girl holding a pretty flower", width: 1024, height: 1024 } });
    const ming = pickStudioCall([{ name: "generate_image", arguments: { prompt: "logo", model: "ming" } }]);
    assert.equal(ming?.ok && ming.input.modelId, "ming");
    const video = pickStudioCall([{ name: "generate_video", arguments: { prompt: "a pump", model: "wan-14b", size: "1280x704", seconds: 5, use_attached_image: true } }], "iVBOR");
    assert.deepEqual(video, { ok: true, input: { kind: "video", modelId: "wan-14b", prompt: "a pump", width: 1280, height: 704, seconds: 5, imageBase64: "iVBOR" } });
    const native = pickStudioCall([{ name: "generate_video", arguments: { prompt: "a pump", seconds: 9 } }]);
    assert.deepEqual(native, { ok: true, input: { kind: "video", modelId: "wan-5b", prompt: "a pump", width: 1280, height: 704, seconds: 3 } });
    assert.deepEqual(pickStudioCall([{ name: "generate_video", arguments: { prompt: "x", use_attached_image: true } }], null), {
      ok: false,
      message: "There is no picture on this message to start the video from.",
    });
    assert.equal(pickStudioCall([{ name: "generate_image", arguments: {} }])?.ok, false);
    assert.equal(pickStudioCall([{ name: "search_web", arguments: { q: "x" } }]), null);
    const names = STUDIO_TOOLS.map((tool) => tool.function.name);
    assert.deepEqual(names, ["generate_image", "generate_video"]);
    assert.deepEqual(STUDIO_TOOLS[0].function.parameters.properties.model.enum, ["z-image", "ming"]);
  });

  it("reads /image and /video shortcuts", () => {
    assert.deepEqual(parseStudioSlash("/image a red pump"), { kind: "image", prompt: "a red pump" });
    assert.deepEqual(parseStudioSlash("  /Video a pump spinning\nslowly"), { kind: "video", prompt: "a pump spinning slowly" });
    assert.deepEqual(parseStudioSlash("/picture"), { kind: "image", prompt: "" });
    assert.equal(parseStudioSlash("make an /image"), null);
    assert.equal(parseStudioSlash("/imagery is nice"), null);
  });

  it("reads env limits and the vision fallback", () => {
    assert.deepEqual(dailyStudioCaps({}), { image: 30, video: 6 });
    assert.deepEqual(dailyStudioCaps({ CROK_CHAT_STUDIO_DAILY_IMAGES: "5", CROK_CHAT_STUDIO_DAILY_VIDEOS: "x" }), { image: 5, video: 6 });
    assert.equal(visionFallbackModel({}), "qwen4-vision");
    assert.equal(visionFallbackModel({ CROK_AI_VISION_FALLBACK: "off" }), null);
    assert.equal(visionFallbackModel({ CROK_AI_VISION_FALLBACK: "qwen3-vl:30b-a3b-instruct" }), "qwen3-vl:30b-a3b-instruct");
    assert.deepEqual(textOnlyModels({}), []);
    assert.deepEqual(textOnlyModels({ CROK_AI_TEXT_ONLY_MODELS: "qwen4-code" }), ["qwen4-code"]);
  });

  it("labels reading pictures from the real capability list", () => {
    // qwen4:35b-a3b on Ollama reports vision (it has a projector), so it reads pictures.
    assert.equal(modelSeesImages("qwen4:35b-a3b", ["completion", "vision", "tools", "thinking"]), true);
    assert.equal(modelSeesImages("qwen4-code:latest", ["completion"]), false);
    assert.equal(modelSeesVideo("qwen4-vision:latest", ["completion", "vision", "video"]), true);
    // A host that claims vision without a projector can be overridden on the server.
    assert.equal(modelSeesImages("qwen4:35b-a3b", ["vision"], ["qwen4:35b-a3b"]), false);
    assert.equal(modelSeesVideo("qwen4-vision:latest", ["video"], ["qwen4-vision"]), false);
  });

  it("stores the job ids inside the sealed answer", () => {
    const packed = packAnswer("Making your picture: a pump", [], { modelId: "qwen4:35b-a3b", backend: "local" }, [
      { jobId: JOB, kind: "image" },
      { jobId: "not-a-uuid", kind: "image" },
    ]);
    const open = unpackAnswer(packed);
    assert.equal(open.text, "Making your picture: a pump");
    assert.deepEqual(open.studio, [{ jobId: JOB, kind: "image" }]);
    assert.deepEqual(unpackAnswer("plain").studio, []);
    assert.equal(packAnswer("plain", [], null, []), "plain");
    assert.deepEqual(unpackAnswer(packAnswer("x", [], null, [{ jobId: JOB, kind: "video" }])).studio, [{ jobId: JOB, kind: "video" }]);
  });

  it("reads tool_calls from an Ollama stream", () => {
    const line = JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "generate_image", arguments: { prompt: "a flower" } } }] }, done: false });
    const piece = parseOllamaChatLine(line) as OllamaPiece;
    assert.deepEqual(piece.toolCalls, [{ name: "generate_image", arguments: { prompt: "a flower" } }]);
    const asString = parseOllamaChatLine(JSON.stringify({ message: { tool_calls: [{ function: { name: "generate_video", arguments: "{\"prompt\":\"p\"}" } }] }, done: false }));
    assert.deepEqual(asString?.toolCalls, [{ name: "generate_video", arguments: { prompt: "p" } }]);
    const done = parseOllamaChatLine(JSON.stringify({ message: { content: "" }, done: true, eval_count: 3 })) as OllamaPiece;
    const fold = foldOllamaPieces([piece, done]);
    assert.deepEqual(fold.toolCalls, [{ name: "generate_image", arguments: { prompt: "a flower" } }]);
    assert.equal("toolCalls" in foldOllamaPieces([done]), false);
  });

  it("stays local-only: Studio tools never ride a Grok call", () => {
    const chat = read("ai-chat.ts");
    // Tools are attached only inside localChat's own request body.
    const toolUses = [...chat.matchAll(/STUDIO_TOOLS/g)].length;
    assert.equal(toolUses, 2, "imported once, used once");
    const localChat = chat.slice(chat.indexOf("async function localChat("), chat.indexOf("function plainTurns("));
    assert.match(localChat, /body\.tools = STUDIO_TOOLS/);
    const grokCall = chat.slice(chat.indexOf("callGrok:"), chat.indexOf("callLocal:"));
    assert.doesNotMatch(grokCall, /tools|plan|studio/i);
    const fallback = chat.slice(chat.indexOf("callLocal:"), chat.indexOf("if (result.backend === \"local\" && localDone)"));
    assert.doesNotMatch(fallback, /plan/);
    assert.match(chat, /turn\.backend === "local" \? plan : null/);
    assert.doesNotMatch(read("grok.server.ts"), /STUDIO_TOOLS|generate_image|ai-chat-tools-core/);
    assert.doesNotMatch(read("ai-chat-tools-core.ts"), /grok|xai/i);
    assert.doesNotMatch(read("..", "components", "chat-studio-card.tsx"), /grok|xai/i);
    assert.doesNotMatch(read("ai-studio.ts"), /grok|xai/i);
  });

  it("adds one company switch, off by default", () => {
    const up = read("..", "..", "migrations", "0276_ai_chat_studio.sql");
    assert.match(up, /alter table ai_caps add column if not exists chat_studio boolean not null default false/);
    assert.match(read("..", "..", "migrations", "down", "0276_ai_chat_studio.sql"), /drop column if exists chat_studio/);
    const desk = read("..", "components", "local-ai-desk.tsx");
    assert.match(desk, /CHAT_STUDIO_LABEL/);
    assert.match(desk, /Experimental/);
    assert.match(desk, /MAKES_MEDIA_LABEL/);
    assert.match(desk, /Reads images/);
    assert.match(desk, /ChatStudioCards/);
  });
});
