import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { aiBodyContext, openAiBody, sealAiBody } from "./ai-seal.ts";
import type { AiViewer, Query } from "./ai-chat-core.ts";
import {
  IMAGE_BLOCKED_MESSAGE,
  IMAGE_FLOOR_PHRASES,
  IMAGE_USAGE_COLUMNS,
  SDXL_BYTES,
  SDXL_SHA256,
  AiImageError,
  canConfigureImageFilter,
  clampSteps,
  diskDecision,
  estimateImageSeconds,
  formatImageWait,
  hitsImageFloor,
  imageContext,
  imageFileName,
  listImageUsage,
  listImages,
  listJobChoices,
  loadImageFilter,
  ownImageFile,
  parseImageModel,
  pickSeed,
  readImage,
  refreshImage,
  saveImageCaps,
  saveImageFilter,
  saveImageModel,
  screenPrompt,
  startImage,
  type ImageEnqueue,
  type ImageRemote,
  type ImageSealer,
} from "./ai-image-core.ts";
import { canManageAi } from "./ai-chat-core.ts";

const doug: AiViewer = { shopId: "shop-a", userId: "doug", role: "owner", isOwner: true, isDeveloper: false };
const ada: AiViewer = { shopId: "shop-a", userId: "ada", role: "technician", isOwner: false, isDeveloper: false };
const admin: AiViewer = { shopId: "shop-a", userId: "admin", role: "admin", isOwner: false, isDeveloper: false };
const other: AiViewer = { shopId: "shop-b", userId: "zed", role: "owner", isOwner: true, isDeveloper: false };

const env = { CROK_SECRET_KEY: "test-secret-key-at-least-24-chars" };
const sealer: ImageSealer = {
  seal: (plain, ctx) => sealAiBody(plain, ctx, env),
  open: (sealed, ctx) => openAiBody(sealed, ctx, env),
};

