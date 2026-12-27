import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MATH_COUNT_SQL, mathDoctor } from "./math-doctor.mjs";

const root = join(import.meta.dirname, "..");

test("the math report is read-only and stays quiet without a database url", async () => {
  assert.doesNotMatch(MATH_COUNT_SQL, /\b(insert|update|delete|truncate|drop|alter)\b/i);
  assert.match(MATH_COUNT_SQL, /zero_catalog/);
  assert.match(MATH_COUNT_SQL, /zero_sibling/);
  assert.match(MATH_COUNT_SQL, /dup_copy/);
  assert.match(MATH_COUNT_SQL, /zero_on_request/);
  const skipped = await mathDoctor({ DATABASE_URL: "configured" });
  assert.equal(skipped.fail, false);
  assert.equal(skipped.text, "");
  const none = await mathDoctor({});
  assert.equal(none.text, "");
});

test("crok doctor runs the math report and does not fail prod rows unless asked", () => {
  const doctor = readFileSync(join(root, "scripts/crok-doctor.mjs"), "utf8");
  assert.match(doctor, /mathDoctor/);
  assert.match(doctor, /--strict-math/);
  assert.match(doctor, /math\.fail/);
  const pack = readFileSync(join(root, "packaging/build-deb.sh"), "utf8");
  assert.match(pack, /math-doctor\.mjs/);
});
