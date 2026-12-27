import { test } from "node:test";
import assert from "node:assert/strict";
import { cfAccessHeaders } from "./cf-access.ts";

const H = (id: string, s: string) => ({ "CF-Access-Client-Id": id, "CF-Access-Client-Secret": s });

test("no env, no headers", () => assert.deepEqual(cfAccessHeaders({}), {}));
test("half a pair adds nothing", () => {
  assert.deepEqual(cfAccessHeaders({ CF_ACCESS_CLIENT_ID: "a" }), {});
  assert.deepEqual(cfAccessHeaders({ CF_ACCESS_CLIENT_SECRET: "b" }), {});
  assert.deepEqual(cfAccessHeaders({ CF_ACCESS_CLIENT_ID: "  ", CF_ACCESS_CLIENT_SECRET: "b" }), {});
});
test("shared pair wins and is trimmed", () => {
  assert.deepEqual(
    cfAccessHeaders({ CF_ACCESS_CLIENT_ID: " a ", CF_ACCESS_CLIENT_SECRET: "b\n" }),
    H("a", "b"),
  );
});
test("scanner Access names are not a fallback for books, CRM, files, or local AI", () => {
  assert.deepEqual(
    cfAccessHeaders({ CLAMAV_CF_ACCESS_ID: "c", CLAMAV_CF_ACCESS_SECRET: "d" }),
    {},
  );
  assert.deepEqual(
    cfAccessHeaders({ CF_ACCESS_CLIENT_ID: "a", CLAMAV_CF_ACCESS_ID: "c", CLAMAV_CF_ACCESS_SECRET: "d" }),
    {},
  );
});
