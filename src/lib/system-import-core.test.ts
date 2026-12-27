/**
 * System import: intake, interview, business model, and task records.
 * Every row and file in this test is made up (system-import-sample.ts).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { MAJOR_ACTIONS, STEP_UP_GRANT, commitMajorStep } from "./auth/mfa-methods-core.ts";
import { installFileScan } from "./file-scan.ts";
import {
  EXCERPT_PROMPT_CHARS,
  SYSTEM_IMPORT_ACTION,
  analysisPrompt,
  assertLocalModelId,
  coderTaskText,
  decompose,
  excerptFor,
  guessFieldType,
  normalizeModel,
  parseModelReply,
  readTables,
  rulesModel,
} from "./system-import-core.ts";
import { SAMPLE_ANSWERS, SAMPLE_BUSINESS, sampleFiles } from "./system-import-sample.ts";
import {
  addFiles,
  analysisInput,
  approveModel,
  approveTask,
  buildTasks,
  createImport,
  queueTask,
  readImport,
  readImportDesk,
  saveAnswers,
  saveModel,
} from "./system-import-store.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const noSetLocal = (sql: string) => sql.split("\n").filter((l) => !l.trim().toLowerCase().startsWith("set local")).join("\n");
const ON = { CROK_AUTH_MODE: "local", CROK_MFA_REQUIRED: "1" };

function sampleTables() {
  return sampleFiles().flatMap((f) => readTables(f.filename, f.bytes));
}

describe("system import core", () => {
  it("reads the sample sheet, its formulas, and the CSV exports", () => {
    const tables = sampleTables();
    const services = tables.find((t) => t.name === "Services");
    assert.ok(services);
    assert.deepEqual(services.headers, ["Service", "Minutes", "Hourly rate", "Price"]);
    assert.equal(services.formulas[0]?.header, "Price");
    assert.match(services.formulas[0]?.formula ?? "", /B2\/60\*C2/);
    assert.ok(tables.some((t) => t.name === "Travel fees"));
    assert.ok(tables.some((t) => t.name === "customers" && t.headers.includes("Zone")));
    const ex = excerptFor("sample-price-sheet.xlsx", sampleFiles()[0]!.bytes);
    assert.match(ex, /formula Price/);
  });

  it("guesses field types from headers and samples", () => {
    assert.equal(guessFieldType("Hourly rate", ["60"]), "money");
    assert.equal(guessFieldType("Appointment date", ["2026-01-05"]), "date");
    assert.equal(guessFieldType("Active", ["yes", "no"]), "boolean");
    assert.equal(guessFieldType("Minutes", ["45", "90"]), "number");
    assert.equal(guessFieldType("Status", ["Booked"]), "choice");
    assert.equal(guessFieldType("Pet name", ["Biscuit"]), "text");
  });

  it("builds a business model from the interview and the files", () => {
    const m = rulesModel(SAMPLE_BUSINESS, SAMPLE_ANSWERS, sampleTables());
    const ids = m.entities.map((e) => e.id);
    for (const want of ["service", "customer", "appointment", "pet", "invoice"]) assert.ok(ids.includes(want), want);
    assert.equal(m.workflows[0]?.steps.length, 5);
    assert.equal(m.workflows[0]?.steps[0]?.entity, "customer");
    assert.deepEqual(m.roles.map((r) => r.name), ["Front Desk", "Groomer", "Owner"]);
    assert.ok(m.calculations.some((c) => c.name === "Price" && c.source === "interview"));
    assert.ok(m.calculations.some((c) => c.name === "Invoice Total"));
    assert.equal(m.autonomyLevel, "supervised");
    assert.ok(m.openQuestions.some((q) => q.includes("Pet")));
  });

  it("decomposes the approved model into structured task records in build order", () => {
    const m = rulesModel(SAMPLE_BUSINESS, SAMPLE_ANSWERS, sampleTables());
    const tasks = decompose(m);
    assert.equal(tasks.length, m.entities.length + m.calculations.length + m.workflows.length);
    assert.deepEqual(tasks.map((t) => t.seq), tasks.map((_, i) => i + 1));
    const kinds = tasks.map((t) => t.key.split(":")[0]);
    assert.ok(kinds.lastIndexOf("entity") < kinds.indexOf("calculation"));
    assert.ok(kinds.lastIndexOf("calculation") < kinds.indexOf("workflow"));
    for (const t of tasks) {
      assert.ok(t.goal.length > 10, t.key);
      assert.ok(t.acceptance.length >= 3, t.key);
      assert.ok(t.fileAreas.length >= 1, t.key);
      for (const area of t.fileAreas) assert.match(area, /^src\/modules\/imported\/bright-paws-grooming-sample\//);
      assert.ok(["low", "medium", "high"].includes(t.risk));
      assert.ok(t.autonomyCategory.length > 0);
      assert.equal(t.approvalRequired, true);
    }
    const price = tasks.find((t) => t.key === "calculation:price");
    assert.ok(price?.dependsOn.includes("entity:service"));
    const flow = tasks.find((t) => t.key === "workflow:main-workflow");
    assert.ok(flow?.dependsOn.includes("entity:customer"));
    const text = coderTaskText(flow!, SAMPLE_BUSINESS);
    assert.ok(text.length <= 4_000);
    assert.match(text, /Only change files under:/);
    assert.match(text, /Acceptance criteria:/);
    assert.match(text, /Expected risk: medium\. Autonomy category: workflow/);
    assert.match(text, /Do not copy imported file contents/);
  });

  it("only uses a local model id", () => {
    assert.equal(assertLocalModelId("qwen3:30b"), "qwen3:30b");
    for (const bad of ["grok-4", "xai/grok", "", null]) assert.throws(() => assertLocalModelId(bad));
  });

  it("parses a chatty model reply and tidies ids", () => {
    const raw = parseModelReply('Sure! {"entities":[{"id":"Client","name":"Client"},{"id":"client","name":"Client 2","fields":[{"name":"Phone","type":"weird"}]}],"autonomyLevel":"wild"} done');
    const m = normalizeModel(raw);
    assert.deepEqual(m.entities.map((e) => e.id), ["client", "client-2"]);
    assert.equal(m.entities[1]?.fields[0]?.type, "text");
    assert.equal(m.autonomyLevel, "supervised");
    assert.throws(() => parseModelReply("no json here"));
    assert.throws(() => normalizeModel({ entities: "nope" }));
  });

  it("bounds the prompt and fences the material as data", () => {
    const huge = "x".repeat(EXCERPT_PROMPT_CHARS * 2);
    const p = analysisPrompt("Test", SAMPLE_ANSWERS, [{ filename: "a.txt", excerpt: huge }, { filename: "b.txt", excerpt: "never seen" }]);
    assert.ok(p.length < EXCERPT_PROMPT_CHARS + 4_000);
    assert.match(p, /<<<FILE a\.txt>>>/);
    assert.doesNotMatch(p, /never seen/);
  });
});

describe("system import store, end to end on the sample business", () => {
  let pg: PGlite;
  const q = async <T = Record<string, unknown>>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows;
  const owner = { signedIn: true, installOps: true, canWrite: true, userId: "owner-1" };
  const reader = { signedIn: true, installOps: true, canWrite: false, userId: "reader-1" };
  let scanned = 0;

  before(async () => {
    pg = new PGlite();
    await pg.exec(read("migrations/0159_coder_desk.sql"));
    await pg.exec(read("migrations/0160_coder_engine.sql"));
    await pg.exec(noSetLocal(read("migrations/0236_lab_gpu_coder_tier.sql")));
    await pg.exec(noSetLocal(read("migrations/0283_system_import.sql")));
    await pg.exec(`
      create table shop_mfa_step (
        id text primary key, user_id text not null, action text not null, scope text not null default '',
        method text not null, challenge_id text not null default '', expires_at timestamptz not null,
        used_at timestamptz, created_at timestamptz not null default now()
      );
      create table shop_mfa_hold (
        user_id text not null, action text not null, scope text not null default '', expires_at timestamptz not null,
        primary key (user_id, action, scope)
      );
      select set_config('crok.install_scope', 'on', false);`);
    installFileScan(async (bytes) => {
      scanned++;
      return new TextDecoder().decode(bytes).includes("EICAR-SAMPLE") ? "infected" : "clean";
    });
  });

  after(async () => {
    installFileScan(null);
    await pg.close();
  });

  it("registers system.import as a major import", () => {
    assert.equal(MAJOR_ACTIONS[SYSTEM_IMPORT_ACTION].kind, "import");
  });

  it("runs intake, step-up, scan, interview, model, approval, tasks, and the coder queue", async () => {
    const { id } = await createImport(q, owner, { name: SAMPLE_BUSINESS, synthetic: true });
    await assert.rejects(createImport(q, reader, { name: "nope" }));

    let ran = false;
    await assert.rejects(
      commitMajorStep(q, owner.userId, SYSTEM_IMPORT_ACTION, "", ON, id, async () => {
        ran = true;
      }),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    assert.equal(ran, false);

    await q(`insert into shop_mfa_step (id, user_id, action, scope, method, expires_at) values ('g1', $1, $2, $3, 'passkey', now() + interval '10 minutes')`, [owner.userId, SYSTEM_IMPORT_ACTION, id]);
    const before = scanned;
    const done = await commitMajorStep(q, owner.userId, SYSTEM_IMPORT_ACTION, "g1", ON, id, () => addFiles(q, owner, id, sampleFiles()));
    assert.equal(done.proof?.method, "passkey");
    assert.equal(done.value.added, 4);
    assert.equal(scanned - before, 4, "every file is scanned");

    await assert.rejects(addFiles(q, owner, id, [{ filename: "bad.txt", bytes: new TextEncoder().encode("EICAR-SAMPLE") }]), /virus scan/i);
    const again = await addFiles(q, owner, id, sampleFiles().slice(1, 2));
    assert.equal(again.skipped, 1);
    assert.equal((await readImport(q, owner, id)).files.length, 4);

    await saveAnswers(q, owner, id, SAMPLE_ANSWERS);
    await assert.rejects(saveAnswers(q, reader, id, SAMPLE_ANSWERS));
    const input = await analysisInput(q, owner, id);
    assert.ok(input.tables.some((t) => t.formulas.length));
    const v1 = await saveModel(q, owner, id, { model: rulesModel(input.name, input.answers, input.tables), source: "rules", modelName: "", note: "" });
    assert.equal(v1.version, 1);
    await assert.rejects(buildTasks(q, owner, id), /Approve the business model/);
    await approveModel(q, owner, id, v1.id);

    const built = await buildTasks(q, owner, id);
    assert.ok(built.count >= 8);
    const detail = await readImport(q, owner, id);
    assert.equal(detail.status, "tasked");
    assert.equal(detail.model?.status, "approved");
    const first = detail.tasks[0]!;
    await assert.rejects(queueTask(q, owner, first.id), /Approve the task first/);
    await approveTask(q, owner, first.id);
    const job = await queueTask(q, owner, first.id);
    const jobs = await q<{ task: string; status: string; branch: string }>(`select task, status, branch from coder_jobs where id = $1`, [job.jobId]);
    assert.equal(jobs[0]?.status, "queued");
    assert.match(jobs[0]?.task ?? "", /task record entity:/);
    assert.match(jobs[0]?.task ?? "", /src\/modules\/imported\//);
    await assert.rejects(queueTask(q, owner, first.id), /already on the coder desk/);

    // A rebuild keeps the queued record and replaces the rest.
    await buildTasks(q, owner, id);
    const after = await readImport(q, owner, id);
    assert.equal(after.tasks.filter((t) => t.status === "queued").length, 1);
    assert.equal(after.tasks.length, detail.tasks.length);

    const desk = await readImportDesk(q, reader);
    assert.equal(desk.ready, true);
    assert.equal(desk.imports[0]?.fileCount, 4);
    assert.ok(after.events.length >= 6);
  });
});

describe("system import wiring", () => {
  const server = read("src/lib/system-import.ts");
  const store = read("src/lib/system-import-store.ts");
  const migration = read("migrations/0283_system_import.sql");

  function fnBody(name: string): string {
    const start = server.indexOf("export const " + name);
    const next = server.indexOf("\nexport const ", start + 10);
    return server.slice(start, next < 0 ? undefined : next);
  }

  it("spends the step-up grant on both ways files come in", () => {
    for (const name of ["addSystemImportFiles", "addSampleSystemImport"]) {
      const body = fnBody(name);
      assert.match(body, /commitMajorStep\(/, name);
      assert.match(body, /SYSTEM_IMPORT_ACTION/, name);
      assert.ok(body.indexOf("commitMajorStep(") < body.indexOf("addFiles("), name);
    }
  });

  it("scans before it stores", () => {
    const body = store.slice(store.indexOf("export async function addFiles"), store.indexOf("export async function saveAnswers"));
    assert.ok(body.indexOf("requireCleanUpload(") > 0);
    assert.ok(body.indexOf("requireCleanUpload(") < body.indexOf("insert into system_import_files"));
  });

  it("uses the local gateway only", () => {
    assert.match(server, /ollamaRequest/);
    assert.match(server, /assertLocalModelId/);
    assert.doesNotMatch(server, /api\.x\.ai|xai-|grok-chat|callGrok/i);
  });

  it("keeps rows and files with no timer, under forced row security", () => {
    assert.doesNotMatch(migration, /expires_at|retention|ttl/i);
    assert.equal((migration.match(/system_import\w*/g) ?? []).length > 10, true);
    assert.match(migration, /force row level security/);
    assert.match(migration, /crok\.install_scope/);
  });
});
