/**
 * Child process for the crok-worker SIGTERM test. The interval stands in for
 * graphile-worker's ref'd poll and LISTEN client. The held job is in-flight
 * work that must be released when it does not finish inside the deadline.
 */
import { writeSync } from "node:fs";
import { installWorkerShutdown } from "../src/lib/shutdown.ts";

const pin = setInterval(() => {}, 60_000);
let releaseJob = () => {};
const job = new Promise((resolve) => {
  releaseJob = () => resolve();
});

const runner = {
  async stop() {
    writeSync(2, "[crok-worker] claiming stopped\n");
    if (process.argv.includes("finish")) return;
    await job;
  },
  async kill() {
    writeSync(2, "[crok-worker] in-flight released\n");
    releaseJob();
  },
};

const pool = {
  async end() {
    clearInterval(pin);
  },
};

installWorkerShutdown({ runner, pool });
process.stdout.write("ready\n");
