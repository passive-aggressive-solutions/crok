// SIGTERM must exit the web server and the job worker. A keep-alive client
// and a request that never ends used to hold the process until SIGKILL.
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import http from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { shutdownDeadlineMs } from "../src/lib/shutdown.ts";

const root = join(import.meta.dirname, "..");

function childEnv(extra) {
  const env = { ...process.env, ...extra };
  delete env.DATABASE_URL;
  return env;
}

function spawnFixture(script, extra, args = []) {
  const child = spawn(process.execPath, ["--experimental-strip-types", script, ...args], {
    cwd: root,
    env: childEnv(extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return {
    child,
    text: () => ({ stdout, stderr }),
  };
}

async function waitReady(child, text, wantPort) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const line = text().stdout.split("\n").find((row) => row.startsWith("ready"));
    if (line) {
      const port = Number(line.slice(5).trim());
      if (!wantPort) return 0;
      if (port > 0) return port;
    }
    if (child.exitCode != null) {
      throw new Error(`fixture exited early ${child.exitCode}\n${text().stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`fixture did not become ready\n${text().stderr}`);
}

function httpGet(port, path, agent) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port, path, agent }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
      res.on("close", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
  });
}

/** Open a stream and resolve once the first byte arrives. Returns the close time setter. */
function openStream(port, path, headers) {
  const closed = { at: 0, bytes: 0 };
  const req = http.get({ hostname: "127.0.0.1", port, path, headers }, (res) => {
    res.on("data", () => {
      closed.bytes += 1;
    });
    const mark = () => {
      if (!closed.at) closed.at = Date.now();
    };
    res.on("end", mark);
    res.on("close", mark);
  });
  req.on("error", () => {
    if (!closed.at) closed.at = Date.now();
  });
  return { req, closed };
}

async function until(check, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting");
}

async function signalAndWait(child, signals) {
  const marked = Date.now();
  for (const wait of signals) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    process.kill(child.pid, "SIGTERM");
  }
  const killer = setTimeout(() => child.kill("SIGKILL"), 8_000);
  const [code, signal] = await once(child, "exit");
  clearTimeout(killer);
  return { code, signal, elapsed: Date.now() - marked };
}

test("shutdown deadline parses milliseconds and caps under the unit stop timeout", () => {
  assert.equal(shutdownDeadlineMs({}), 10_000);
  assert.equal(shutdownDeadlineMs({ CROK_SHUTDOWN_DEADLINE_MS: "" }), 10_000);
  assert.equal(shutdownDeadlineMs({ CROK_SHUTDOWN_DEADLINE_MS: "nope" }), 10_000);
  assert.equal(shutdownDeadlineMs({ CROK_SHUTDOWN_DEADLINE_MS: "0" }), 10_000);
  assert.equal(shutdownDeadlineMs({ CROK_SHUTDOWN_DEADLINE_MS: "1500" }), 1500);
  assert.equal(shutdownDeadlineMs({ CROK_SHUTDOWN_DEADLINE_MS: "999999" }), 55_000);
});

test("web server SIGTERM drops an idle keep-alive socket and exits before the deadline", async () => {
  const fix = spawnFixture("scripts/shutdown-http-fixture.mjs", { CROK_SHUTDOWN_DEADLINE_MS: "8000" });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const port = await waitReady(fix.child, fix.text, true);
    assert.equal(await httpGet(port, "/ok", agent), 200);
    const result = await signalAndWait(fix.child, [0]);
    const log = fix.text().stderr;
    assert.equal(result.code, 0, log);
    assert.equal(result.signal, null, log);
    assert.ok(result.elapsed < 1_500, `exited in ${result.elapsed}ms\n${log}`);
    assert.match(log, /\[crok\] shutdown phase=signal signal=SIGTERM/);
    assert.match(log, /phase=close-idle elapsed=\d+ms/);
    assert.match(log, /phase=exit code=0 elapsed=\d+ms/);
    assert.doesNotMatch(log, /deadline exceeded/);
    assert.doesNotMatch(log, /phase=force/);
  } finally {
    agent.destroy();
    if (fix.child.exitCode == null) fix.child.kill("SIGKILL");
  }
});

test("web server SIGTERM finishes or force-closes a hung request and an SSE stream", async () => {
  const fix = spawnFixture("scripts/shutdown-http-fixture.mjs", { CROK_SHUTDOWN_DEADLINE_MS: "1200" });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const port = await waitReady(fix.child, fix.text, true);
    assert.equal(await httpGet(port, "/ok", agent), 200);
    const slow = openStream(port, "/slow");
    const sse = openStream(port, "/events", { accept: "text/event-stream" });
    await until(() => sse.closed.bytes > 0, 1_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const signalAt = Date.now();
    const result = await signalAndWait(fix.child, [0]);
    const log = fix.text().stderr;
    assert.equal(result.code, 0, log);
    assert.equal(result.signal, null, log);
    assert.ok(result.elapsed > 300, `exited too fast (${result.elapsed}ms); in-flight work was not drained\n${log}`);
    assert.ok(result.elapsed < 3_000, `exited in ${result.elapsed}ms\n${log}`);
    assert.match(log, /phase=close-idle/);
    assert.match(log, /phase=close-long/);
    assert.match(log, /phase=force|deadline exceeded/);
    if (sse.closed.at) assert.ok(sse.closed.at - signalAt < 1_000, `sse closed ${sse.closed.at - signalAt}ms after SIGTERM`);
    slow.req.destroy();
    sse.req.destroy();
  } finally {
    agent.destroy();
    if (fix.child.exitCode == null) fix.child.kill("SIGKILL");
  }
});

test("a second SIGTERM exits the web server immediately", async () => {
  const fix = spawnFixture("scripts/shutdown-http-fixture.mjs", { CROK_SHUTDOWN_DEADLINE_MS: "8000" });
  try {
    const port = await waitReady(fix.child, fix.text, true);
    const slow = openStream(port, "/slow");
    await new Promise((resolve) => setTimeout(resolve, 30));
    const result = await signalAndWait(fix.child, [0, 40]);
    const log = fix.text().stderr;
    assert.equal(result.code, 0, log);
    assert.ok(result.elapsed < 800, `second signal took ${result.elapsed}ms\n${log}`);
    assert.match(log, /second signal=SIGTERM; exiting now/);
    slow.req.destroy();
  } finally {
    if (fix.child.exitCode == null) fix.child.kill("SIGKILL");
  }
});

test("worker SIGTERM releases an in-flight job and exits within the deadline", async () => {
  const fix = spawnFixture("scripts/shutdown-worker-fixture.mjs", { CROK_SHUTDOWN_DEADLINE_MS: "3000" });
  try {
    await waitReady(fix.child, fix.text, false);
    const result = await signalAndWait(fix.child, [0]);
    const log = fix.text().stderr;
    assert.equal(result.code, 0, log);
    assert.equal(result.signal, null, log);
    assert.ok(result.elapsed > 400, `released the job immediately (${result.elapsed}ms); in-flight work was not given the drain window\n${log}`);
    assert.ok(result.elapsed < 4_500, `exited in ${result.elapsed}ms\n${log}`);
    assert.match(log, /\[crok-worker\] shutdown phase=signal signal=SIGTERM/);
    assert.match(log, /\[crok-worker\] claiming stopped/);
    assert.match(log, /phase=release/);
    assert.match(log, /in-flight released/);
    assert.match(log, /phase=close-resources/);
    assert.match(log, /phase=exit code=0/);
    assert.doesNotMatch(log, /deadline exceeded/);
  } finally {
    if (fix.child.exitCode == null) fix.child.kill("SIGKILL");
  }
});

test("worker SIGTERM lets a finished job exit without waiting out the deadline", async () => {
  const fix = spawnFixture("scripts/shutdown-worker-fixture.mjs", { CROK_SHUTDOWN_DEADLINE_MS: "8000" }, ["finish"]);
  try {
    await waitReady(fix.child, fix.text, false);
    const result = await signalAndWait(fix.child, [0]);
    const log = fix.text().stderr;
    assert.equal(result.code, 0, log);
    assert.ok(result.elapsed < 1_500, `exited in ${result.elapsed}ms\n${log}`);
    assert.match(log, /claiming stopped/);
    assert.match(log, /phase=exit code=0/);
    assert.doesNotMatch(log, /in-flight released/);
    assert.doesNotMatch(log, /deadline exceeded/);
  } finally {
    if (fix.child.exitCode == null) fix.child.kill("SIGKILL");
  }
});

test("a second SIGTERM exits the worker immediately", async () => {
  const fix = spawnFixture("scripts/shutdown-worker-fixture.mjs", { CROK_SHUTDOWN_DEADLINE_MS: "8000" });
  try {
    await waitReady(fix.child, fix.text, false);
    const result = await signalAndWait(fix.child, [0, 40]);
    const log = fix.text().stderr;
    assert.equal(result.code, 0, log);
    assert.ok(result.elapsed < 800, `second signal took ${result.elapsed}ms\n${log}`);
    assert.match(log, /second signal=SIGTERM; exiting now/);
    assert.match(log, /claiming stopped/);
  } finally {
    if (fix.child.exitCode == null) fix.child.kill("SIGKILL");
  }
});

test("the deb units and the process entries arm this shutdown", () => {
  const worker = readFileSync(join(root, "scripts/crok-worker.mjs"), "utf8");
  assert.match(worker, /installWorkerShutdown\(\{ runner, pool \}\)/);
  assert.match(worker, /allowExitOnIdle: true/);
  assert.doesNotMatch(worker, /if \(stopping\) return/);
  const plugin = readFileSync(join(root, "server/plugins/crok-shutdown.ts"), "utf8");
  assert.match(plugin, /installHttpShutdown/);
  assert.match(plugin, /closeDbPools/);
  for (const unit of ["packaging/systemd/crok.service", "packaging/systemd/crok-worker.service"]) {
    const text = readFileSync(join(root, unit), "utf8");
    assert.match(text, /^TimeoutStopSec=60$/m, unit);
    assert.match(text, /^KillSignal=SIGTERM$/m, unit);
    assert.match(text, /^KillMode=control-group$/m, unit);
  }
});

test("web server SIGTERM force-closes a stuck ordinary request after the 2s drain grace, not the 10s deadline", async () => {
  const fix = spawnFixture("scripts/shutdown-http-fixture.mjs", {});
  try {
    const port = await waitReady(fix.child, fix.text, true);
    const slow = openStream(port, "/slow");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const result = await signalAndWait(fix.child, [0]);
    const log = fix.text().stderr;
    assert.equal(result.code, 0, log);
    assert.ok(result.elapsed >= 1_800, `exited in ${result.elapsed}ms; ordinary in-flight work got no grace\n${log}`);
    assert.ok(result.elapsed < 4_000, `exited in ${result.elapsed}ms; waited toward the 10s deadline\n${log}`);
    // Date.now() truncates, so a 2000 ms drain grace can log as 1999 ms. Accept the
    // grace with a little slack either way instead of a digit pattern.
    const force = log.match(/phase=force inflight-after=(\d+)ms/);
    assert.ok(force, `no force phase in the log\n${log}`);
    const after = Number(force[1]);
    assert.ok(after >= 1_900 && after < 4_000, `inflight-after=${after}ms, expected about the 2s drain grace\n${log}`);
    slow.req.destroy();
  } finally {
    if (fix.child.exitCode == null) fix.child.kill("SIGKILL");
  }
});
