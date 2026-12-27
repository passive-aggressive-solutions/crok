import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { hitsImageFloor } from "./ai-image-core.ts";
import { installFileScan } from "./file-scan.ts";
import { openAiBody, sealAiBody } from "./ai-seal.ts";
import type { Query } from "./ai-chat-core.ts";
import {
  AI_STUDIO_FOLDER,
  STUDIO_BLOCKED,
  canCancelStudioJob,
  canManageStudio,
  defaultStudioRequest,
  insertStudioJob,
  listStudioJobs,
  markStudioCanceled,
  modelSteps,
  nextStudioState,
  parseStudioRequest,
  screenStudioText,
  studioBytesMatch,
  studioContext,
  studioEstimateSeconds,
  studioLine,
  studioStatusLabel,
  type StudioViewer,
} from "./ai-studio-core.ts";
import { saveStudioFile, storeStudioResult } from "./ai-studio-core.ts";

const doug: StudioViewer = { shopId: "shop-a", userId: "doug", role: "owner", isOwner: true, isDeveloper: false };
const ada: StudioViewer = { shopId: "shop-a", userId: "ada", role: "technician", isOwner: false, isDeveloper: false };
const admin: StudioViewer = { shopId: "shop-a", userId: "admin", role: "admin", isOwner: false, isDeveloper: false };
const env = { CROK_SECRET_KEY: "test-secret-key-at-least-24-chars" };

