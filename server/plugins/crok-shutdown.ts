/**
 * Production node-server hook. Nitro loads plugins before srvx listens, so
 * the listen patch sees the HTTP server. Dev (`vite dev`) does not load this.
 */
import { installHttpShutdown } from "../../src/lib/shutdown.ts";

export default function crokShutdown(): void {
  installHttpShutdown({ closeResources: closeServerResources });
}

async function closeOne(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[crok] shutdown resource: ${message}`);
  }
}

/** Timers first, then pools, so a tick cannot open a new connection. */
async function closeServerResources(): Promise<void> {
  await closeOne(async () => {
    const { stopDependencyPoll } = await import("../../src/lib/dependencies/health.ts");
    stopDependencyPoll();
  });
  await closeOne(async () => {
    const { stopAlertPoll } = await import("../../src/lib/alerts.server.ts");
    stopAlertPoll();
  });
  await closeOne(async () => {
    const { stopEstimatingUploadSweep } = await import("../../src/lib/estimating-workbook-run.ts");
    stopEstimatingUploadSweep();
  });
  await closeOne(async () => {
    const { stopLxcMetricSweep } = await import("../../src/lib/pipeline-snapshots.ts");
    stopLxcMetricSweep();
  });
  await closeOne(async () => {
    const { closeDbPools } = await import("../../src/lib/db.ts");
    await closeDbPools();
  });
  await closeOne(async () => {
    const { closeAuthPool } = await import("../../src/lib/auth/server.ts");
    await closeAuthPool();
  });
  await closeOne(async () => {
    const { closeAiLockPool } = await import("../../src/lib/ai-lock.ts");
    await closeAiLockPool();
  });
  await closeOne(async () => {
    const { closeSeekerPool } = await import("../../src/lib/seeker/auth.server.ts");
    await closeSeekerPool();
  });
}
