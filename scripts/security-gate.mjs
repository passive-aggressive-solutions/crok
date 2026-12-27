/**
 * Run Semgrep, OSV-Scanner, and Gitleaks, then fail only on a high or
 * critical finding that is not already in .github/security/baseline.json.
 * Gitleaks suppressions live in .gitleaks.toml. Any leak that still comes
 * back fails the job. Medium and low results are printed and do not fail.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const baselinePath = join(repoRoot, ".github/security/baseline.json");
const SHA = /^[0-9a-f]{40}$/i;

export const FAIL_SEVERITIES = new Set(["CRITICAL", "HIGH", "ERROR"]);

export const SEMGREP_CONFIGS = [
  "p/typescript",
  "p/javascript",
  "p/react",
  "p/nodejs",
  "p/secrets",
  "p/owasp-top-ten",
];

export const SCAN_DIRS = ["src", "server", "scripts", "packaging", "infra", "ops"];

/**
 * A change to any of these makes a pull request run the full Semgrep scan,
 * because it changes how or what the scan decides.
 */
export const FULL_SCAN_PATHS = [
  "scripts/security-gate.mjs",
  "scripts/security-tools.sh",
  ".semgrepignore",
  ".github/security/",
];

/** More changed files than this and a full scan is as cheap as listing them. */
export const MAX_CHANGED_SEMGREP_FILES = 400;

/**
 * What Semgrep scans. A push to main, a manual run, or anything unexpected scans
 * every directory. A pull request scans only the files it changed under the scan
 * directories. Findings are compared with the baseline per rule and file, so a
 * smaller scan can only report fewer findings, never new ones for untouched files.
 * @param {{ event: string, changed: string[] | null }} input
 * @returns {{ mode: "full" | "changed" | "none", targets: string[], reason: string }}
 */
export function semgrepTargets({ event, changed }) {
  if (event !== "pull_request") return { mode: "full", targets: SCAN_DIRS, reason: "not a pull request" };
  if (!Array.isArray(changed)) return { mode: "full", targets: SCAN_DIRS, reason: "changed files unknown" };
  const files = changed.map((file) => String(file).replaceAll("\\", "/").replace(/^\.\//, "")).filter(Boolean);
  const gate = files.find((file) => FULL_SCAN_PATHS.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry)));
  if (gate) return { mode: "full", targets: SCAN_DIRS, reason: `${gate} changed` };
  const inScope = files.filter(
    (file) => SCAN_DIRS.some((dir) => file.startsWith(`${dir}/`)) && !file.includes("/node_modules/"),
  );
  if (inScope.length > MAX_CHANGED_SEMGREP_FILES) {
    return { mode: "full", targets: SCAN_DIRS, reason: `${inScope.length} changed files` };
  }
  if (inScope.length === 0) return { mode: "none", targets: [], reason: "no changed file under the scan directories" };
  return { mode: "changed", targets: inScope, reason: `${inScope.length} changed file(s)` };
}

