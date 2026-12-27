import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claimNextBid, claimNextReceipt, type Query } from "./document-shop.ts";
import {
  DEMO_COMPANY_DAILY_BID_OCR,
  DEMO_COMPANY_DAILY_CHATS,
  DEMO_COMPANY_DAILY_DOC_INDEX,
  DEMO_COMPANY_DAILY_IMAGES,
  DEMO_COMPANY_DAILY_RECEIPT_OCR,
  DEMO_FLEET_DAILY_GPU,
  DEMO_GPU_CAP_MESSAGE,
  DEMO_IMAGE_HELD_MESSAGE,
  GpuFairnessError,
  USER_QUEUE_MESSAGE,
  prepareChatGpu,
  prepareImageGpu,
} from "./gpu-fairness.ts";

const root = join(import.meta.dirname, "..", "..");

function read(name: string): string {
  return readFileSync(join(root, "migrations", name), "utf8");
}

async function dbFor(): Promise<Query> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(read("0122_ai_images.sql"));
  await db.exec(read("0179_industry_demo.sql"));
  await db.exec(read("0183_gpu_fairness.sql"));
  await db.exec(`
    create table documents (
      id serial primary key,
      user_id text not null,
      shop_id text not null default '',
      kind text,
      status text not null default 'queued',
      filename text not null,
      facts text not null default '{}',
      file_data bytea,
      storage_key text,
      score_card_id int,
      industry_id int,
      project_id int,
      digest_device text not null default '',
      updated_at timestamptz not null default now()
    );
  `);
  return async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
}

async function demo(q: Query, shopId: string, owner: string, expires = "2027-01-01T00:00:00Z"): Promise<void> {
  await q(
    `insert into demo_company (shop_id, industry_id, owner_user_id, owner_email, expires_at)
     values ($1, 'electrical', $2, $3, $4)`,
    [shopId, owner, `${owner}@example.test`, expires],
  );
}

async function take(q: Query, shopId: string, kind: string, shopCap: number): Promise<string> {
  const rows = await q<{ result: string }>(
    `select gpu_demo_take($1, $2, $3, $4) as result`,
    [shopId, kind, DEMO_FLEET_DAILY_GPU, shopCap],
  );
  return rows[0]!.result;
}

describe("demo daily GPU caps", () => {
  let q: Query;

  before(async () => {
    q = await dbFor();
    await demo(q, "demo-a", "ada");
    await demo(q, "demo-b", "ben");
    await demo(q, "demo-old", "old", "2020-01-01T00:00:00Z");
  });

  it("does not count a shop or an expired demo", async () => {
    assert.equal(await take(q, "shop-real", "chat", DEMO_COMPANY_DAILY_CHATS), "prod");
    assert.equal(await take(q, "demo-old", "chat", DEMO_COMPANY_DAILY_CHATS), "prod");
    const fleet = await q<{ fleet_count: number }>(`select fleet_count from gpu_demo_day`);
    assert.equal(fleet.length, 0);
  });

  it("stops one demo company at the chat, image, receipt, and bid ceilings", async () => {
    for (let i = 0; i < DEMO_COMPANY_DAILY_CHATS; i += 1) {
      assert.equal(await take(q, "demo-a", "chat", DEMO_COMPANY_DAILY_CHATS), "ok");
    }
    assert.equal(await take(q, "demo-a", "chat", DEMO_COMPANY_DAILY_CHATS), "shop");
    for (let i = 0; i < DEMO_COMPANY_DAILY_IMAGES; i += 1) {
      assert.equal(await take(q, "demo-a", "image", DEMO_COMPANY_DAILY_IMAGES), "ok");
    }
    assert.equal(await take(q, "demo-a", "image", DEMO_COMPANY_DAILY_IMAGES), "shop");
    for (let i = 0; i < DEMO_COMPANY_DAILY_RECEIPT_OCR; i += 1) {
      assert.equal(await take(q, "demo-b", "receipt", DEMO_COMPANY_DAILY_RECEIPT_OCR), "ok");
    }
    assert.equal(await take(q, "demo-b", "receipt", DEMO_COMPANY_DAILY_RECEIPT_OCR), "shop");
    for (let i = 0; i < DEMO_COMPANY_DAILY_BID_OCR; i += 1) {
      assert.equal(await take(q, "demo-b", "bid", DEMO_COMPANY_DAILY_BID_OCR), "ok");
    }
    assert.equal(await take(q, "demo-b", "bid", DEMO_COMPANY_DAILY_BID_OCR), "shop");
    for (let i = 0; i < DEMO_COMPANY_DAILY_DOC_INDEX; i += 1) {
      assert.equal(await take(q, "demo-a", "index", DEMO_COMPANY_DAILY_DOC_INDEX), "ok");
    }
    assert.equal(await take(q, "demo-a", "index", DEMO_COMPANY_DAILY_DOC_INDEX), "shop");
  });
});

