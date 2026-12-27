// LAN senders must name themselves. Cloudflare answers 403 error 1010 to Python-urllib.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

test("python senders set a CROK User-Agent", () => {
  const run = spawnSync("python3", [join(here, "crok_http_test.py")], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /user-agent ok/);
});

test("rack ping and the other curl posters name themselves and do not say BOSS", () => {
  const rack = readFileSync(join(here, "crok-rack-ping.sh"), "utf8");
  assert.match(rack, /CROK_DESK_URL:-https:\/\/crok\.us\.com/);
  assert.match(rack, /CROK-rack-ping\/1/);
  assert.match(rack, /\/etc\/crok-ingest\.env/);
  assert.match(rack, /CROK_RACK_HOSTS/);
  assert.match(rack, /watch\|Watch\|192\.0\.2\.160/);
  assert.doesNotMatch(rack, /192\.0\.2\.122/);
  assert.doesNotMatch(rack, /boss/i);
  const unit = readFileSync(join(here, "crok-rack-ping.service"), "utf8");
  assert.match(unit, /crok-rack-ping\.sh/);
  assert.doesNotMatch(unit, /boss/i);
  assert.match(readFileSync(join(here, "crok-gpu-push.sh"), "utf8"), /CROK-gpu-push\/1/);
  assert.match(readFileSync(join(here, "vertiv-ups-probe.sh"), "utf8"), /CROK-ups-probe\/1/);
  assert.match(readFileSync(join(here, "crok-storage-report.sh"), "utf8"), /CROK-storage-report\/1/);
});
