import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REVIEW_CONTEXT,
  REVIEW_DIFF_MAX,
  parseReviewReply,
  prNumberFromUrl,
  reviewComment,
  reviewConfig,
  reviewDiff,
  reviewGatewayBase,
  reviewRequestBody,
  reviewStatusBody,
  type FetchLike,
} from "./coder-review-core.ts";

const GATEWAY = "https://" + ["192", "168", "15", "31"].join(".") + ":11443/v1";

function fakeGateway(reply: { status?: number; content?: string; raw?: string; throws?: boolean }) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
    if (reply.throws) throw new Error("connect ECONNREFUSED");
    const status = reply.status ?? 200;
    const text = reply.raw ?? JSON.stringify({ choices: [{ message: { content: reply.content ?? "" } }] });
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };
  return { impl, calls };
}

describe("second review config", () => {
  it("is off until a reviewer model is set", () => {
    const cfg = reviewConfig({ OLLAMA_BASE_URL: GATEWAY }, "qwen3-coder:30b");
    assert.equal(cfg.enabled, false);
  });

  it("refuses the same model that wrote the change", () => {
    const cfg = reviewConfig({ CROK_CODER_REVIEW_MODEL: "qwen3-coder:30b", OLLAMA_BASE_URL: GATEWAY }, "ollama/qwen3-coder:30b");
    assert.equal(cfg.enabled, false);
    if (!cfg.enabled) assert.match(cfg.reason, /same model/);
  });

  it("accepts only a gateway on the local network", () => {
    assert.equal(reviewGatewayBase(GATEWAY), GATEWAY);
    assert.equal(reviewGatewayBase("https://api.example.com/v1"), "");
    assert.equal(reviewGatewayBase("https://user:pw@" + ["192", "168", "15", "31"].join(".") + "/v1"), "");
    assert.equal(reviewGatewayBase("ftp://" + ["192", "168", "15", "31"].join(".") + "/v1"), "");
    const cfg = reviewConfig({ CROK_CODER_REVIEW_MODEL: "gemma3:27b", OLLAMA_BASE_URL: "https://api.example.com/v1" }, "qwen3-coder:30b");
    assert.equal(cfg.enabled, false);
  });

  it("is advisory unless blocking is set, and never puts the token in a reason", () => {
    const env = { CROK_CODER_REVIEW_MODEL: "gemma3:27b", OLLAMA_BASE_URL: GATEWAY, OLLAMA_GATEWAY_TOKEN: "synthetic-token" };
    const cfg = reviewConfig(env, "qwen3-coder:30b");
    assert.equal(cfg.enabled, true);
    if (cfg.enabled) assert.equal(cfg.blocking, false);
    const blocking = reviewConfig({ ...env, CROK_CODER_REVIEW_BLOCKING: "1" }, "qwen3-coder:30b");
    assert.equal(blocking.enabled && blocking.blocking, true);
    const off = reviewConfig({ ...env, OLLAMA_BASE_URL: "nope" }, "x");
    assert.ok(!off.enabled && !off.reason.includes("synthetic-token"));
  });
});

describe("second review reply", () => {
  it("reads a JSON verdict with findings", () => {
    const r = parseReviewReply(
      '<think>hmm</think>```json\n{"verdict":"concerns","summary":"Missing a test.","findings":[{"severity":"minor","file":"src/a.ts","note":"No test for the empty case."}]}\n```',
      "gemma3:27b",
    );
    assert.equal(r.verdict, "concerns");
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0]!.file, "src/a.ts");
  });

  it("never passes an unreadable reply or a pass with a major finding", () => {
    assert.equal(parseReviewReply("looks fine to me", "m").verdict, "concerns");
    const r = parseReviewReply('{"verdict":"pass","findings":[{"severity":"major","note":"Drops a table."}]}', "m");
    assert.equal(r.verdict, "concerns");
    assert.equal(parseReviewReply('{"verdict":"maybe"}', "m").verdict, "concerns");
  });

  it("fails the status only in blocking mode", () => {
    const concerns = parseReviewReply('{"verdict":"concerns","summary":"Check the query."}', "m");
    assert.equal(reviewStatusBody(concerns, false).state, "success");
    assert.match(reviewStatusBody(concerns, false).description, /advisory/);
    assert.equal(reviewStatusBody(concerns, true).state, "failure");
    const pass = parseReviewReply('{"verdict":"pass","summary":"Fine."}', "m");
    assert.equal(reviewStatusBody(pass, true).state, "success");
    assert.equal(reviewStatusBody(pass, true).context, REVIEW_CONTEXT);
    assert.equal(reviewStatusBody(pass, true, "http://x").target_url, "");
  });

  it("writes a comment with the verdict and findings", () => {
    const r = parseReviewReply('{"verdict":"fail","summary":"Breaks sign-in.","findings":[{"severity":"major","file":"src/lib/auth/x.ts","note":"Skips the check."}]}', "gemma3:27b");
    const text = reviewComment(r, true);
    assert.match(text, /Verdict: \*\*fail\*\*/);
    assert.match(text, /\[major\] src\/lib\/auth\/x.ts: Skips the check./);
    assert.match(reviewComment(parseReviewReply('{"verdict":"pass"}', "m"), false), /advisory/);
  });

  it("cuts a long diff", () => {
    const body = reviewRequestBody("m", "task", "x".repeat(REVIEW_DIFF_MAX + 10));
    const user = (body.messages as { content: string }[])[1]!.content;
    assert.match(user, /diff cut at/);
    assert.ok(user.length < REVIEW_DIFF_MAX + 200);
  });

  it("reads the pull request number from its address", () => {
    assert.equal(prNumberFromUrl("https://" + ["192", "168", "15", "27"].join(".") + "/crok/CROK/pulls/145"), 145);
    assert.equal(prNumberFromUrl("https://github.com/o/r/pull/9"), 9);
    assert.equal(prNumberFromUrl("nope"), null);
  });
});

describe("second review against a fake gateway", () => {
  const cfg = { enabled: true as const, model: "gemma3:27b", blocking: false, base: GATEWAY, token: "synthetic-token" };

  it("posts to chat/completions with the reviewer model and a bearer", async () => {
    const g = fakeGateway({ content: '{"verdict":"pass","summary":"Small and tested.","findings":[]}' });
    const r = await reviewDiff(cfg, { task: "Rename a label", diff: "diff --git a/x b/x" }, g.impl);
    assert.equal(r.verdict, "pass");
    assert.equal(g.calls.length, 1);
    assert.equal(g.calls[0]!.url, `${GATEWAY}/chat/completions`);
    assert.equal(g.calls[0]!.body.model, "gemma3:27b");
    assert.equal(g.calls[0]!.headers.authorization, "Bearer synthetic-token");
    assert.ok(!JSON.stringify(r).includes("synthetic-token"));
  });

  it("turns a gateway error or no answer into concerns", async () => {
    const bad = await reviewDiff(cfg, { task: "t", diff: "d" }, fakeGateway({ status: 502 }).impl);
    assert.equal(bad.verdict, "concerns");
    assert.match(bad.summary, /502/);
    const down = await reviewDiff(cfg, { task: "t", diff: "d" }, fakeGateway({ throws: true }).impl);
    assert.equal(down.verdict, "concerns");
    const junk = await reviewDiff(cfg, { task: "t", diff: "d" }, fakeGateway({ raw: "<html>" }).impl);
    assert.equal(junk.verdict, "concerns");
  });
});
