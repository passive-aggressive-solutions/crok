import { createServerFn } from "@tanstack/react-start";
import { hostname } from "node:os";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { migrationStatus } from "@/lib/db-diagnostics-core";
import { isConfigured } from "../../scripts/config-registry.mjs";
import { BUILD_INFO } from "@/lib/build-info.generated";
import {
  commitsFromGithubCompare,
  crokCommitBase,
  environmentLabel,
  shortSha,
  sortSteps,
  type ShippedCommit,
} from "@/lib/deploys-core";
import { environmentName, instantIso, parseBuildInfo } from "../../scripts/deploy-record-core.mjs";

async function assertOps(userId: string) {
  const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
  await assertDiagnosticsRead(userId);
}

export type DeployStepRow = {
  name: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  log: string;
};

export type DeploySummary = {
  id: string;
  environment: string;
  sha: string;
  shortSha: string;
  version: string;
  buildTime: string | null;
  startedBy: string;
  source: string;
  triggerRef: string;
  startedAt: string;
  finishedAt: string | null;
  result: string;
  steps: { name: string; status: string }[];
};

export type DeployBoard = {
  environment: string;
  environmentLabel: string;
  version: {
    sha: string;
    shortSha: string;
    buildTime: string | null;
    deployTime: string | null;
    version: string;
  };
  /** Commits baked into this build. Empty when the build did not record any. */
  shipped: ShippedCommit[];
  running: (DeploySummary & { stepsFull: DeployStepRow[] }) | null;
  history: DeploySummary[];
  migrations: {
    applied: { name: string; appliedAt: string }[];
    pending: string[];
    error: string | null;
  };
  /** null hides the section (no token, or GitHub could not be read). */
  pendingCommits: ShippedCommit[] | null;
  historyError: string | null;
  /** Commit link prefix. The page does not invent a host. */
  commitBase: string;
};

/**
 * UTC ISO with Z. Zone-less text is UTC, not the server's zone. Date.parse of
 * `2026-10-22 16:24:00` on an America/New_York process is 20:24 UTC, four hours
 * ahead of the instant a UTC session stored.
 */
function iso(value: unknown): string | null {
  return instantIso(value);
}

function asText(value: unknown): string {
  return value == null ? "" : String(value);
}

function bundledInfo() {
  return parseBuildInfo(JSON.stringify(BUILD_INFO));
}

async function installedInfo() {
  const bundled = bundledInfo();
  try {
    const { readFileSync } = await import("node:fs");
    const disk = readFileSync("/opt/crok/build-info.json", "utf8");
    const parsed = parseBuildInfo(disk);
    if (parsed.sha) return parsed;
  } catch {
    // Dev and preview have no installed package file. The bundle is the record.
  }
  return bundled;
}

let githubCache: { sha: string; at: number; commits: ShippedCommit[] | null } | null = null;

async function pendingOnMain(sha: string): Promise<ShippedCommit[] | null> {
  const token = process.env.CROK_GITHUB_TOKEN;
  if (!sha || !isConfigured(token)) return null;
  const now = Date.now();
  if (githubCache && githubCache.sha === sha && now - githubCache.at < 60_000)
    return githubCache.commits;
  let commits: ShippedCommit[] | null = null;
  try {
    const response = await fetch(
      `https://api.github.com/repos/passive-aggressive-solutions/crok/compare/${sha}...main`,
      {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "crok-deploys",
          "x-github-api-version": "2022-11-28",
        },
        signal: AbortSignal.timeout(8000),
      },
    );
    if (response.ok) commits = commitsFromGithubCompare(await response.json());
  } catch {
    commits = null;
  }
  githubCache = { sha, at: now, commits };
  return commits;
}

type DeployDb = {
  id: string | number;
  environment: string;
  sha: string;
  short_sha: string;
  version: string;
  build_time: unknown;
  started_by: string;
  source: string;
  trigger_ref: string;
  started_at: unknown;
  finished_at: unknown;
  result: string;
};

function summaryFrom(row: DeployDb, steps: { name: string; status: string }[]): DeploySummary {
  const sha = asText(row.sha);
  return {
    id: String(row.id),
    environment: asText(row.environment),
    sha,
    shortSha: asText(row.short_sha) || shortSha(sha),
    version: asText(row.version),
    buildTime: iso(row.build_time),
    startedBy: asText(row.started_by),
    source: asText(row.source),
    triggerRef: asText(row.trigger_ref),
    startedAt: iso(row.started_at) ?? new Date(0).toISOString(),
    finishedAt: iso(row.finished_at),
    result: asText(row.result),
    steps,
  };
}

