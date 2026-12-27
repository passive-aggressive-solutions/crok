/**
 * Demo companies keep fixed Local AI ceilings. An owner of that shop cannot
 * raise them or change the chat model, and a stored row above the ceiling
 * does not raise the reserve.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AiChatError, loadCaps, saveCaps, saveModel, type AiViewer, type Query } from "./ai-chat-core.ts";
import { AiImageError, loadImageCaps, saveImageCaps } from "./ai-image-core.ts";
import {
  DEMO_AI_CAPS_LOCKED,
  DEMO_AI_MODEL_LOCKED,
  DEMO_SHOP_DAILY_CHATS,
  DEMO_SHOP_DAILY_IMAGES,
  DEMO_USER_DAILY_CHATS,
  DEMO_USER_DAILY_IMAGES,
  effectiveDemoChatCaps,
  effectiveDemoImageCaps,
  shopIsDemo,
} from "./demo-ai-caps.ts";

const root = join(import.meta.dirname, "..", "..");

const raisedChat = {
  userDailyRequests: 100000,
  shopDailyRequests: 1000000,
  userDailyTokens: null,
  shopDailyTokens: null,
};
const raisedImages = { userDailyImages: 100000, shopDailyImages: 1000000 };

const demoOwner: AiViewer = { shopId: "shop-demo", userId: "owner-demo", role: "owner", isOwner: true, isDeveloper: false };
const demoDev: AiViewer = { shopId: "shop-demo", userId: "dev-demo", role: "technician", isOwner: false, isDeveloper: true };
const demoTech: AiViewer = { shopId: "shop-demo", userId: "tech-demo", role: "technician", isOwner: false, isDeveloper: false };
const liveOwner: AiViewer = { shopId: "shop-live", userId: "owner-live", role: "owner", isOwner: true, isDeveloper: false };
const lowOwner: AiViewer = { shopId: "shop-demo-low", userId: "owner-low", role: "owner", isOwner: true, isDeveloper: false };
const freshOwner: AiViewer = { shopId: "shop-demo-fresh", userId: "owner-fresh", role: "owner", isOwner: true, isDeveloper: false };

function handlerBody(source: string, name: string, next: string): string {
  const start = source.indexOf(`export const ${name}`);
  const end = source.indexOf(`export const ${next}`);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end);
}

describe("demo Local AI ceilings", () => {
  it("documents the fixed lows and the migration uses those same numbers", () => {
    assert.equal(DEMO_USER_DAILY_CHATS, 20);
    assert.equal(DEMO_SHOP_DAILY_CHATS, 20);
    assert.equal(DEMO_USER_DAILY_IMAGES, 5);
    assert.equal(DEMO_SHOP_DAILY_IMAGES, 5);
    const sql = readFileSync(join(root, "migrations/0182_demo_ai_caps.sql"), "utf8");
    assert.match(sql, new RegExp(`least\\(caps\\.user_daily_requests, ${DEMO_USER_DAILY_CHATS}\\)`));
    assert.match(sql, new RegExp(`least\\(caps\\.shop_daily_requests, ${DEMO_SHOP_DAILY_CHATS}\\)`));
    assert.match(sql, new RegExp(`least\\(caps\\.user_daily_images, ${DEMO_USER_DAILY_IMAGES}\\)`));
    assert.match(sql, new RegExp(`least\\(caps\\.shop_daily_images, ${DEMO_SHOP_DAILY_IMAGES}\\)`));
    assert.equal(
      effectiveDemoChatCaps({ ...raisedChat, userDailyRequests: 2, shopDailyRequests: 2 }, true).userDailyRequests,
      2,
    );
    assert.deepEqual(effectiveDemoChatCaps(raisedChat, true), {
      userDailyRequests: DEMO_USER_DAILY_CHATS,
      shopDailyRequests: DEMO_SHOP_DAILY_CHATS,
      userDailyTokens: null,
      shopDailyTokens: null,
    });
    assert.deepEqual(effectiveDemoImageCaps(raisedImages, true), {
      userDailyImages: DEMO_USER_DAILY_IMAGES,
      shopDailyImages: DEMO_SHOP_DAILY_IMAGES,
    });
    assert.equal(effectiveDemoChatCaps(raisedChat, false).userDailyRequests, 100000);
  });

  it("a missing demo table is not a demo shop, and any other read error is raised", async () => {
    const missing = new Error('relation "demo_company" does not exist') as Error & { code: string };
    missing.code = "42P01";
    assert.equal(await shopIsDemo(async () => { throw missing; }, "shop-a"), false);
    assert.equal(await shopIsDemo(async <T>() => [{ ok: 1 }] as T[], "shop-a"), true);
    assert.equal(await shopIsDemo(async () => [], "shop-a"), false);
    await assert.rejects(shopIsDemo(async () => { throw new Error("connection reset"); }, "shop-a"), /connection reset/);
  });

  it("the three saves refuse a demo shop in the server function, and they do not write the row themselves", () => {
    const chat = readFileSync(join(root, "src/lib/ai-chat.ts"), "utf8");
    const image = readFileSync(join(root, "src/lib/ai-image.ts"), "utf8");
    const caps = handlerBody(chat, "saveAiCaps", "getAiAudit");
    const model = handlerBody(chat, "saveAiModel", "renameAiModel");
    const rename = handlerBody(chat, "renameAiModel", "setDefaultAiModel");
    const mark = handlerBody(chat, "setDefaultAiModel", "deleteAiModel");
    const images = handlerBody(image, "saveAiImageCaps", "saveAiImageFilter");
    assert.match(caps, /shopIsDemo\(q, viewer\.shopId\)/);
    assert.match(caps, /DEMO_AI_CAPS_LOCKED/);
    assert.match(caps, /saveCaps\(/);
    assert.match(model, /shopIsDemo\(q, viewer\.shopId\)/);
    assert.match(model, /DEMO_AI_MODEL_LOCKED/);
    assert.match(model, /saveModel\(/);
    assert.match(rename, /renameModel\(/);
    assert.match(rename, /DEMO_AI_MODEL_LOCKED/);
    assert.match(mark, /setDefaultModel\(/);
    assert.match(mark, /DEMO_AI_MODEL_LOCKED/);
    assert.match(images, /shopIsDemo\(q, viewer\.shopId\)/);
    assert.match(images, /DEMO_AI_CAPS_LOCKED/);
    assert.match(images, /saveImageCaps\(/);
    for (const body of [caps, model, rename, mark, images]) assert.doesNotMatch(body, /insert into/i);
  });
});

describe("demo Local AI ceilings (PGLite)", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    for (const name of [
      "0107_local_ai.sql",
      "0112_ai_cap_reserve.sql",
      "0122_ai_images.sql",
      "0179_industry_demo.sql",
      "0182_demo_ai_caps.sql",
    ]) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    for (const name of ["0227_grok_backend.sql", "0274_ai_model_default.sql"]) {
      await db.exec(readFileSync(join(dir, name), "utf8").replace(/^set local .*$/gm, ""));
    }
    await db.exec(`
      insert into demo_company (shop_id, industry_id, owner_user_id, owner_email, signup_ip, expires_at) values
        ('shop-demo', 'industrial-controls', 'owner-demo', 'owner.demo@northline.example', '203.0.113.10', now() + interval '14 days'),
        ('shop-demo-low', 'industrial-controls', 'owner-low', 'low.demo@northline.example', '203.0.113.11', now() + interval '14 days'),
        ('shop-demo-fresh', 'industrial-controls', 'owner-fresh', 'fresh.demo@northline.example', '203.0.113.12', now() + interval '14 days');
      insert into ai_caps (shop_id, user_daily_requests, shop_daily_requests) values
        ('shop-demo', 100000, 1000000),
        ('shop-live', 100000, 1000000),
        ('shop-demo-low', 2, 2);
      insert into ai_image_caps (shop_id, user_daily_images, shop_daily_images) values
        ('shop-demo', 100000, 1000000),
        ('shop-live', 100000, 1000000);
    `);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  async function reserveChats(shopId: string, userId: string): Promise<number | null> {
    const rows = await q<{ id: number | null }>(`select ai_reserve_request($1, $2, null::uuid, 'qwen3') as id`, [shopId, userId]);
    return rows[0]?.id == null ? null : Number(rows[0].id);
  }

  async function reserveImage(shopId: string, userId: string): Promise<number | null> {
    const rows = await q<{ id: number | null }>(`select ai_reserve_image($1, $2, 'sdxl') as id`, [shopId, userId]);
    return rows[0]?.id == null ? null : Number(rows[0].id);
  }

  it("refuses cap and model saves for a demo owner and still allows them for another shop", async () => {
    assert.deepEqual(await loadCaps(q, demoOwner), {
      userDailyRequests: DEMO_USER_DAILY_CHATS,
      shopDailyRequests: DEMO_SHOP_DAILY_CHATS,
      userDailyTokens: null,
      shopDailyTokens: null,
    });
    assert.deepEqual(await loadImageCaps(q, demoOwner.shopId), {
      userDailyImages: DEMO_USER_DAILY_IMAGES,
      shopDailyImages: DEMO_SHOP_DAILY_IMAGES,
    });
    assert.equal((await loadCaps(q, liveOwner)).userDailyRequests, 100000);
    assert.equal((await loadCaps(q, liveOwner)).shopDailyRequests, 1000000);
    assert.equal((await loadImageCaps(q, liveOwner.shopId)).userDailyImages, 100000);

    await assert.rejects(
      saveCaps(q, demoOwner, raisedChat),
      (err: unknown) => err instanceof AiChatError && err.status === 403 && err.message === DEMO_AI_CAPS_LOCKED,
    );
    await assert.rejects(
      saveCaps(q, demoDev, raisedChat),
      (err: unknown) => err instanceof AiChatError && err.status === 403 && err.message === DEMO_AI_CAPS_LOCKED,
    );
    await assert.rejects(saveCaps(q, demoTech, raisedChat), /owner or admin/);
    await assert.rejects(
      saveImageCaps(q, demoOwner, raisedImages),
      (err: unknown) => err instanceof AiImageError && err.status === 403 && err.message === DEMO_AI_CAPS_LOCKED,
    );
    await assert.rejects(
      saveModel(q, demoOwner, { displayName: "Raised", modelId: "qwen3", enabled: true }, ["qwen3:latest"]),
      (err: unknown) => err instanceof AiChatError && err.status === 403 && err.message === DEMO_AI_MODEL_LOCKED,
    );

    const stored = await q<{ user_daily_requests: number; shop_daily_requests: number }>(
      `select user_daily_requests, shop_daily_requests from ai_caps where shop_id = 'shop-demo'`,
    );
    assert.equal(stored[0]?.user_daily_requests, 100000);
    assert.equal(stored[0]?.shop_daily_requests, 1000000);
    const storedImages = await q<{ user_daily_images: number; shop_daily_images: number }>(
      `select user_daily_images, shop_daily_images from ai_image_caps where shop_id = 'shop-demo'`,
    );
    assert.equal(storedImages[0]?.user_daily_images, 100000);
    assert.equal(storedImages[0]?.shop_daily_images, 1000000);
    assert.equal((await q(`select 1 from ai_models where shop_id = 'shop-demo'`)).length, 0);

    await saveCaps(q, liveOwner, { userDailyRequests: 30, shopDailyRequests: 80, userDailyTokens: null, shopDailyTokens: null });
    assert.equal((await loadCaps(q, liveOwner)).userDailyRequests, 30);
    await saveCaps(q, liveOwner, raisedChat);
    await saveImageCaps(q, liveOwner, { userDailyImages: 8, shopDailyImages: 12 });
    assert.equal((await loadImageCaps(q, liveOwner.shopId)).shopDailyImages, 12);
    await saveImageCaps(q, liveOwner, raisedImages);
    await saveModel(q, liveOwner, { displayName: "Shop model", modelId: "qwen3", enabled: true }, ["qwen3:latest"]);
    assert.equal((await q<{ model_id: string }>(`select model_id from ai_models where shop_id = 'shop-live'`))[0]?.model_id, "qwen3:latest");
  });

  it("reserves only the fixed lows for a demo shop, including a high stored row and a shop with no row", async () => {
    for (let i = 0; i < DEMO_USER_DAILY_CHATS; i++) assert.ok(await reserveChats("shop-demo", "owner-demo"));
    assert.equal(await reserveChats("shop-demo", "owner-demo"), null);
    assert.equal(await reserveChats("shop-demo", "second-demo"), null);
    const stillHigh = await q<{ user_daily_requests: number }>(
      `select user_daily_requests from ai_caps where shop_id = 'shop-demo'`,
    );
    assert.equal(stillHigh[0]?.user_daily_requests, 100000);

    for (let i = 0; i < DEMO_USER_DAILY_IMAGES; i++) assert.ok(await reserveImage("shop-demo", "owner-demo"));
    assert.equal(await reserveImage("shop-demo", "owner-demo"), null);
    assert.equal(await reserveImage("shop-demo", "second-demo"), null);

    for (let i = 0; i < 2; i++) assert.ok(await reserveChats("shop-demo-low", "owner-low"));
    assert.equal(await reserveChats("shop-demo-low", "owner-low"), null);

    assert.equal((await loadCaps(q, freshOwner)).userDailyRequests, DEMO_USER_DAILY_CHATS);
    assert.equal((await loadCaps(q, freshOwner)).shopDailyRequests, DEMO_SHOP_DAILY_CHATS);
    assert.equal((await loadImageCaps(q, freshOwner.shopId)).userDailyImages, DEMO_USER_DAILY_IMAGES);
    for (let i = 0; i < DEMO_USER_DAILY_CHATS; i++) assert.ok(await reserveChats("shop-demo-fresh", "owner-fresh"));
    assert.equal(await reserveChats("shop-demo-fresh", "owner-fresh"), null);
    const freshStored = await q<{ user_daily_requests: number; shop_daily_requests: number }>(
      `select user_daily_requests, shop_daily_requests from ai_caps where shop_id = 'shop-demo-fresh'`,
    );
    assert.equal(freshStored[0]?.user_daily_requests, 40);
    assert.equal(freshStored[0]?.shop_daily_requests, 400);
    for (let i = 0; i < DEMO_USER_DAILY_IMAGES; i++) assert.ok(await reserveImage("shop-demo-fresh", "owner-fresh"));
    assert.equal(await reserveImage("shop-demo-fresh", "owner-fresh"), null);
    const freshImages = await q<{ user_daily_images: number }>(
      `select user_daily_images from ai_image_caps where shop_id = 'shop-demo-fresh'`,
    );
    assert.equal(freshImages[0]?.user_daily_images, 20);

    for (let i = 0; i < 21; i++) assert.ok(await reserveChats("shop-live", "owner-live"), `live chat ${i}`);
    for (let i = 0; i < 6; i++) assert.ok(await reserveImage("shop-live", "owner-live"), `live image ${i}`);
    await saveCaps(q, liveOwner, { userDailyRequests: 2, shopDailyRequests: 10, userDailyTokens: null, shopDailyTokens: null });
    assert.equal(await reserveChats("shop-live", "capped-live"), null);
  });
});
