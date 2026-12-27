/**
 * What a vendored skill is not allowed to tell the coder to do.
 * LICENSE files are the upstream grant and are not scanned.
 */
export type SkillHole = { file: string; line: number; kind: string };

const SKIP = new Set(["LICENSE", "LICENSE.txt"]);

const RULES: { kind: string; pattern: RegExp }[] = [
  { kind: "hosted model", pattern: /\bclaude\b/i },
  { kind: "hosted vendor", pattern: /anthropic/i },
  { kind: "web fetch", pattern: /\bwebfetch\b|\bwebsearch\b/i },
  { kind: "curl", pattern: /\bcurl\s+https?:/i },
  { kind: "wget", pattern: /\bwget\s+https?:/i },
  { kind: "python http", pattern: /\brequests\.(?:get|post|put)\s*\(|\bhttpx\.(?:get|post|put)\s*\(/ },
  { kind: "urlopen", pattern: /urllib\.request\.urlopen\s*\(\s*["']https?:/ },
  { kind: "hosted key", pattern: /ANTHROPIC_API_KEY|api\.anthropic\.com|claude\.ai/i },
];

export function skillHoles(file: string, text: string): SkillHole[] {
  const base = file.split("/").pop() ?? file;
  if (SKIP.has(base)) return [];
  // Reference guides and pinned snapshots may show a sample client. The skill's own
  // instructions and scripts may not call the network.
  const sampleCode = file.includes("/reference/") || file.includes("/docs/snapshots/");
  const holes: SkillHole[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const rule of RULES) {
      if (sampleCode && rule.kind === "python http") continue;
      if (rule.pattern.test(line)) holes.push({ file, line: i + 1, kind: rule.kind });
    }
  }
  return holes;
}
