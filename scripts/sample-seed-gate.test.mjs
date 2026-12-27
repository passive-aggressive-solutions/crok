import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleSeedRefusal } from "./sample-seed-gate.mjs";
import { seedSample } from "./seed-sample.mjs";
import { adoptSampleOwner } from "./sample-adopt.mjs";
import { chooseShopSeat, isSampleShopId } from "./shop-seat.mjs";
import { chooseShopSeat as chooseTs, isSampleShopId as isSampleTs } from "../src/lib/shop-seat.ts";

test("sample seed refuses production, staging, the public site, and a default environment", async () => {
  assert.match(sampleSeedRefusal({ CROK_ENVIRONMENT: "prod", CROK_ALLOW_SAMPLE_SEED: "1" }), /production or staging/);
  assert.match(sampleSeedRefusal({ CROK_ENVIRONMENT: "production" }), /production or staging/);
  assert.match(sampleSeedRefusal({ CROK_DEPLOY_ENV: "staging", CROK_ALLOW_SAMPLE_SEED: "1" }), /production or staging/);
  assert.match(sampleSeedRefusal({ CROK_ALLOW_SAMPLE_SEED: "1", CROK_PUBLIC_URL: "https://estimate.crok.us.com" }), /production or staging/);
  assert.match(sampleSeedRefusal({ CROK_ALLOW_SAMPLE_SEED: "1", BETTER_AUTH_URL: "https://staging.crok.us.com" }), /production or staging/);
  assert.match(sampleSeedRefusal({}), /CROK_ALLOW_SAMPLE_SEED=1/);
  assert.equal(sampleSeedRefusal({ CROK_ALLOW_SAMPLE_SEED: "1" }), "");

  const q = async () => {
    throw new Error("must not query");
  };
  for (const env of [
    { CROK_ENVIRONMENT: "prod", CROK_ALLOW_SAMPLE_SEED: "1" },
    { CROK_DEPLOY_ENV: "staging", CROK_ALLOW_SAMPLE_SEED: "1" },
    {},
  ]) {
    const result = await seedSample(q, env);
    assert.equal(result.ok, false, JSON.stringify(env));
    assert.match(result.message, /Sample/);
  }
  await assert.rejects(
    () => adoptSampleOwner(q, { userId: "u", email: "owner@example.com" }, { CROK_ENVIRONMENT: "production", CROK_ALLOW_SAMPLE_SEED: "1" }),
    /production or staging/,
  );
  const sample = { shopId: "sample-owner", employeeId: 2, hasData: true };
  const live = { shopId: "10000", employeeId: 1, hasData: false };
  assert.equal(isSampleShopId("dindustri-lab"), true);
  assert.equal(isSampleTs("dindustri-lab"), true);
  assert.equal(chooseShopSeat([sample, live]).shopId, "10000");
  assert.equal(chooseTs([sample, live]).shopId, "10000");
  assert.equal(chooseShopSeat([sample]), null);
});
