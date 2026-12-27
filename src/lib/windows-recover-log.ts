/**
 * Last Windows recovery line for Diagnostics.
 * One process, a few sentences, no pass and no account name.
 */
import { WINDOWS_STEP_TEXT, type WindowsStep } from "./windows-recover-core.ts";

const lines: string[] = [];

export function noteWindowsRecovery(step: WindowsStep): string {
  const line = WINDOWS_STEP_TEXT[step];
  lines.push(line);
  if (lines.length > 6) lines.shift();
  return line;
}

export function windowsRecoveryDetail(): string {
  return lines[lines.length - 1] ?? "";
}

export function clearWindowsRecoveryForTests(): void {
  lines.length = 0;
}
