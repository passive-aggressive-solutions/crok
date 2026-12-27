import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  averageTokensPerSecond,
  AI_TIMEOUT_MESSAGE,
  foldOllamaPieces,
  formatAnswerMeta,
  formatPromptNote,
  formatSpeedLine,
  generationSpeed,
  gpuImageWaitSeconds,
  gpuStatusText,
  liveSpeed,
  modelWaitKind,
  tickGpuStatus,
  visibleGpuError,
  parseAiStreamLine,
  parseOllamaChatLine,
  promptFigures,
  pushOllamaNdjson,
  readCount,
  speedFromCounts,
  takeAiStreamEvents,
  usageFromOllama,
} from "./ai-speed.ts";

describe("generation speed from Ollama counts", () => {
  it("formats eval_count and eval_duration as tok/s, tokens, and seconds", () => {
    const usage = usageFromOllama({
      prompt_eval_count: 26,
      prompt_eval_duration: 300_000_000,
      eval_count: 512,
      eval_duration: 12_100_000_000,
    });
    const speed = generationSpeed(usage);
    assert.ok(speed);
    assert.equal(formatSpeedLine(speed), "42.3 tok/s · 512 tokens · 12.1 s");
    assert.equal(formatAnswerMeta(speed, "qwen3:latest", "local"), "42.3 tok/s · 512 tokens · 12.1 s · qwen3:latest · local");
    assert.equal(formatAnswerMeta(null, "grok-4.7", "grok"), "grok-4.7 · xAI");
    assert.equal(formatAnswerMeta(null, null, null), null);
    assert.equal(formatPromptNote(promptFigures(usage)), "Prompt 26 tokens · 0.3 s");
  });

  it("does not invent a rate when the server omitted the duration", () => {
    assert.equal(generationSpeed(usageFromOllama({ eval_count: 512, message: { content: "hi" } })), null);
    assert.equal(generationSpeed(usageFromOllama({ eval_count: 10, eval_duration: 0 })), null);
    assert.equal(speedFromCounts(null, 1_000_000_000), null);
    assert.equal(usageFromOllama(null).completionTokens, null);
  });

  it("reads integer counts from numbers, digit strings, and bigint", () => {
    assert.equal(readCount(512), 512);
    assert.equal(readCount("12100000000"), 12_100_000_000);
    assert.equal(readCount(12n), 12);
    assert.equal(readCount(-1), null);
    assert.equal(readCount("12.1"), null);
    assert.equal(readCount("nope"), null);
  });

  it("averages by total tokens over total time", () => {
    const tokens = 100 + 100;
    const ns = 2_000_000_000 + 8_000_000_000;
    assert.equal(averageTokensPerSecond(tokens, ns)?.toFixed(1), "20.0");
    assert.notEqual(averageTokensPerSecond(tokens, ns)?.toFixed(1), "31.3");
  });

  it("a live estimate is separate and only exists while text is arriving", () => {
    assert.equal(liveSpeed(0, 5_000), null);
    assert.equal(liveSpeed(40, 100), null);
    const live = liveSpeed(40, 1_000);
    assert.ok(live);
    assert.equal(formatSpeedLine(live), "7.0 tok/s · 7 tokens · 1.0 s");
    const measured = liveSpeed(580, 10_000);
    assert.ok(measured);
    assert.equal(formatSpeedLine(measured), "10.0 tok/s · 100 tokens · 10.0 s");
    assert.equal((14.5 / measured.tokensPerSecond).toFixed(2), "1.45");
    const server = generationSpeed(usageFromOllama({ eval_count: 512, eval_duration: 12_100_000_000 }));
    assert.equal(formatSpeedLine(server!), "42.3 tok/s · 512 tokens · 12.1 s");
  });

  it("folds a split NDJSON stream and keeps the final server counts", () => {
    const body =
      [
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
    const cut = body.indexOf("there");
    const first = pushOllamaNdjson("", body.slice(0, cut));
    const second = pushOllamaNdjson(first.rest, body.slice(cut));
    const folded = foldOllamaPieces([...first.pieces, ...second.pieces]);
    assert.equal(second.rest, "");
    assert.equal(folded.content, "Hi there");
    assert.equal(folded.sawDone, true);
    assert.equal(formatSpeedLine(generationSpeed(folded)!), "42.3 tok/s · 512 tokens · 12.1 s");
    assert.equal(folded.promptTokens, 26);
  });

  it("accepts one JSON object with no trailing newline, and surfaces an Ollama error", () => {
    const one = parseOllamaChatLine(
      JSON.stringify({ message: { content: "All" }, done: true, eval_count: 4, eval_duration: 1_000_000_000 }),
    );
    assert.equal(one?.delta, "All");
    assert.equal(one?.done, true);
    assert.equal(generationSpeed(one!.usage!)?.tokensPerSecond, 4);
    const err = parseOllamaChatLine(JSON.stringify({ error: "model missing" }));
    assert.throws(() => foldOllamaPieces([err!]), /model missing/);
  });

  it("reads chat stream events without treating a partial line as done", () => {
    const raw = `${JSON.stringify({ type: "delta", text: "Hi" })}\n${JSON.stringify({ type: "done", messages: [{ role: "assistant" }] })}`;
    const cut = raw.indexOf("done");
    const first = takeAiStreamEvents("", raw.slice(0, cut));
    assert.deepEqual(first.events, [{ type: "delta", text: "Hi" }]);
    const second = takeAiStreamEvents(first.rest, raw.slice(cut));
    const done = second.events[0] ?? parseAiStreamLine(second.rest);
    assert.equal(done?.type, "done");
    assert.equal(parseAiStreamLine(JSON.stringify({ type: "error", message: "busy" }))?.type, "error");
    assert.equal(parseAiStreamLine("not json"), null);
    const wait = "GPU busy making an image, about 17 s";
    assert.deepEqual(parseAiStreamLine(JSON.stringify({ type: "status", message: wait })), { type: "status", message: wait });
    assert.equal(gpuImageWaitSeconds(wait), 17);
    assert.equal(gpuImageWaitSeconds("GPU busy with image, 0:04 elapsed, about 13 s left"), 13);
    assert.equal(gpuImageWaitSeconds("GPU busy with chat (shop-model:latest), 1:05 elapsed"), null);
    assert.equal(gpuImageWaitSeconds("The model did not answer."), null);
    assert.equal(modelWaitKind(wait), "image");
    assert.equal(modelWaitKind("loading model"), "loading");
    assert.equal(modelWaitKind("Loading shop-model:latest... (2:05)"), "loading");
    assert.equal(modelWaitKind("Waiting for GPU..."), "gpu");
    assert.equal(modelWaitKind("GPU busy with vision, 0:40 elapsed"), "gpu");
    assert.equal(modelWaitKind("The model did not finish loading."), "stop");
    assert.equal(gpuStatusText("GPU busy"), "GPU busy");
    assert.equal(gpuStatusText("GPU busy making an image, about 30 s"), "GPU busy making an image, about 30 s");
    assert.equal(tickGpuStatus("Loading shop-model:latest... (2:05)", 3), "Loading shop-model:latest... (2:08)");
    assert.equal(tickGpuStatus("GPU busy with image, 0:04 elapsed, about 13 s left", 2), "GPU busy with image, 0:06 elapsed, about 11 s left");
    assert.equal(tickGpuStatus("GPU busy with vision, 0:40 elapsed", 1), "GPU busy with vision, 0:41 elapsed");
    assert.equal(tickGpuStatus("GPU busy with image, about 2 s left", 2), "GPU busy with image");
    const studio = "GPU busy with studio, 0:40 elapsed, about 90 s left, you are 1 in line";
    assert.equal(modelWaitKind(studio), "gpu");
    assert.equal(gpuStatusText(studio), studio);
    assert.equal(tickGpuStatus(studio, 2), "GPU busy with studio, 0:42 elapsed, about 88 s left, you are 1 in line");
    assert.equal(gpuStatusText("GPU busy, you are 2 in line"), "GPU busy, you are 2 in line");
    assert.equal(modelWaitKind("you are 1 in line"), "stop");
    const render = "Waiting for the GPU (video render running), 1:20 elapsed, about 90 s left";
    assert.equal(modelWaitKind(render), "gpu");
    assert.equal(gpuStatusText(render), render);
    assert.equal(tickGpuStatus(render, 2), "Waiting for the GPU (video render running), 1:22 elapsed, about 88 s left");
    assert.equal(visibleGpuError(AI_TIMEOUT_MESSAGE), AI_TIMEOUT_MESSAGE);
    assert.equal(visibleGpuError("That message is already running."), "That message is already running.");
    assert.equal(visibleGpuError("Loading shop-model:latest... (0:12)"), "Loading shop-model:latest... (0:12)");
    const progress = parseOllamaChatLine(JSON.stringify({ status: "loading model", message: "Loading shop-model:latest... (0:12)" }));
    assert.equal(progress?.status, "Loading shop-model:latest... (0:12)");
    assert.equal(progress?.delta, "");
    assert.equal(foldOllamaPieces([progress!]).content, "");
    assert.equal(visibleGpuError("loading model"), "loading model");
    assert.equal(visibleGpuError("A model is loading on the GPU. Try again shortly."), "A model is loading on the GPU. Try again shortly.");
    assert.equal(visibleGpuError("Could not unload llama-swap to free the GPU: busy"), "Could not unload llama-swap to free the GPU: busy");
    assert.equal(visibleGpuError("The model did not finish loading."), "The model did not finish loading.");
    assert.equal(visibleGpuError("llama-swap is not answering"), "llama-swap is not answering");
    assert.equal(visibleGpuError("model missing"), null);
  });
});
