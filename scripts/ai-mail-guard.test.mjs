/**
 * RULE: no AI near mail.
 *
 * A person's mail is private. No AI path in CROK (local AI chat, Grok, the
 * helper, Local AI documents/images/studio, the coder desk and coder runner,
 * GPU and OCR queues, reports, bid scan, EdgeKit) may import CROK Mail code or
 * read the mail tables. Mail reaches an AI only if its owner pastes it there
 * on purpose.
 *
 * This test fails when:
 *   1. an AI module imports a mail module directly;
 *   2. an AI module reaches mail code through any chain of imports (the only
 *      exception is mail/config.ts, the on/off switch read from the server
 *      environment, which health checks import and which holds no mail data);
 *   3. an AI module names a mail table;
 *   4. a file outside the allowlist below imports mail code (a new importer
 *      needs a reason here, so it gets reviewed);
 *   5. the CRM mail hook (src/lib/crm-mail.ts) is imported by anything but
 *      the CRM desk, loses its marker, or is reachable from an AI module.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..");

/** Mail code: the inbox, settings, adapters, credentials, and the CRM mail hook. */
export function isMailModule(file) {
  return (
    file === "src/lib/mail.ts" ||
    file.startsWith("src/lib/mail/") ||
    file === "src/lib/crm-mail.ts" ||
    file === "src/components/my-inbox.tsx" ||
    file === "src/components/mail-settings.tsx" ||
    file === "src/routes/me.inbox.tsx" ||
    file === "src/routes/me.mail-settings.tsx"
  );
}

/** Mail modules with no mail data that shared code may reach (environment switch only). */
const MAIL_CONFIG_ONLY = new Set(["src/lib/mail/config.ts"]);

/** AI, agent, LLM, local coder, GPU, OCR and reporting code, by path. */
const AI_PATH =
  /(^|\/)(ai[-_.]|ai\/|assistant|helper-brain|helper-backup|helper-ask|local-ai|grok|coder|ollama|llm|agent|gpu|report|edgekit|anything|opencode|aider|bid-scan|ingest)/i;

export function isAiModule(file) {
  return AI_PATH.test(file) && !isMailModule(file);
}

/** Every file that imports mail code, and why. A new importer fails until it is listed here. */
export const MAIL_IMPORTERS = Object.freeze({
  "src/components/crm-desk.tsx": "CRM client page reads CRM_MAIL_READY (the hook is a placeholder; nothing is read or sent).",
  "src/lib/dependencies/health.ts": "Health reads mail/config.ts only: whether mail is switched on. No mail data.",
  "src/lib/me-links.ts": "isMailAdmin, to show the Company mail link to admins.",
  "src/lib/me-tabs.ts": "isMailAdmin, to show the Company mail tab to admins.",
  "src/routes/api/mail-oauth.microsoft.callback.ts": "Microsoft 365 sign-in callback for the person's own mailbox.",
});

const MAIL_TABLE = /\bmail_(settings|user_accounts|oauth_pending|domain_claims)\b/;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(path);
  }
  return out;
}

function loadGraph() {
  const files = ["src", "server", "scripts"].flatMap((d) => walk(join(root, d))).map((f) => relative(root, f).split("\\").join("/"));
  const known = new Set(files);
  const resolveSpec = (from, spec) => {
    let base;
    if (spec.startsWith("@/")) base = "src/" + spec.slice(2);
    else if (spec.startsWith(".")) base = join(dirname(from), spec).split("\\").join("/");
    else return null;
    for (const c of [base, base + ".ts", base + ".tsx", base + ".mjs", base + ".js", base + "/index.ts"]) if (known.has(c)) return c;
    return null;
  };
  const graph = new Map();
  const text = new Map();
  for (const f of files) {
    const src = readFileSync(join(root, f), "utf8");
    text.set(f, src);
    const deps = new Set();
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)) {
      const r = resolveSpec(f, m[1]);
      if (r) deps.add(r);
    }
    graph.set(f, deps);
  }
  return { files, graph, text };
}

/** First import chain from file to a module matching hit, or null. */
function chainTo(graph, file, hit) {
  const seen = new Set([file]);
  const queue = [[file]];
  while (queue.length) {
    const path = queue.shift();
    for (const dep of graph.get(path[path.length - 1]) ?? []) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      const next = [...path, dep];
      if (hit(dep)) return next;
      queue.push(next);
    }
  }
  return null;
}

const { files, graph, text } = loadGraph();
const aiFiles = files.filter(isAiModule);

test("the AI module list is not empty (the path pattern still matches real files)", () => {
  for (const f of ["src/lib/ai-chat.ts", "src/lib/helper-brain.ts", "src/lib/local-ai.ts", "src/lib/grok.server.ts", "src/lib/coder-desk.ts", "src/lib/report.ts"])
    assert.ok(aiFiles.includes(f), f + " should count as an AI module");
  assert.ok(aiFiles.length > 40);
});

test("no AI module imports mail code", () => {
  const bad = aiFiles.flatMap((f) => [...graph.get(f)].filter(isMailModule).map((d) => f + " imports " + d));
  assert.deepEqual(bad, []);
});

test("no AI module reaches mail data through any import chain", () => {
  const bad = aiFiles
    .map((f) => chainTo(graph, f, (d) => isMailModule(d) && !MAIL_CONFIG_ONLY.has(d)))
    .filter(Boolean)
    .map((c) => c.join(" -> "));
  assert.deepEqual(bad, []);
});

test("no AI module names a mail table", () => {
  assert.deepEqual(aiFiles.filter((f) => MAIL_TABLE.test(text.get(f))), []);
});

test("only the allowlisted files import mail code", () => {
  // routeTree.gen.ts is the router's generated list of every page; it imports the mail pages like all others.
  const importers = files.filter((f) => f !== "src/routeTree.gen.ts" && !isMailModule(f) && [...graph.get(f)].some(isMailModule)).sort();
  assert.deepEqual(importers, Object.keys(MAIL_IMPORTERS).sort(), "add a new mail importer to MAIL_IMPORTERS with a reason, or remove the import");
  for (const f of Object.keys(MAIL_IMPORTERS)) assert.ok(!isAiModule(f), f + " is an AI module and cannot be allowlisted");
});

test("the CRM mail hook stays a marked placeholder outside every AI path", () => {
  const hook = "src/lib/crm-mail.ts";
  const src = text.get(hook);
  assert.match(src, /crok-private: mail/, "keep the privacy marker in crm-mail.ts");
  assert.match(src, /export const CRM_MAIL_READY = false;/);
  const importers = files.filter((f) => graph.get(f).has(hook));
  assert.deepEqual(importers, ["src/components/crm-desk.tsx"]);
  const reach = aiFiles.map((f) => chainTo(graph, f, (d) => d === hook || d === "src/components/crm-desk.tsx")).filter(Boolean);
  assert.deepEqual(reach.map((c) => c.join(" -> ")), []);
});

test("the guard itself catches a planted AI import of mail code", () => {
  const fake = new Map(graph);
  fake.set("src/lib/ai-planted.ts", new Set(["src/lib/helper-brain.ts", "src/lib/crm-mail.ts"]));
  assert.ok(isAiModule("src/lib/ai-planted.ts"));
  assert.deepEqual(chainTo(fake, "src/lib/ai-planted.ts", (d) => d === "src/lib/crm-mail.ts"), ["src/lib/ai-planted.ts", "src/lib/crm-mail.ts"]);
  assert.ok(MAIL_TABLE.test("select secret_enc from mail_user_accounts"));
});
