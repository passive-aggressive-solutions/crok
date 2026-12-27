/**
 * DWG to DXF through the LibreDWG `dwg2dxf` program.
 * The program is GPLv3. CROK starts it as a separate process and does not link it.
 * The client bundle does not contain it.
 */
import { spawn } from "node:child_process";
import { access, constants, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const CONVERT_TIMEOUT_MS = 20_000;
export const CONVERT_MAX_INPUT = 32 * 1024 * 1024;
export const CONVERT_MAX_OUTPUT = 8 * 1024 * 1024;

export type SpawnPlan = {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  shell: false;
};

export type RunResult = { code: number | null; timedOut: boolean; stderr: string };

export function dwgBinary(raw: string | undefined): string {
  const value = (raw ?? "").trim() || "dwg2dxf";
  if (!/^[A-Za-z0-9_./-]+$/.test(value)) throw new Error("DWG converter path is not allowed.");
  return value;
}

/** PATH, language, and the temp directory only. Shop settings stay out of the child. */
export function dwgSpawnPlan(binary: string, input: string, output: string, cwd: string): SpawnPlan {
  return {
    command: dwgBinary(binary),
    args: ["-o", output, input],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", TMPDIR: cwd },
    cwd,
    shell: false,
  };
}

export function runBounded(plan: SpawnPlan, timeoutMs: number, captureStdout = false): Promise<RunResult> {
  return new Promise((resolve) => {
    let stderr = "";
    let settled = false;
    const child = spawn(plan.command, plan.args, {
      cwd: plan.cwd,
      env: plan.env,
      shell: false,
      stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"],
    });
    child.stdout?.on("data", () => {
      /* --version writes here. The exit code is the probe. */
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      resolve({ code: null, timedOut: true, stderr: stderr.slice(0, 180) });
    }, timeoutMs);
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 240) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
      resolve({ code: missing ? 127 : 1, timedOut: false, stderr: missing ? "missing" : err.message.slice(0, 180) });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, timedOut: false, stderr: stderr.slice(0, 180) });
    });
  });
}

export type ConvertResult =
  | { ok: true; dxf: Buffer }
  | { ok: false; timedOut: boolean; missing: boolean; detail: string };

export async function convertDwgToDxf(
  bytes: Buffer,
  opts?: { timeoutMs?: number; maxInput?: number; maxOutput?: number; binary?: string },
): Promise<ConvertResult> {
  const maxInput = opts?.maxInput ?? CONVERT_MAX_INPUT;
  const maxOutput = opts?.maxOutput ?? CONVERT_MAX_OUTPUT;
  if (bytes.length > maxInput) return { ok: false, timedOut: false, missing: false, detail: "too_large" };
  const timeoutMs = opts?.timeoutMs ?? CONVERT_TIMEOUT_MS;
  const dir = await mkdtemp(join(tmpdir(), "crok-dwg-"));
  try {
    const input = join(dir, "in.dwg");
    const output = join(dir, "out.dxf");
    await writeFile(input, bytes, { mode: 0o600 });
    const plan = dwgSpawnPlan(opts?.binary ?? process.env.CROK_DWG2DXF ?? "dwg2dxf", input, output, dir);
    const ran = await runBounded(plan, timeoutMs);
    if (ran.timedOut) return { ok: false, timedOut: true, missing: false, detail: "timeout" };
    if (ran.code === 127 || ran.stderr === "missing") return { ok: false, timedOut: false, missing: true, detail: "missing" };
    if (ran.code !== 0) return { ok: false, timedOut: false, missing: false, detail: "failed" };
    const dxf = await readFile(output);
    if (dxf.length < 12) return { ok: false, timedOut: false, missing: false, detail: "output" };
    if (dxf.length > maxOutput) return { ok: false, timedOut: false, missing: false, detail: "too_large" };
    return { ok: true, dxf };
  } catch {
    return { ok: false, timedOut: false, missing: false, detail: "failed" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function binaryCanRun(command: string): Promise<boolean> {
  if (!command.includes("/")) return true;
  try {
    await access(command, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The configured path has to exist and `dwg2dxf --version` has to exit 0. A set name is not enough. */
export async function probeDwg2dxf(timeoutMs: number, binary = process.env.CROK_DWG2DXF): Promise<"up" | "off" | "down"> {
  let command = "dwg2dxf";
  try {
    command = dwgBinary(binary);
  } catch {
    return "down";
  }
  if (!(await binaryCanRun(command))) return "off";
  const ran = await runBounded(
    { command, args: ["--version"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", TMPDIR: tmpdir() }, cwd: tmpdir(), shell: false },
    timeoutMs,
    true,
  );
  if (ran.code === 127 || ran.stderr === "missing") return "off";
  if (ran.timedOut || ran.code !== 0) return "down";
  return "up";
}
