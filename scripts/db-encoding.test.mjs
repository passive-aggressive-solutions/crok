import { test } from "node:test";
import assert from "node:assert/strict";
import { assertDatabaseUtf8, utf8Refusal } from "./db-encoding.mjs";

test("UTF8 is accepted", async () => {
  await assertDatabaseUtf8(async () => [{ enc: "UTF8", datname: "crok" }]);
});

test("SQL_ASCII is refused with a clear message", async () => {
  await assert.rejects(
    () => assertDatabaseUtf8(async () => [{ enc: "SQL_ASCII", datname: "crok" }]),
    (err) => {
      assert.equal(err.code, "CROK_DB_ENCODING");
      assert.match(err.message, /SQL_ASCII/);
      assert.match(err.message, /UTF8/);
      assert.match(err.message, /template0/);
      assert.match(utf8Refusal("SQL_ASCII", 'database "crok"'), /en_US\.UTF-8/);
      return true;
    },
  );
});