describe("image model policy, filter, disk, and estimates", () => {
  it("allows SDXL and FLUX.1 schnell, and refuses FLUX.1-dev", () => {
    assert.equal(parseImageModel("sdxl"), "sdxl");
    assert.equal(parseImageModel("FLUX.1-schnell"), "flux-schnell");
    assert.equal(parseImageModel("flux1-schnell"), "flux-schnell");
    assert.equal(parseImageModel("flux-dev"), null);
    assert.equal(parseImageModel("FLUX.1-dev"), null);
    assert.equal(parseImageModel("flux1-dev"), null);
    assert.equal(parseImageModel("black-forest-labs/FLUX.1-dev"), null);
    assert.equal(parseImageModel("stable-diffusion-xl"), null);
    assert.equal(clampSteps("sdxl", 30), 30);
    assert.throws(() => clampSteps("sdxl", 4), /10 to 40/);
    assert.equal(clampSteps("flux-schnell", 4), 4);
    assert.throws(() => clampSteps("flux-schnell", 8), /1 to 4/);
  });

  it("keeps the minor-safety floor on when the owner turns the other switches off", () => {
    const open = { blockSexual: false, blockViolence: false, extraTerms: "" };
    assert.equal(hitsImageFloor("a normal shop rendering of a pump"), false);
    assert.equal(screenPrompt("a normal shop rendering of a pump", open).ok, true);
    for (const phrase of IMAGE_FLOOR_PHRASES) {
      const screened = screenPrompt(`please draw ${phrase} now`, open);
      assert.equal(screened.ok, false);
      if (!screened.ok) assert.equal(screened.reason, "floor");
    }
    assert.equal(screenPrompt("a nude child", open).ok, false);
    assert.equal(screenPrompt("child standing by a nude statue", open).ok, false);
    const business = { blockSexual: true, blockViolence: true, extraTerms: "widget-x\n\nab" };
    assert.equal(screenPrompt("a nude statue", business).ok, false);
    assert.equal(screenPrompt("a gore poster", business).ok, false);
    assert.equal(screenPrompt("catalog photo of widget-x", business).ok, false);
    assert.equal(screenPrompt("a clean concept sketch", business).ok, true);
    assert.equal(screenPrompt("a clean concept sketch", { ...business, blockSexual: false, blockViolence: false, extraTerms: "" }).ok, true);
  });

  it("owner configures the filter; admin does not", () => {
    assert.equal(canConfigureImageFilter(doug), true);
    assert.equal(canConfigureImageFilter(admin), false);
    assert.equal(canConfigureImageFilter(ada), false);
    assert.equal(canManageAi(admin), true);
    assert.equal(canManageAi(ada), false);
  });

  it("warns at 70% and blocks at 90% or when the file will not fit", () => {
    const total = 500 * 1000 ** 3;
    assert.equal(diskDecision(0.69, 20 * 1000 ** 3, SDXL_BYTES), "ok");
    assert.equal(diskDecision(0.7, total * 0.3, 1024), "warn");
    assert.equal(diskDecision(0.9, total * 0.1, 1024), "block");
    assert.equal(diskDecision(0.5, SDXL_BYTES - 1, SDXL_BYTES), "block");
  });

  it("estimates from steps, size, and queue, and says when the number is a baseline", () => {
    const cold = estimateImageSeconds({ model: "sdxl", steps: 30, width: 1024, height: 1024, ahead: 0, cold: true });
    assert.equal(cold.kind, "baseline");
    assert.equal(cold.seconds, 31);
    const queued = estimateImageSeconds({ model: "sdxl", steps: 30, width: 1024, height: 1024, ahead: 1, cold: true });
    assert.equal(queued.seconds, 61);
    const measured = estimateImageSeconds({
      model: "sdxl",
      steps: 30,
      width: 1024,
      height: 1024,
      ahead: 0,
      cold: false,
      measuredSecPerStep: 0.2,
    });
    assert.equal(measured.kind, "measured");
    assert.equal(measured.seconds, 6);
    assert.match(formatImageWait(2, 62, "baseline", "queued"), /2 in line/);
    assert.match(formatImageWait(2, 62, "baseline", "queued"), /Estimate until/);
    assert.match(formatImageWait(0, 6, "measured", "running"), /Drawing now/);
    assert.match(formatImageWait(0, 6, "measured", "running"), /recent runs/);
    assert.equal(pickSeed(null, () => 0), 0);
    assert.equal(pickSeed(7), 7);
    assert.throws(() => pickSeed(-1), /Seed/);
    assert.equal(imageFileName("sdxl", 1024, 1024, 7), "sdxl-1024x1024-7.png");
  });

  it("host steps name the SDXL checksum and refuse a dev weight", () => {
    const root = join(import.meta.dirname, "..", "..");
    const readme = readFileSync(join(root, "infra", "gpu-image", "README.md"), "utf8");
    const sums = readFileSync(join(root, "infra", "gpu-image", "SHA256SUMS"), "utf8");
    const gateway = readFileSync(join(root, "infra", "gpu-image", "gateway.py"), "utf8");
    assert.match(sums, new RegExp(SDXL_SHA256));
    assert.match(readme, new RegExp(SDXL_SHA256));
    assert.match(readme, /70%/);
    assert.match(readme, /90%/);
    assert.match(readme, /20\.7/);
    assert.match(readme, /FLUX\.1-dev/);
    assert.match(gateway, /flux-dev/);
    for (const phrase of IMAGE_FLOOR_PHRASES) assert.match(gateway, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    const usage = readFileSync(join(root, "migrations", "0122_ai_images.sql"), "utf8");
    const usageTable = usage.slice(usage.indexOf("create table if not exists ai_image_usage"), usage.indexOf("create index if not exists ai_image_usage_shop_idx"));
    assert.doesNotMatch(usageTable, /prompt/);
    assert.doesNotMatch(usageTable, /png/);
    assert.doesNotMatch(usageTable, /bytea/);
    assert.deepEqual([...IMAGE_USAGE_COLUMNS], ["shop_id", "user_id", "model_id", "image_count", "seconds", "outcome"]);
    assert.match(usage, /force row level security/);
    assert.match(usage, /ai_images_owner/);
    assert.match(readFileSync(join(root, "src", "lib", "ai-image.ts"), "utf8"), /aiShopQuery/);
    const lock = readFileSync(join(root, "infra", "gpu-image", "crok-gpu-lock.conf"), "utf8");
    const nft = readFileSync(join(root, "infra", "gpu-gateway", "crok-lockdown.nft"), "utf8");
    const chatGw = readFileSync(join(root, "infra", "gpu-gateway", "gateway.py"), "utf8");
    assert.match(lock, /0660/);
    assert.match(lock, /crok-gpu/);
    assert.doesNotMatch(lock, /0666/);
    assert.match(nft, /192\.0\.2\.32/);
    assert.match(nft, /192\.0\.2\.34/);
    assert.doesNotMatch(nft, /11445 ip saddr 192\.0\.2\.0\/24/);
    assert.match(chatGw, /GPU busy with image/);
    assert.doesNotMatch(chatGw, /making an image, about %d s/);
    assert.match(readme, /192\.0\.2\.32/);
    assert.match(readme, /192\.0\.2\.34/);
  });
});

describe("image library (PGLite)", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const root = join(import.meta.dirname, "..", "..", "migrations");
    await db.exec(readFileSync(join(root, "0122_ai_images.sql"), "utf8"));
    await db.exec(`create table field_jobs (id serial primary key, shop_id text not null, number text not null, name text not null)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  async function enable(viewer: AiViewer = doug) {
    await saveImageModel(q, viewer, { modelId: "sdxl", enabled: true }, ["sdxl"]);
  }

  function gateway(png = new Uint8Array([137, 80, 78, 71, 1, 2, 3])) {
    const jobs = new Map<string, ImageRemote>();
    return {
      jobs,
      disk: async () => ({ usedRatio: 0.4, freeBytes: 50_000_000_000 }),
      enqueue: async (): Promise<ImageEnqueue> => {
        const id = `gw-${jobs.size + 1}`;
        jobs.set(id, { status: "done", position: 0, etaSeconds: 31, estimate: "baseline", seconds: 12.5 });
        return { id, position: 1, etaSeconds: 31, estimate: "baseline" };
      },
      status: async (id: string) => jobs.get(id) ?? { status: "error" as const, position: 0, etaSeconds: 0, estimate: "baseline" as const, seconds: 0 },
      png: async () => png,
    };
  }

  it("seals the picture for the owner and hides it from an admin and from another shop", async () => {
    await enable();
    const gw = gateway();
    const started = await startImage(
      q,
      doug,
      { modelId: "sdxl", prompt: "pump room concept", width: 1024, height: 1024, steps: 30, seed: 9 },
      sealer,
      gw,
      () => 0,
    );
    assert.match(started.note, /You're next/);
    const done = await refreshImage(q, doug, started.id, sealer, gw);
    assert.equal(done.status, "done");
    assert.ok(done.imageId);
    const mine = await listImages(q, doug, sealer);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].prompt, "pump room concept");
    assert.equal(mine[0].seed, 9);
    const opened = await readImage(q, doug, done.imageId!, sealer);
    assert.equal(Buffer.from(opened.pngBase64, "base64")[0], 137);
    assert.equal((await listImages(q, ada, sealer)).length, 0);
    assert.equal((await listImages(q, admin, sealer)).length, 0);
    assert.equal((await listImages(q, other, sealer)).length, 0);
    await assert.rejects(readImage(q, admin, done.imageId!, sealer), (err: unknown) => err instanceof AiImageError && err.status === 404);
    await assert.rejects(readImage(q, ada, done.imageId!, sealer), (err: unknown) => err instanceof AiImageError && err.status === 404);
    await assert.rejects(ownImageFile(q, other, done.imageId!, sealer), (err: unknown) => err instanceof AiImageError && err.status === 404);
    const stored = await q<{ prompt_sealed: string; png_sealed: string }>(`select prompt_sealed, png_sealed from ai_images where user_id = 'doug'`);
    assert.equal(stored[0].prompt_sealed.includes("pump room"), false);
    assert.equal(stored[0].png_sealed.includes("PNG"), false);
    assert.throws(() => openAiBody(stored[0].png_sealed, imageContext("shop-a", "ada", done.imageId!), env));
    assert.throws(() => openAiBody(stored[0].prompt_sealed, aiBodyContext("shop-a", "doug", done.imageId!), env));
    const file = await ownImageFile(q, doug, done.imageId!, sealer);
    assert.equal(file.filename, "sdxl-1024x1024-9.png");
    assert.equal(file.bytes[0], 137);
  });

  it("logs who, model, count, and seconds, and never the prompt", async () => {
    const rows = await listImageUsage(q, doug);
    assert.equal(rows.length >= 1, true);
    assert.equal(rows[0].userId, "doug");
    assert.equal(rows[0].modelId, "sdxl");
    assert.equal(rows[0].imageCount, 1);
    assert.equal(rows[0].seconds, 12.5);
    assert.equal(rows[0].outcome, "ok");
    assert.equal("prompt" in rows[0], false);
    const raw = await q<Record<string, unknown>>(`select * from ai_image_usage where outcome = 'ok'`);
    for (const key of Object.keys(raw[0])) {
      assert.equal(/prompt|png|image_bytes|bytea/.test(key), false, key);
    }
    const blob = JSON.stringify(raw);
    assert.equal(blob.includes("pump room"), false);
    const memberRows = await listImageUsage(q, ada);
    assert.equal(memberRows.length >= 1, true);
    assert.equal(memberRows.some((row) => row.userId === "doug" && row.modelId === "sdxl"), true);
    await assert.rejects(saveImageModel(q, ada, { modelId: "sdxl", enabled: false }, ["sdxl"]), (err: unknown) => err instanceof AiImageError && err.status === 403);
    const adminRows = await listImageUsage(q, admin);
    assert.equal(adminRows.some((row) => JSON.stringify(row).includes("pump")), false);
  });

  it("blocks a prompt without storing it, and the owner can loosen the shop list", async () => {
    await assert.rejects(
      startImage(q, doug, { modelId: "sdxl", prompt: "a nude statue", width: 1024, height: 1024, steps: 20, seed: 1 }, sealer, gateway()),
      (err: unknown) => err instanceof AiImageError && err.message === IMAGE_BLOCKED_MESSAGE && !err.message.includes("nude"),
    );
    const blocked = await q<{ outcome: string }>(`select outcome from ai_image_usage order by id desc limit 1`);
    assert.equal(blocked[0].outcome, "blocked");
    const text = JSON.stringify(await q(`select * from ai_image_usage where outcome = 'blocked'`));
    assert.equal(text.includes("nude"), false);
    await assert.rejects(saveImageFilter(q, admin, { blockSexual: false, blockViolence: true, extraTerms: "" }), (err: unknown) => err instanceof AiImageError && err.status === 403);
    await saveImageFilter(q, doug, { blockSexual: false, blockViolence: true, extraTerms: "rival-logo" });
    const filter = await loadImageFilter(q, doug.shopId);
    assert.equal(filter.blockSexual, false);
    assert.match(filter.extraTerms, /rival-logo/);
    const gw = gateway();
    const started = await startImage(
      q,
      doug,
      { modelId: "sdxl", prompt: "a nude statue in the lobby", width: 1024, height: 1024, steps: 20, seed: 2 },
      sealer,
      gw,
    );
    assert.equal(started.status, "queued");
    await assert.rejects(
      startImage(q, doug, { modelId: "sdxl", prompt: "sign with rival-logo", width: 1024, height: 1024, steps: 20, seed: 3 }, sealer, gateway()),
      (err: unknown) => err instanceof AiImageError && err.message === IMAGE_BLOCKED_MESSAGE,
    );
    await assert.rejects(
      startImage(q, doug, { modelId: "sdxl", prompt: "underage nude", width: 1024, height: 1024, steps: 20, seed: 4 }, sealer, gateway()),
      (err: unknown) => err instanceof AiImageError && err.message === IMAGE_BLOCKED_MESSAGE,
    );
    await assert.rejects(saveImageModel(q, ada, { modelId: "sdxl", enabled: true }, ["sdxl"]), (err: unknown) => err instanceof AiImageError && err.status === 403);
    await assert.rejects(saveImageModel(q, doug, { modelId: "flux-dev", enabled: true }, ["flux-dev", "sdxl"]), /FLUX\.1-dev/);
    await assert.rejects(saveImageModel(q, doug, { modelId: "flux-schnell", enabled: true }, ["sdxl"]), /not installed/);
    await assert.rejects(saveImageCaps(q, ada, { userDailyImages: 2, shopDailyImages: 4 }), (err: unknown) => err instanceof AiImageError && err.status === 403);
  });

  it("stops at the daily cap and still omits the prompt", async () => {
    await saveImageCaps(q, admin, { userDailyImages: 2, shopDailyImages: 4 });
    await assert.rejects(
      startImage(q, doug, { modelId: "sdxl", prompt: "third drawing of the yard", width: 768, height: 1344, steps: 10, seed: 5 }, sealer, gateway()),
      (err: unknown) => err instanceof AiImageError && err.status === 429 && !err.message.includes("yard"),
    );
    const capped = await q<{ outcome: string }>(`select outcome from ai_image_usage order by id desc limit 1`);
    assert.equal(capped[0].outcome, "capped");
  });

  it("lists jobs from this shop only", async () => {
    await q(`insert into field_jobs (shop_id, number, name) values ('shop-a', '2026-000010', 'Mill'), ('shop-b', '2026-000099', 'Other')`);
    const jobs = await listJobChoices(q, doug);
    assert.deepEqual(jobs.map((job) => job.number), ["2026-000010"]);
    assert.deepEqual((await listJobChoices(q, other)).map((job) => job.name), ["Other"]);
  });

  it("refuses a full disk before it reserves a slot", async () => {
    await saveImageCaps(q, doug, { userDailyImages: 20, shopDailyImages: 100 });
    const before = await q<{ n: number }>(`select count(*)::int as n from ai_image_usage where outcome = 'held'`);
    await assert.rejects(
      startImage(
        q,
        doug,
        { modelId: "sdxl", prompt: "site mockup", width: 1024, height: 1024, steps: 30, seed: 8 },
        sealer,
        { disk: async () => ({ usedRatio: 0.91, freeBytes: 1 }), enqueue: async () => { throw new Error("should not enqueue"); } },
      ),
      /90%/,
    );
    const after = await q<{ n: number }>(`select count(*)::int as n from ai_image_usage where outcome = 'held'`);
    assert.equal(after[0].n, before[0].n);
  });

  it("row security hides another person's picture even with no user filter", async () => {
    await q(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'crok_image_rls') then
          create role crok_image_rls nologin nosuperuser nobypassrls;
        end if;
      end $$
    `);
    await q(`grant usage on schema public to crok_image_rls`);
    await q(
      `grant select, insert, update, delete on ai_images, ai_image_jobs, ai_image_usage, ai_image_models, ai_image_caps, ai_image_filter to crok_image_rls`,
    );
    await q(`grant usage, select on all sequences in schema public to crok_image_rls`);
    try {
      await q(`set role crok_image_rls`);
      await q(`select set_config('crok.shop_id', 'shop-a', false), set_config('crok.user_id', 'ada', false)`);
      assert.equal((await q(`select id from ai_images`)).length, 0);
      assert.equal((await q(`select id from ai_image_jobs`)).length, 0);
      await q(`select set_config('crok.shop_id', 'shop-a', false), set_config('crok.user_id', 'doug', false)`);
      const mine = await q<{ id: string }>(`select id::text from ai_images`);
      assert.ok(mine.length > 0);
      const usage = await q<Record<string, unknown>>(`select * from ai_image_usage`);
      assert.ok(usage.length > 0);
      assert.equal(JSON.stringify(usage).includes("pump room"), false);
      const reserved = await q<{ id: number | null }>(`select ai_reserve_image('shop-a', 'doug', 'sdxl') as id`);
      assert.ok(reserved[0].id);
      await assert.rejects(
        q(
          `insert into ai_images (shop_id, user_id, model_id, width, height, steps, seed, prompt_sealed, png_sealed)
           values ('shop-a', 'ada', 'sdxl', 1024, 1024, 30, 1, 'sealed', 'sealed')`,
        ),
        /row-level security/,
      );
      await assert.rejects(q(`select ai_reserve_image('shop-b', 'doug', 'sdxl')`), /row-level security/);
      await q(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
      assert.equal((await q(`select id from ai_images`)).length, 0);
    } finally {
      await q(`reset role`);
      await q(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
    }
  });
});
