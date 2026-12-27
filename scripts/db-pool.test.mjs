import assert from "node:assert/strict";
import { test } from "node:test";
import { dbPoolConfig, poolExtra } from "./db-pool.mjs";

test("pool defaults match the previous hard-coded sizes and a 30s statement timeout", () => {
  const c = dbPoolConfig({});
  assert.equal(c.mainMax, 10);
  assert.equal(c.authMax, 10);
  assert.equal(c.seekerMax, 3);
  assert.equal(c.longMax, 2);
  assert.equal(c.statementTimeoutMs, 30_000);
  assert.equal(c.longStatementTimeoutMs, 120_000);
  assert.deepEqual(poolExtra("main", {}), { max: 10, statement_timeout: 30_000, allowExitOnIdle: true });
  assert.deepEqual(poolExtra("auth", {}), { max: 10, statement_timeout: 30_000, allowExitOnIdle: true });
  assert.deepEqual(poolExtra("seeker", {}), { max: 3, statement_timeout: 30_000, allowExitOnIdle: true });
  assert.deepEqual(poolExtra("long", {}), { max: 2, statement_timeout: 120_000, allowExitOnIdle: true });
});

test("CROK_DB_POOL_MAX and CROK_DB_STATEMENT_TIMEOUT_MS override the defaults", () => {
  const env = {
    CROK_DB_POOL_MAX: "4",
    CROK_DB_AUTH_POOL_MAX: "2",
    CROK_DB_SEEKER_POOL_MAX: "1",
    CROK_DB_LONG_POOL_MAX: "3",
    CROK_DB_STATEMENT_TIMEOUT_MS: "5000",
    CROK_DB_LONG_STATEMENT_TIMEOUT_MS: "90000",
  };
  assert.equal(poolExtra("main", env).max, 4);
  assert.equal(poolExtra("main", env).statement_timeout, 5000);
  assert.equal(poolExtra("auth", env).max, 2);
  assert.equal(poolExtra("seeker", env).max, 1);
  assert.equal(poolExtra("long", env).statement_timeout, 90_000);
});

test("blank or junk values keep the default", () => {
  assert.equal(dbPoolConfig({ CROK_DB_POOL_MAX: "", CROK_DB_STATEMENT_TIMEOUT_MS: "nope" }).mainMax, 10);
  assert.equal(dbPoolConfig({ CROK_DB_STATEMENT_TIMEOUT_MS: "nope" }).statementTimeoutMs, 30_000);
});
