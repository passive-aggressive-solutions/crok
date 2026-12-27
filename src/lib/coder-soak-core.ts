/**
 * Coder soak harness: canned edit tasks, failure classes, and the summary.
 * Pure code. `scripts/coder-soak.mjs` runs it on the coder container. The soak never
 * pushes to main, never opens a pull request, and never calls the CROK desk.
 */
import { redactSecrets } from "./coder-desk-core.ts";

export const SOAK_TIERS = ["fast", "heavy"] as const;
export type SoakTier = (typeof SOAK_TIERS)[number] | "big";
export const SOAK_ENGINES = ["aider", "opencode"] as const;
export type SoakEngine = (typeof SOAK_ENGINES)[number];

/** Minutes one soak run may take. Same budget idea as the runner: Heavy is slow. */
export const SOAK_TIMEOUT_MIN: Record<SoakTier, number> = { fast: 45, heavy: 150, big: 240 };

export type SoakKind = "cosmetic" | "single-file" | "multi-file";

export type SoakTask = {
  slug: string;
  kind: SoakKind;
  /** Files the engine may change. Anything else is a `wrong_files` failure. */
  files: readonly string[];
  /** Task text. `{id}` is replaced with the run id. */
  text: string;
  /** Test files to run in the check, after typecheck. */
  tests: readonly string[];
  /** Exact content checks: path and a pattern that must match after the run. */
  expect: readonly { path: string; pattern: string }[];
};

/**
 * Small edits against files that change rarely. Each one is checked by
 * content, so a model that claims success without editing fails.
 */
export const SOAK_TASKS: readonly SoakTask[] = [
  {
    slug: "doc-line",
    kind: "cosmetic",
    files: ["docs/ui-reuse.md"],
    text: "Edit only docs/ui-reuse.md. Add this exact line as the last line of the file, after a blank line: <!-- soak {id} -->\nDo not change any other line or file.",
    tests: [],
    expect: [{ path: "docs/ui-reuse.md", pattern: "\\n<!-- soak {id} -->\\n?$" }],
  },
  {
    slug: "jsdoc-line",
    kind: "single-file",
    files: ["src/lib/coder-tier.ts"],
    text: "Edit only src/lib/coder-tier.ts. Directly above the line that starts with `export function cleanTier`, add this exact line: /** Soak marker {id}. */\nDo not change any other line or file. Run npm run typecheck.",
    tests: [],
    expect: [{ path: "src/lib/coder-tier.ts", pattern: "/\\*\\* Soak marker {id}\\. \\*/\\nexport function cleanTier" }],
  },
  {
    slug: "two-comments",
    kind: "multi-file",
    files: ["src/lib/coder-tier.ts", "src/lib/coder-skills.ts"],
    text: "Edit only src/lib/coder-tier.ts and src/lib/coder-skills.ts. Make this exact line the first line of each of those two files: // soak {id}\nKeep every existing line below it unchanged. Do not change any other file. Run npm run typecheck.",
    tests: [],
    expect: [
      { path: "src/lib/coder-tier.ts", pattern: "^// soak {id}\\n" },
      { path: "src/lib/coder-skills.ts", pattern: "^// soak {id}\\n" },
    ],
  },
  {
    slug: "new-helper",
    kind: "multi-file",
    files: ["src/lib/soak/soak-{id}.ts", "src/lib/soak/soak-{id}.test.ts"],
    text: [
      "Create exactly two new files and change nothing else.",
      "1) src/lib/soak/soak-{id}.ts exporting: export function soakAdd(a: number, b: number): number { return a + b; }",
      "2) src/lib/soak/soak-{id}.test.ts using node:test and node:assert/strict that imports soakAdd from \"./soak-{id}.ts\" and asserts soakAdd(2, 3) is 5.",
      "Run npm run typecheck and node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test src/lib/soak/soak-{id}.test.ts",
    ].join("\n"),
    tests: ["src/lib/soak/soak-{id}.test.ts"],
    expect: [{ path: "src/lib/soak/soak-{id}.ts", pattern: "export function soakAdd\\(" }],
  },
];