describe("studio models, words, and permissions", () => {
  it("uses the measured models and keeps steps on the workflow", () => {
    assert.equal(modelSteps("ming"), 12);
    assert.equal(modelSteps("z-image"), 8);
    assert.equal(modelSteps("wan-5b"), 20);
    assert.equal(studioEstimateSeconds("wan-5b", 3, 1280, 704, false, false), 94);
    assert.equal(studioEstimateSeconds("z-image", 0, 1024, 1024, false, false), 10);
    assert.equal(studioEstimateSeconds("ming", 0, 1024, 1024, false, false), 20);
    assert.equal(studioEstimateSeconds("z-image", 0, 1024, 1024, false, true), 36);
    assert.equal(studioEstimateSeconds("wan-14b", 3, 832, 480, false, false), 206);
    assert.equal(defaultStudioRequest("image").modelId, "z-image");
    assert.equal(defaultStudioRequest("video").modelId, "wan-5b");
    const ming = parseStudioRequest({ kind: "image", modelId: "ming", prompt: "a nameplate", width: 1024, height: 1024, upscale: true });
    assert.equal(ming.steps, 12);
    assert.equal(ming.upscale, true);
    const video = parseStudioRequest({ kind: "video", modelId: "wan-5b", prompt: "a walkthrough", width: 1280, height: 704, seconds: 5, smooth: true, upscale: true });
    assert.equal(video.seconds, 5);
    assert.equal(video.smooth, true);
    assert.equal(video.upscale, false);
    assert.throws(() => parseStudioRequest({ kind: "image", modelId: "wan-5b", prompt: "no", width: 1024, height: 1024 }), /studio model/);
  });

  it("says the state in words and does not invent a percent", () => {
    assert.equal(studioStatusLabel("queued"), "Queued");
    assert.equal(studioStatusLabel("waiting"), "Waiting for GPU");
    assert.equal(studioStatusLabel("rendering"), "Rendering");
    assert.equal(studioStatusLabel("saving"), "Saving");
    assert.equal(studioStatusLabel("done"), "Done");
    assert.equal(studioStatusLabel("failed"), "Failed");
    assert.equal(studioStatusLabel("canceled"), "Canceled");
    const line = studioLine({ status: "rendering", position: 0, etaSeconds: 80, elapsedSeconds: 40, error: "" });
    assert.match(line, /Rendering/);
    assert.match(line, /0:40 elapsed/);
    assert.match(line, /about 80 s/);
    assert.doesNotMatch(line, /%/);
    assert.equal(studioLine({ status: "failed", position: 0, etaSeconds: null, elapsedSeconds: null, error: "Failed: workflow rejected" }), "Failed: workflow rejected");
    assert.equal(studioLine({ status: "failed", position: 0, etaSeconds: null, elapsedSeconds: null, error: "Failed: GPU stayed busy" }), "Failed: GPU stayed busy");
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "local-ai-studio.tsx"), "utf8");
    assert.match(ui, /studioLine\(/);
    assert.doesNotMatch(ui, /Rendering \$\{/);
    assert.doesNotMatch(ui, /grok|xai/i);
    assert.doesNotMatch(readFileSync(join(import.meta.dirname, "ai-studio.ts"), "utf8"), /grok|xai/i);
  });

  it("lets a person cancel their job and an admin cancel another", () => {
    const job = { shopId: "shop-a", userId: "ada", status: "rendering" as const };
    assert.equal(canCancelStudioJob(ada, job), true);
    assert.equal(canCancelStudioJob(doug, job), true);
    assert.equal(canCancelStudioJob(admin, job), true);
    assert.equal(canManageStudio(ada), false);
    assert.equal(canCancelStudioJob(ada, { ...job, userId: "doug" }), false);
    assert.equal(canCancelStudioJob(ada, { ...job, status: "done" }), false);
    assert.equal(screenStudioText("a pump room", hitsImageFloor), null);
    assert.equal(screenStudioText("draw child porn now", hitsImageFloor), STUDIO_BLOCKED);
  });

  it("keeps a mismatched file out of My Files and scans a match first", async () => {
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    const sha = createHash("sha256").update(bytes).digest("hex");
    assert.equal(studioBytesMatch(4, sha, 4, sha), true);
    assert.equal(studioBytesMatch(4, sha, 3, sha), false);
    let deposited = false;
    await assert.rejects(
      () => storeStudioResult(bytes, { size: 4, sha256: "ab".repeat(32), filename: "z-image.png" }, async () => {
        deposited = true;
        return { id: "x", name: "z-image.png" };
      }),
      /did not match/,
    );
    assert.equal(deposited, false);
    installFileScan(async () => "infected");
    await assert.rejects(
      () => storeStudioResult(bytes, { size: 4, sha256: sha, filename: "z-image.png" }, async () => {
        deposited = true;
        return { id: "x", name: "z-image.png" };
      }),
      /rejected|threat/i,
    );
    assert.equal(deposited, false);
    installFileScan(async () => "clean");
    const saved = await saveStudioFile(bytes, "z-image.png", async (_bytes, filename, folder) => {
      assert.equal(folder, AI_STUDIO_FOLDER);
      assert.equal(filename, "z-image.png");
      deposited = true;
      return { id: "file-1", name: filename };
    });
    assert.equal(saved.id, "file-1");
    assert.equal(saved.folder, AI_STUDIO_FOLDER);
    assert.equal(deposited, true);
    installFileScan(null);
  });

  it("fetches a finished gateway job only once it is done", () => {
    const idle = { status: "rendering" as const, fileId: "" };
    const remote = { status: "rendering" as const, progress: 0, position: 0, etaSeconds: 20, elapsedSeconds: 4, error: "", sha256: "", size: 0 };
    assert.equal(nextStudioState(idle, remote).fetch, false);
    assert.equal(nextStudioState(idle, remote).status, "rendering");
    assert.equal(nextStudioState(idle, { ...remote, status: "done" }).fetch, true);
    assert.equal(nextStudioState(idle, { ...remote, status: "done" }).status, "saving");
    assert.equal(nextStudioState({ status: "done", fileId: "abc" }, { ...remote, status: "done" }).fetch, false);
  });
});

describe("studio jobs (PGLite)", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0275_ai_studio.sql"), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("shows an admin every job and lets only the right person cancel", async () => {
    const request = parseStudioRequest({ kind: "image", modelId: "ming", prompt: "Harbor plate", width: 1024, height: 1024 });
    const id = "11111111-1111-4111-8111-111111111111";
    const ctx = studioContext(ada.shopId, ada.userId, id);
    await insertStudioJob(q, ada, id, request, {
      prompt: sealAiBody(request.prompt, ctx, env),
      negative: sealAiBody("", ctx, env),
    });
    assert.equal((await listStudioJobs(q, ada)).length, 1);
    assert.equal((await listStudioJobs(q, doug)).length, 1);
    assert.equal((await listStudioJobs(q, { ...doug, userId: "someone", isOwner: false, role: "technician" })).length, 0);
    await assert.rejects(() => markStudioCanceled(q, { ...doug, userId: "someone", isOwner: false, role: "technician" }, id), /not found/);
    const canceled = await markStudioCanceled(q, admin, id);
    assert.equal(canceled.status, "canceled");
    assert.equal(openAiBody(canceled.promptSealed, ctx, env), "Harbor plate");
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0275_ai_studio.sql"), "utf8");
    assert.match(sql, /force row level security/);
    assert.match(sql, /crok\.ai_manage/);
    assert.match(sql, /waiting/);
  });
});