describe("fleet cap across demo companies", () => {
  it("stops the next demo start once the shared day is full", async () => {
    const q = await dbFor();
    const shops: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const shopId = `fleet-${i}`;
      await demo(q, shopId, `fleet-owner-${i}`);
      shops.push(shopId);
    }
    let ok = 0;
    let blocked = "";
    for (const shopId of shops) {
      for (let n = 0; n < 8; n += 1) {
        const result = await take(q, shopId, "index", 100);
        if (result === "ok") ok += 1;
        else {
          blocked = result;
          break;
        }
      }
      if (blocked) break;
    }
    assert.equal(ok, DEMO_FLEET_DAILY_GPU);
    assert.equal(blocked, "fleet");
    const fleet = await q<{ fleet_count: number }>(
      `select fleet_count from gpu_demo_day where day = (now() at time zone 'America/New_York')::date`,
    );
    assert.equal(Number(fleet[0]?.fleet_count), DEMO_FLEET_DAILY_GPU);
  });
});

describe("per-user queue and demo image lane", () => {
  let q: Query;

  before(async () => {
    q = await dbFor();
    await demo(q, "demo-shop", "cora");
  });

  it("allows two waiting jobs for one person and refuses the third", async () => {
    const first = await prepareChatGpu(q, "shop-real", "ada");
    const second = await prepareImageGpu(q, "shop-real", "ada");
    assert.equal(first.lane, "prod");
    assert.equal(second.lane, "prod");
    await assert.rejects(prepareChatGpu(q, "shop-real", "ada"), (err: unknown) => {
      assert.ok(err instanceof GpuFairnessError);
      assert.equal(err.message, USER_QUEUE_MESSAGE);
      return true;
    });
    const other = await prepareChatGpu(q, "shop-real", "ben");
    assert.ok(other.queueId > 0);
    await first.refund();
    await second.refund();
    await other.refund();
  });

  it("holds a demo picture while shop work is waiting, and admits only one demo picture", async () => {
    const shop = await prepareChatGpu(q, "shop-real", "sam");
    await assert.rejects(prepareImageGpu(q, "demo-shop", "cora"), (err: unknown) => {
      assert.ok(err instanceof GpuFairnessError);
      assert.equal(err.message, DEMO_IMAGE_HELD_MESSAGE);
      return true;
    });
    await shop.release();
    const picture = await prepareImageGpu(q, "demo-shop", "cora");
    assert.equal(picture.lane, "demo");
    await assert.rejects(prepareImageGpu(q, "demo-shop", "cora-2"), (err: unknown) => {
      assert.ok(err instanceof GpuFairnessError);
      assert.equal(err.message, DEMO_IMAGE_HELD_MESSAGE);
      return true;
    });
    await picture.refund();
  });

  it("counts a demo picture toward the company image ceiling", async () => {
    for (let i = 0; i < DEMO_COMPANY_DAILY_IMAGES; i += 1) {
      const prep = await prepareImageGpu(q, "demo-shop", `painter-${i}`);
      await prep.release();
    }
    await assert.rejects(prepareImageGpu(q, "demo-shop", "painter-over"), (err: unknown) => {
      assert.ok(err instanceof GpuFairnessError);
      assert.equal(err.message, DEMO_GPU_CAP_MESSAGE);
      return true;
    });
  });
});

describe("receipt and bid claim order", () => {
  let q: Query;

  before(async () => {
    q = await dbFor();
    await demo(q, "demo-shop", "cora");
  });

  it("claims a newer shop bid before an older demo bid", async () => {
    await q(
      `insert into documents (user_id, shop_id, kind, status, filename)
       values ('cora', 'demo-shop', 'bid', 'queued', 'older-demo.pdf'),
              ('sam', 'shop-real', 'bid', 'queued', 'newer-shop.pdf')`,
    );
    const first = await claimNextBid(q);
    assert.equal(first?.filename, "newer-shop.pdf");
    const second = await claimNextBid(q);
    assert.equal(second?.filename, "older-demo.pdf");
  });

  it("leaves a demo receipt queued once that company is at its daily cap", async () => {
    for (let i = 0; i < DEMO_COMPANY_DAILY_RECEIPT_OCR; i += 1) {
      assert.equal(await take(q, "demo-shop", "receipt", DEMO_COMPANY_DAILY_RECEIPT_OCR), "ok");
    }
    await q(
      `insert into documents (user_id, shop_id, kind, status, filename)
       values ('cora', 'demo-shop', 'expense', 'queued', 'capped.jpg'),
              ('sam', 'shop-real', 'expense', 'queued', 'shop.jpg')`,
    );
    const shop = await claimNextReceipt(q, false);
    assert.equal(shop?.filename, "shop.jpg");
    assert.equal(await claimNextReceipt(q, false), null);
    const left = await q<{ status: string }>(`select status from documents where filename = 'capped.jpg'`);
    assert.equal(left[0]?.status, "queued");
  });
});
