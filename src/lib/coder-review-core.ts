/**
 * Second-model review of a coder pull request.
 *
 * After the local coder opens a pull request, a different model on the same locally hosted
 * GPU gateway (OpenAI-compatible /v1) reads the diff and answers pass, concerns, or fail with findings.
 * The runner posts the verdict as the commit status crok/second-review and as a pull request comment.
 *
 * Off until CROK_CODER_REVIEW_MODEL names a reviewer model. Advisory (the status is always success, with
 * the verdict in its description) until CROK_CODER_REVIEW_BLOCKING=1, which turns concerns and fail into
 * a failing status. The reviewer must be a different model from the one that wrote the change, and the
 * gateway must be a private address: the diff never leaves the local network.
 *
 * Everything here is pure except reviewDiff, which takes its fetch as an argument so tests use a fake gateway.
 */

export const REVIEW_CONTEXT = "crok/second-review";
export const REVIEW_VERDICTS = ["pass", "concerns", "fail"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export type ReviewFinding = { severity: "info" | "minor" | "major"; file: string; note: string };
export type ReviewResult = { verdict: ReviewVerdict; summary: string; findings: ReviewFinding[]; model: string };

/** The diff sent to the reviewer is cut to this many characters. */
export const REVIEW_DIFF_MAX = 60_000;
export const REVIEW_TIMEOUT_MS = 10 * 60_000;

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

export type ReviewConfig =
  | { enabled: false; reason: string }
  | { enabled: true; model: string; blocking: boolean; base: string; token: string };

function privateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  if (h.endsWith("." + "ts" + ".net") || h.endsWith(".lan") || h.endsWith(".internal") || h.endsWith(".home.arpa")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/** The gateway /v1 base, only when it is https or http on a private address. Else "". */
export function reviewGatewayBase(raw: string | undefined): string {
  const text = String(raw ?? "").trim();
  if (!text || /\s/.test(text) || text.length > 200) return "";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  if (url.username || url.password || url.search || url.hash) return "";
  if (!privateHost(url.hostname)) return "";
  const path = url.pathname.replace(/\/+$/, "");
  if (path.split("/").includes("..")) return "";
  return `${url.origin}${path}`;
}

/**
 * Read the review settings. coderModel is the model that wrote the change; the reviewer must differ.
 * The token value is returned for the caller to send and is never part of a reason string.
 */
export function reviewConfig(env: Readonly<Record<string, string | undefined>>, coderModel: string): ReviewConfig {
  const model = String(env.CROK_CODER_REVIEW_MODEL ?? "").trim();
  if (!model) return { enabled: false, reason: "Second review is off (CROK_CODER_REVIEW_MODEL is not set)." };
  if (!MODEL_RE.test(model)) return { enabled: false, reason: "Second review is off: CROK_CODER_REVIEW_MODEL is not a model name." };
  const strip = (m: string) => m.trim().toLowerCase().replace(/^(ollama_chat|ollama)\//, "");
  if (strip(model) === strip(coderModel)) {
    return { enabled: false, reason: "Second review skipped: the reviewer is the same model that wrote the change." };
  }
  const base = reviewGatewayBase(env.CROK_CODER_REVIEW_URL || env.OLLAMA_BASE_URL);
  if (!base) return { enabled: false, reason: "Second review is off: the gateway address is missing or not on the local network." };
  const blocking = String(env.CROK_CODER_REVIEW_BLOCKING ?? "").trim() === "1";
  return { enabled: true, model, blocking, base, token: String(env.OLLAMA_GATEWAY_TOKEN ?? "").trim() };
}

export const REVIEW_SYSTEM = [
  "You review one code change for a business application before a person looks at it.",
  "Look for bugs, security problems, data loss, missing tests, and changes that do not match the task.",
  'Answer with JSON only: {"verdict":"pass"|"concerns"|"fail","summary":"one sentence","findings":[{"severity":"info"|"minor"|"major","file":"path","note":"what and why"}]}.',
  "Use fail only for a change that would break the application, lose data, or weaken security. Use concerns when a person should look closer.",
].join(" ");

/** The OpenAI-compatible chat request body. The diff is cut to REVIEW_DIFF_MAX characters. */
export function reviewRequestBody(model: string, task: string, diff: string): Record<string, unknown> {
  const text = String(diff ?? "");
  const cut = text.length > REVIEW_DIFF_MAX;
  const body = cut ? `${text.slice(0, REVIEW_DIFF_MAX)}\n[diff cut at ${REVIEW_DIFF_MAX} characters]` : text;
  return {
    model,
    temperature: 0,
    stream: false,
    messages: [
      { role: "system", content: REVIEW_SYSTEM },
      { role: "user", content: `Task:\n${String(task ?? "").slice(0, 2000)}\n\nDiff:\n${body}` },
    ],
  };
}

function cleanFinding(item: unknown): ReviewFinding | null {
  if (!item || typeof item !== "object") return null;
  const f = item as { severity?: unknown; file?: unknown; note?: unknown };
  const note = String(f.note ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
  if (!note) return null;
  const sev = f.severity === "major" || f.severity === "minor" ? f.severity : "info";
  return { severity: sev, file: String(f.file ?? "").trim().slice(0, 200), note };
}

/** First JSON object in the reply, with or without a code fence or a thinking block before it. */
function firstJsonObject(text: string): unknown {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const start = t.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < t.length; i += 1) {
    const ch = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(t.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Parse the reviewer's text. An unreadable reply is concerns, never pass. A major finding is never pass. */
export function parseReviewReply(text: string, model: string): ReviewResult {
  const parsed = firstJsonObject(String(text ?? "")) as { verdict?: unknown; summary?: unknown; findings?: unknown } | null;
  if (!parsed || typeof parsed !== "object") {
    return { verdict: "concerns", summary: "The reviewer's answer could not be read. Look at this change yourself.", findings: [], model };
  }
  const findings = (Array.isArray(parsed.findings) ? parsed.findings : []).map(cleanFinding).filter((f): f is ReviewFinding => f !== null).slice(0, 20);
  let verdict: ReviewVerdict = REVIEW_VERDICTS.includes(parsed.verdict as ReviewVerdict) ? (parsed.verdict as ReviewVerdict) : "concerns";
  if (verdict === "pass" && findings.some((f) => f.severity === "major")) verdict = "concerns";
  const summary = String(parsed.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || `Verdict: ${verdict}.`;
  return { verdict, summary, findings, model };
}

/** The commit status. Advisory mode never fails the check. */
export function reviewStatusBody(result: ReviewResult, blocking: boolean, targetUrl = ""): {
  state: "success" | "failure";
  context: string;
  description: string;
  target_url: string;
} {
  const failing = blocking && result.verdict !== "pass";
  const mode = blocking ? "" : " (advisory)";
  return {
    state: failing ? "failure" : "success",
    context: REVIEW_CONTEXT,
    description: `${result.verdict}${mode}: ${result.summary}`.slice(0, 140),
    target_url: /^https:\/\//.test(targetUrl) ? targetUrl : "",
  };
}

/** The pull request comment: verdict, summary, and findings as a list. */
export function reviewComment(result: ReviewResult, blocking: boolean): string {
  const lines = [
    "### Second review",
    "",
    `Verdict: **${result.verdict}**${blocking ? "" : " (advisory, does not block)"}`,
    `Reviewer model: ${result.model}`,
    "",
    result.summary,
  ];
  if (result.findings.length) {
    lines.push("", "Findings:");
    for (const f of result.findings) lines.push(`- [${f.severity}]${f.file ? ` ${f.file}` : ""}: ${f.note}`);
  } else {
    lines.push("", "No findings.");
  }
  return lines.join("\n").slice(0, 12_000);
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}>;

/**
 * Ask the reviewer. Never throws: a gateway error becomes a concerns result that says so.
 * The token goes in a header only and never appears in the result.
 */
export async function reviewDiff(
  cfg: Extract<ReviewConfig, { enabled: true }>,
  input: { task: string; diff: string },
  fetchImpl: FetchLike,
  timeoutMs = REVIEW_TIMEOUT_MS,
): Promise<ReviewResult> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (cfg.token) headers.authorization = `Bearer ${cfg.token}`;
  try {
    const res = await fetchImpl(`${cfg.base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(reviewRequestBody(cfg.model, input.task, input.diff)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = (await res.text()).slice(0, 512 * 1024);
    if (!res.ok) {
      return { verdict: "concerns", summary: `The reviewer gateway answered ${res.status}. Look at this change yourself.`, findings: [], model: cfg.model };
    }
    let content = "";
    try {
      const json = JSON.parse(text) as { choices?: { message?: { content?: unknown } }[] };
      content = String(json.choices?.[0]?.message?.content ?? "");
    } catch {
      content = "";
    }
    return parseReviewReply(content, cfg.model);
  } catch {
    return { verdict: "concerns", summary: "The reviewer gateway did not answer. Look at this change yourself.", findings: [], model: cfg.model };
  }
}

/** The pull request number from its web address, or null. */
export function prNumberFromUrl(url: string): number | null {
  const m = /\/pulls?\/(\d{1,7})(?:[/?#]|$)/.exec(String(url ?? ""));
  return m ? Number(m[1]) : null;
}