const RUN_ID = /^[0-9a-f]{8}$/;

export function soakRunId(random: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < 8; i += 1) out += Math.floor(random() * 16).toString(16);
  return out;
}

/** Local-only branch. Never `main`, never a `coder/` desk branch. */
export function soakBranch(id: string): string | null {
  return RUN_ID.test(id) ? `soak/${id}` : null;
}

export function fillTask(task: SoakTask, id: string): SoakTask {
  if (!RUN_ID.test(id)) throw new Error("Bad soak id.");
  const sub = (value: string) => value.replaceAll("{id}", id);
  return {
    ...task,
    files: task.files.map(sub),
    text: sub(task.text),
    tests: task.tests.map(sub),
    expect: task.expect.map((row) => ({ path: sub(row.path), pattern: sub(row.pattern) })),
  };
}

/** Replace the desk branch line in a runner prompt with the soak branch. */
export function soakPrompt(prompt: string, branch: string): string {
  return prompt.replace(/^You are already on branch \S+\. Stay on that branch\./m, `You are already on branch ${branch}. Stay on that branch.`);
}

export type SoakPick = { tier: SoakTier; engine: SoakEngine; task: SoakTask };

/**
 * Next run from the count of runs so far. Tiers alternate first, so Fast and
 * Heavy each get every other run; engines and tasks rotate under that.
 */
export function pickSoakRun(n: number, tiers: readonly SoakTier[], engines: readonly SoakEngine[], tasks: readonly SoakTask[] = SOAK_TASKS): SoakPick {
  if (!tiers.length || !engines.length || !tasks.length) throw new Error("Nothing to soak.");
  const i = Math.max(0, Math.trunc(n));
  const tier = tiers[i % tiers.length]!;
  const round = Math.floor(i / tiers.length);
  const engine = engines[round % engines.length]!;
  const task = tasks[Math.floor(round / engines.length) % tasks.length]!;
  return { tier, engine, task };
}

export function parseList<T extends string>(value: string | undefined, allowed: readonly T[], fallback: readonly T[]): T[] {
  const out: T[] = [];
  for (const part of String(value ?? "").split(",")) {
    const item = part.trim().toLowerCase() as T;
    if (allowed.includes(item) && !out.includes(item)) out.push(item);
  }
  return out.length ? out : [...fallback];
}

export const FAILURE_CLASSES = [
  "ok",
  "timeout",
  "warm_failed",
  "spawn_failed",
  "tls",
  "rate_limited",
  "stream_drop",
  "keepalive_parse",
  "context_overflow",
  "edit_format",
  "engine_error",
  "no_change",
  "wrong_files",
  "check_failed",
  "yielded",
  "harness_error",
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export type SoakOutcome = {
  warmError?: string;
  spawnError?: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  yielded: boolean;
  changedFiles: readonly string[];
  allowedFiles: readonly string[];
  expectOk: boolean;
  checkOk: boolean;
  log: string;
};

/**
 * One class per run, most specific first. A run is `ok` only when the engine
 * exited 0, changed only its files, the content check matched, and typecheck
 * plus the task's tests passed.
 */
export function classifySoak(o: SoakOutcome): FailureClass {
  const log = o.log ?? "";
  if (o.yielded) return "yielded";
  if (o.warmError) return /certificate|self-signed|unable to verify/i.test(o.warmError) ? "tls" : "warm_failed";
  if (o.spawnError) return "spawn_failed";
  if (o.timedOut) return "timeout";
  const crashed = o.exitCode !== 0 || Boolean(o.signal);
  if (crashed) {
    if (/certificate verify failed|self-signed certificate|unable to verify the first certificate|CERTIFICATE_VERIFY_FAILED/i.test(log)) return "tls";
    if (/KeyError: 'message'/.test(log)) return "keepalive_parse";
    if (/context window|context length|exceeds the context|context size \(n_ctx\)|ContextWindowExceeded/i.test(log)) return "context_overflow";
    if (/\b429\b[^\n]{0,60}(?:Too Many|rate|busy)|Too Many Requests|RateLimitError|gpu busy/i.test(log)) return "rate_limited";
    if (/recovered from upstream disconnection|no valid JSON data found|client closed the stream|APIConnectionError|ECONNRESET|socket hang up|stream (?:closed|ended)/i.test(log)) return "stream_drop";
    return "engine_error";
  }
  const allowed = new Set(o.allowedFiles);
  const changed = [...o.changedFiles];
  if (!changed.length) {
    if (/did not conform to the edit format|SearchReplaceNoExactMatch|Failed to apply edit|malformed/i.test(log)) return "edit_format";
    return "no_change";
  }
  if (changed.some((path) => !allowed.has(path))) return "wrong_files";
  if (!o.expectOk || !o.checkOk) return "check_failed";
  return "ok";
}

export type SoakRecord = {
  at: string;
  id: string;
  tier: SoakTier;
  model: string;
  engine: SoakEngine;
  task: string;
  kind: SoakKind;
  ok: boolean;
  class: FailureClass;
  durationSec: number;
  warmSec: number;
  exitCode: number | null;
  signal: string | null;
  changed: string[];
  note: string;
};

/** One JSONL line. Redacted, one line, no task text beyond the slug. */
export function soakLine(record: SoakRecord): string {
  const safe = { ...record, note: redactSecrets(record.note).replace(/\s+/g, " ").slice(0, 300) };
  return `${JSON.stringify(safe)}\n`;
}

export function parseSoakLines(text: string): SoakRecord[] {
  const out: SoakRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as SoakRecord;
      if (row && typeof row.id === "string" && typeof row.tier === "string") out.push(row);
    } catch {
      // A torn last line from a killed run is skipped.
    }
  }
  return out;
}