/** Files a pull request added, copied, modified or renamed, against its merge base. Null when git cannot say. */
export function changedFiles(base) {
  if (!SHA.test(base || "")) return null;
  const out = spawnSync("git", ["diff", "--name-only", "-z", "--diff-filter=ACMR", `${base}...HEAD`], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (out.error || out.status !== 0) return null;
  return out.stdout.split("\0").filter(Boolean);
}

const SEVERITY_RANK = {
  CRITICAL: 4,
  HIGH: 3,
  ERROR: 3,
  MODERATE: 2,
  MEDIUM: 2,
  WARNING: 2,
  LOW: 1,
  INFO: 0,
};

export function isFailSeverity(severity) {
  return FAIL_SEVERITIES.has(String(severity || "").toUpperCase());
}

export function repoRelative(path) {
  const text = String(path || "").replaceAll("\\", "/");
  if (!text) return "";
  const stripped = text.replace(/^\.\//, "");
  if (isAbsolute(stripped)) {
    const rel = relative(repoRoot, stripped).replaceAll("\\", "/");
    return rel.startsWith("..") ? stripped : rel;
  }
  return stripped;
}

function scoreSeverity(score) {
  const value = Number(score);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 9) return "CRITICAL";
  if (value >= 7) return "HIGH";
  if (value >= 4) return "MEDIUM";
  return "LOW";
}

function higherSeverity(label, score) {
  const fromLabel = String(label || "").toUpperCase();
  const fromScore = scoreSeverity(score);
  const labelRank = SEVERITY_RANK[fromLabel] ?? -1;
  const scoreRank = SEVERITY_RANK[fromScore] ?? -1;
  if (labelRank >= scoreRank && fromLabel) return fromLabel;
  return fromScore || fromLabel || "UNKNOWN";
}

export function semgrepFindings(report) {
  const rows = Array.isArray(report?.results) ? report.results : [];
  return dedupe(
    rows.map((row) => ({
      tool: "semgrep",
      severity: String(row.extra?.severity || "").toUpperCase(),
      rule: row.check_id || "",
      path: repoRelative(row.path),
      line: row.start?.line || 0,
    })),
    (item) => `${item.rule}\t${item.path}\t${item.line}`,
  );
}

export function osvFindings(report) {
  const out = [];
  const seen = new Set();
  for (const result of report?.results || []) {
    const file = repoRelative(result.source?.path || "package-lock.json");
    for (const pkg of result.packages || []) {
      const name = pkg.package?.name || "";
      const version = pkg.package?.version || "";
      const scores = new Map();
      for (const group of pkg.groups || []) {
        const score = Number(group.max_severity);
        for (const id of group.ids || []) scores.set(id, score);
      }
      for (const vuln of pkg.vulnerabilities || []) {
        const id = vuln.id || "";
        const key = `${id}\t${name}\t${version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          tool: "osv",
          severity: higherSeverity(vuln.database_specific?.severity, scores.get(id)),
          id,
          package: name,
          version,
          path: file,
          summary: String(vuln.summary || "").split("\n")[0],
        });
      }
    }
  }
  return out;
}

export function gitleaksFindings(report) {
  const rows = Array.isArray(report) ? report : [];
  return rows.map((row) => ({
    tool: "gitleaks",
    severity: "HIGH",
    rule: row.RuleID || "",
    path: repoRelative(row.File),
    line: row.StartLine || 0,
  }));
}

export function findingKey(item) {
  if (item.tool === "osv") return `osv\t${item.id}\t${item.package}\t${item.version}`;
  return `semgrep\t${item.rule}\t${item.path}`;
}

function countBy(items) {
  const map = new Map();
  for (const item of items) {
    const key = findingKey(item);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

function dedupe(items, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** High or critical results whose count is above the baseline. */
export function unexpectedHigh(current, baseline) {
  const base = countBy(baseline.filter((item) => isFailSeverity(item.severity)));
  const cur = countBy(current.filter((item) => isFailSeverity(item.severity)));
  const fresh = [];
  for (const [key, count] of cur) {
    const allowed = base.get(key) || 0;
    if (count > allowed) fresh.push({ key, count, allowed });
  }
  fresh.sort((a, b) => a.key.localeCompare(b.key));
  return fresh;
}

export function gitLogOpts({ event, base, before }) {
  if (event === "pull_request") {
    if (!SHA.test(base || "")) throw new Error("pull request base is not a commit");
    return `${base}..HEAD`;
  }
  if (event === "push" && before && !/^0+$/.test(before)) {
    if (!SHA.test(before)) throw new Error("push parent is not a commit");
    return `${before}..HEAD`;
  }
  return "-1";
}

export function loadBaseline(path = baselinePath) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  return {
    semgrep: (raw.semgrep || []).map((item) => ({ ...item, tool: "semgrep" })),
    osv: (raw.osv || []).map((item) => ({ ...item, tool: "osv" })),
    gitleaks: raw.gitleaks || [],
  };
}

export function decide(report, baseline) {
  const semgrep = semgrepFindings(report.semgrep);
  const osv = osvFindings(report.osv);
  const leaks = gitleaksFindings(report.gitleaks);
  const fresh = unexpectedHigh([...semgrep, ...osv], [...baseline.semgrep, ...baseline.osv]);
  return {
    fresh,
    leaks,
    semgrep,
    osv,
    fail: fresh.length > 0 || leaks.length > 0,
  };
}

function toolBin() {
  const base = process.env.RUNNER_TOOL_CACHE
    ? join(process.env.RUNNER_TOOL_CACHE, "crok-security", "bin")
    : join(repoRoot, ".cache", "crok-security", "bin");
  return base;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function run(cmd, args, timeoutMs) {
  const started = Date.now();
  const result = runTool(cmd, args, timeoutMs);
  console.log("::notice::" + cmd + " took " + ((Date.now() - started) / 1000).toFixed(1) + " s");
  return result;
}

function runTool(cmd, args, timeoutMs) {
  return spawnSync(cmd, args, {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
    env: {
      ...process.env,
      PATH: `${toolBin()}:${process.env.PATH || ""}`,
      SEMGREP_SEND_METRICS: "off",
      SEMGREP_ENABLE_VERSION_CHECK: "0",
    },
  });
}

function requireOk(result, name) {
  if (result.error) {
    throw new Error(`${name} did not finish: ${result.error.message}`);
  }
  if (result.status !== 0 && result.status !== 1) {
    const detail = `${result.stderr || ""}\n${result.stdout || ""}`.trim().slice(-2000);
    throw new Error(`${name} exited ${result.status}${detail ? `\n${detail}` : ""}`);
  }
}

function reportOrThrow(result, name, path, empty) {
  requireOk(result, name);
  const report = readJson(path);
  if (report == null) {
    if (result.status === 0) return empty;
    throw new Error(`${name} exited ${result.status} without a report`);
  }
  return report;
}

function printDecision(decision) {
  const highSemgrep = decision.semgrep.filter((item) => isFailSeverity(item.severity)).length;
  const lowSemgrep = decision.semgrep.length - highSemgrep;
  const highOsv = decision.osv.filter((item) => isFailSeverity(item.severity)).length;
  const lowOsv = decision.osv.length - highOsv;
  console.log(`semgrep high or critical: ${highSemgrep} (below the bar: ${lowSemgrep})`);
  console.log(`osv high or critical: ${highOsv} (below the bar: ${lowOsv})`);
  console.log(`gitleaks new: ${decision.leaks.length}`);
  for (const item of decision.fresh) {
    console.log(`::error::new high or critical finding ${item.key} count ${item.count} baseline ${item.allowed}`);
  }
  for (const leak of decision.leaks) {
    console.log(`::error::new credential finding ${leak.rule} ${leak.path}:${leak.line}`);
  }
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

function main() {
  const baseline = loadBaseline();
  const range = gitLogOpts({
    event: process.env.SECURITY_EVENT || "",
    base: process.env.SECURITY_BASE || "",
    before: process.env.SECURITY_BEFORE || "",
  });
  const dir = mkdtempSync(join(tmpdir(), "crok-security-"));
  const semgrepOut = join(dir, "semgrep.json");
  const osvOut = join(dir, "osv.json");
  const leaksOut = join(dir, "gitleaks.json");
  try {
    const scope = semgrepTargets({
      event: process.env.SECURITY_EVENT || "",
      changed: process.env.SECURITY_EVENT === "pull_request" ? changedFiles(process.env.SECURITY_BASE || "") : null,
    });
    console.log(`semgrep scope: ${scope.mode} (${scope.reason})`);
    const semgrep =
      scope.mode === "none"
        ? { status: 0 }
        : run(
      "semgrep",
      [
        "scan",
        "--metrics=off",
        "--disable-version-check",
        "--jobs",
        "1",
        "--max-memory",
        "1500",
        "--timeout",
        "10",
        "--timeout-threshold",
        "3",
        "--quiet",
        "--json",
        "--output",
        semgrepOut,
        ...SEMGREP_CONFIGS.flatMap((config) => ["--config", config]),
        ...scope.targets,
      ],
      15 * 60 * 1000,
    );
    const semgrepReport = scope.mode === "none" ? { results: [], errors: [] } : reportOrThrow(semgrep, "semgrep", semgrepOut, null);
    if (!semgrepReport) throw new Error("semgrep did not write a report");

    const osv = run(
      "osv-scanner",
      [
        "scan",
        "source",
        "-L",
        "package-lock.json",
        "--data-source",
        "native",
        "--format",
        "json",
        "--output-file",
        osvOut,
        "--verbosity",
        "error",
      ],
      5 * 60 * 1000,
    );
    const osvReport = reportOrThrow(osv, "osv-scanner", osvOut, null);
    if (!osvReport) throw new Error("osv-scanner did not write a report");

    const leaks = run(
      "gitleaks",
      [
        "git",
        ".",
        "--config",
        join(repoRoot, ".gitleaks.toml"),
        "--no-banner",
        "--no-color",
        "--redact",
        "--max-target-megabytes",
        "5",
        "--report-format",
        "json",
        "--report-path",
        leaksOut,
        "--log-opts",
        range,
      ],
      5 * 60 * 1000,
    );
    const leakReport = reportOrThrow(leaks, "gitleaks", leaksOut, []);

    const decision = decide(
      { semgrep: semgrepReport, osv: osvReport, gitleaks: leakReport },
      baseline,
    );
    console.log(`gitleaks range: ${range}`);
    printDecision(decision);
    if (decision.fail) process.exit(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (isDirectRun()) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
