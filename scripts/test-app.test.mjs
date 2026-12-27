import assert from "node:assert/strict";
import test from "node:test";
import { assertShardPartition, excludesFromArgv, filesForShard, scriptTests, shardFromArgv, srcTests, withoutExcluded } from "./test-app.mjs";

const all = [...scriptTests, ...srcTests];

test("three shards cover every app test once", () => {
  const parts = [1, 2, 3].map((i) => filesForShard(all, `${i}/3`));
  const flat = parts.flat();
  assert.equal(flat.length, all.length);
  assert.deepEqual([...flat].sort(), [...all].sort());
  for (const part of parts) assert.ok(part.length > 0);
  assertShardPartition(all, 3);
});

test("shards assign the longest files first", () => {
  const timings = { defaultMs: 1000, files: { a: 10, b: 9, c: 8, d: 1 } };
  const parts = [1, 2].map((i) => filesForShard(["d", "c", "b", "a"], `${i}/2`, timings));
  assert.deepEqual(parts[0], ["a", "d"]);
  assert.deepEqual(parts[1], ["b", "c"]);
  assertShardPartition(["a", "b", "c", "unknown"], 3, timings);
});

test("shard flags", () => {
  assert.equal(shardFromArgv(["--shard", "2/3"]), "2/3");
  assert.equal(shardFromArgv(["--shard=1/3"]), "1/3");
  assert.equal(shardFromArgv(["--test-shard", "3/3"]), "3/3");
  assert.equal(shardFromArgv(["--test-shard=2/4"]), "2/4");
  assert.equal(shardFromArgv(["--other"]), null);
  assert.throws(() => filesForShard(["a"], "0/2"));
  assert.throws(() => filesForShard(["a"], "3/2"));
  assert.throws(() => filesForShard(["a"], "nope"));
  assert.throws(() => shardFromArgv(["--shard"]));
  assert.deepEqual(excludesFromArgv(["--exclude", "scripts/schema-drift.test.mjs", "--shard", "1/3"]), [
    "scripts/schema-drift.test.mjs",
  ]);
  assert.deepEqual(excludesFromArgv(["--exclude=scripts/schema-drift.test.mjs"]), ["scripts/schema-drift.test.mjs"]);
  assert.throws(() => excludesFromArgv(["--exclude"]));
  assert.throws(() => excludesFromArgv(["--exclude", "--shard"]));
});

test("exclude drops a file before the shard split", () => {
  const drift = "scripts/schema-drift.test.mjs";
  const left = withoutExcluded(all, [drift]);
  assert.equal(left.includes(drift), false);
  assert.equal(left.length, all.length - 1);
  const parts = [1, 2, 3].map((i) => filesForShard(left, `${i}/3`));
  assert.equal(parts.flat().length, left.length);
  assert.deepEqual([...parts.flat()].sort(), [...left].sort());
  for (const part of parts) assert.equal(part.includes(drift), false);
  assert.throws(() => withoutExcluded(all, ["scripts/not-a-test.mjs"]));
});