export type SoakGroup = {
  key: string;
  runs: number;
  ok: number;
  rate: number;
  lastN: number;
  lastOk: number;
  lastRate: number;
  streak: number;
  classes: Record<string, number>;
  medianSec: number;
};

/** Per tier and per tier+engine. `yielded` runs are listed but not counted. */
export function summarizeSoak(rows: readonly SoakRecord[], lastN = 20): SoakGroup[] {
  const groups = new Map<string, SoakRecord[]>();
  for (const row of rows) {
    for (const key of [row.tier, `${row.tier}/${row.engine}`]) {
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
  }
  const out: SoakGroup[] = [];
  for (const [key, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const counted = list.filter((row) => row.class !== "yielded");
    const ok = counted.filter((row) => row.ok).length;
    const last = counted.slice(-lastN);
    const lastOk = last.filter((row) => row.ok).length;
    let streak = 0;
    for (let i = counted.length - 1; i >= 0 && counted[i]!.ok; i -= 1) streak += 1;
    const classes: Record<string, number> = {};
    for (const row of list) classes[row.class] = (classes[row.class] ?? 0) + 1;
    const secs = counted.map((row) => row.durationSec).sort((a, b) => a - b);
    const medianSec = secs.length ? secs[Math.floor((secs.length - 1) / 2)]! : 0;
    out.push({
      key,
      runs: counted.length,
      ok,
      rate: counted.length ? ok / counted.length : 0,
      lastN: last.length,
      lastOk,
      lastRate: last.length ? lastOk / last.length : 0,
      streak,
      classes,
      medianSec,
    });
  }
  return out;
}

export function soakSummaryText(groups: readonly SoakGroup[], at: string): string {
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  const lines = [`Coder soak summary, ${at}`, ""];
  if (!groups.length) lines.push("No runs yet.");
  for (const g of groups) {
    const classes = Object.entries(g.classes)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `${name} ${count}`)
      .join(", ");
    lines.push(
      `${g.key}: ${g.ok}/${g.runs} ok (${pct(g.rate)}); last ${g.lastN}: ${g.lastOk} ok (${pct(g.lastRate)}); streak ${g.streak}; median ${Math.round(g.medianSec / 60)} min; ${classes}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Changed paths may only be the task's files, so the check never touches anything else. */
export function soakPathsSafe(paths: readonly string[]): boolean {
  return paths.every((path) => !path.startsWith("/") && !path.split("/").includes("..") && !path.startsWith(".github") && !path.startsWith("migrations"));
}