export const getDeploysBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<DeployBoard> => {
    await assertOps(context.userId);
    const info = await installedInfo();
    const environment = environmentName(process.env.CROK_DEPLOY_ENV, hostname());
    const migrations = await readMigrations();
    let history: DeploySummary[] = [];
    let running: DeployBoard["running"] = null;
    let historyError: string | null = null;
    let deployTime: string | null = null;
    try {
      const sql = await getSql();
      const rows = await sql.query<DeployDb>(
        `select id, environment, sha, short_sha, version, build_time, started_by, source, trigger_ref,
                started_at, finished_at, result
         from deploys
         order by started_at desc
         limit 30`,
      );
      const ids = rows.map((r) => String(r.id));
      const stepRows = ids.length
        ? await sql.query<{ deploy_id: string | number; name: string; status: string }>(
            `select deploy_id, name, status from deploy_steps where deploy_id = any($1::bigint[]) order by id`,
            [ids],
          )
        : [];
      const byDeploy = new Map<string, { name: string; status: string }[]>();
      for (const step of stepRows) {
        const key = String(step.deploy_id);
        const list = byDeploy.get(key) ?? [];
        list.push({ name: step.name, status: step.status });
        byDeploy.set(key, list);
      }
      history = rows.map((row) => summaryFrom(row, sortSteps(byDeploy.get(String(row.id)) ?? [])));
      const latestOk = history.find((row) => row.result === "ok");
      deployTime = latestOk?.finishedAt ?? latestOk?.startedAt ?? null;
      const live = history.find((row) => row.result === "running");
      if (live) {
        const full = await sql.query<{
          name: string;
          status: string;
          started_at: unknown;
          finished_at: unknown;
          log: string;
        }>(
          `select name, status, started_at, finished_at, log from deploy_steps where deploy_id = $1 order by id`,
          [live.id],
        );
        running = {
          ...live,
          stepsFull: sortSteps(
            full.map((step) => ({
              name: step.name,
              status: step.status,
              startedAt: iso(step.started_at) ?? live.startedAt,
              finishedAt: iso(step.finished_at),
              log: step.log ?? "",
            })),
          ),
        };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      historyError = /deploys|42P01|does not exist/i.test(message)
        ? "Deploy history starts after migration 0101 is applied."
        : "Deploy history could not be read.";
    }
    const pendingCommits = await pendingOnMain(info.sha);
    return {
      environment,
      environmentLabel: environmentLabel(environment),
      version: {
        sha: info.sha,
        shortSha: info.shortSha,
        buildTime: iso(info.buildTime),
        deployTime,
        version: info.version,
      },
      shipped: info.commits,
      running,
      history,
      migrations,
      pendingCommits,
      historyError,
      commitBase: crokCommitBase(),
    };
  });

export const getDeployDetail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.string().regex(/^[1-9][0-9]{0,17}$/) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertOps(context.userId);
    const sql = await getSql();
    const steps = await sql.query<{
      name: string;
      status: string;
      started_at: unknown;
      finished_at: unknown;
      log: string;
    }>(
      `select name, status, started_at, finished_at, log from deploy_steps where deploy_id = $1 order by id`,
      [data.id],
    );
    const shippedRows = await sql.query<{ shipped: unknown }>(
      `select shipped from deploys where id = $1`,
      [data.id],
    );
    const shipped = Array.isArray(shippedRows[0]?.shipped)
      ? (shippedRows[0].shipped as ShippedCommit[])
      : [];
    return {
      steps: sortSteps(
        steps.map((step) => ({
          name: step.name,
          status: step.status,
          startedAt: iso(step.started_at) ?? "",
          finishedAt: iso(step.finished_at),
          log: step.log ?? "",
        })),
      ),
      shipped: shipped.filter((item) => item && typeof item.sha === "string"),
    };
  });

async function readMigrations(): Promise<DeployBoard["migrations"]> {
  const repo = Object.keys(
    import.meta.glob("/migrations/*.sql", { query: "?raw", import: "default" }),
  ).map((p) => p.split("/").pop() ?? p);
  try {
    const sql = await getSql();
    const rows = await sql.query<{ name: string; applied_at: unknown }>(
      "select name, applied_at from _migrations order by name",
    );
    const applied = rows.map((row) => ({ name: row.name, appliedAt: iso(row.applied_at) ?? "" }));
    const status = migrationStatus(
      applied.map((row) => row.name),
      repo,
    );
    return { applied, pending: status.pending, error: null };
  } catch {
    return {
      applied: [],
      pending: [...repo].sort(),
      error: "Applied migrations could not be read.",
    };
  }
}
