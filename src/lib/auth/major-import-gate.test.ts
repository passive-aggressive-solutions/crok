/**
 * Accounting import, directory import, shared import, and permanent file purge
 * spend the same one-time step-up grant as the other major commits.
 * A new server function that commits one of those writes has to spend it too.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { directoryImportScope } from "../directory-import-scope.ts";
import {
  MAJOR_ACTIONS,
  STEP_UP_EXPIRED,
  STEP_UP_GRANT,
  commitMajorStep,
  type MajorAction,
  type Q,
} from "./mfa-methods-core.ts";

const LOCAL = { CROK_AUTH_MODE: "local" };
const ACTIONS = [
  "accounting.import",
  "directory.import",
  "people.outlook",
  "people.outlook-undo",
  "shared.import",
  "shared.undo",
  "assembly.import",
  "pricelist.submit",
  "pricelist.decide",
  "files.purge",
  "files.restore",
  "files.retention",
  "myfiles.purge",
  "volume.retire",
  "volume.restore",
  "attachment.delete",
  "catalog.retire",
  "catalog.restore",
  "catalog.duplicate-nocost",
] as const satisfies readonly MajorAction[];
const root = join(import.meta.dirname, "..", "..", "..");

const WRITE = /\b(?:commitImport|commitShared|applyDirectoryPlan|purgeTrash|purgeExpired)\s*\(/;

const NAMED = new Set([
  "submitPriceList",
  "decidePriceList",
  "deleteAttachment",
  "purgeMyFile",
  "setJobTrashRetention",
  "retireStaleEstimatingLists",
]);

/**
 * Server functions the crawl treats as a major import, restore, purge, retire,
 * or hard-delete that do not spend a grant. Each line needs a reason.
 */
const ALLOW: { key: string; reason: string }[] = [
  {
    key: "src/lib/engineering/api.ts#commitDrawingPurge",
    reason:
      "commitVaultPurge spends drawing.purge with requireMajorStepUp before the archive capture and the delete. The handler does not spend a second grant.",
  },
  {
    key: "src/lib/job-explorer.ts#jobTrash",
    reason:
      "Opening Trash runs the retention hard-delete. There is no person on that write, so it cannot spend a grant. setJobTrashRetention spends files.retention before the window can change, and each deleted batch is written to job_trash_purge_audit.",
  },
  {
    key: "src/lib/estimating-workbook.ts#retireStaleEstimatingLists",
    reason:
      "Retires price lists left by an older committed workbook. That commit already spent workbook.import. Parts stay, and this does not delete the workbook rows.",
  },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

function serverFns(text: string): { name: string; body: string }[] {
  const marks = [...text.matchAll(/export const (\w+)\s*=\s*createServerFn\(/g)];
  return marks.map((mark, index) => {
    const start = mark.index ?? 0;
    const next = text.indexOf("\nexport const ", start + 10);
    const end = index + 1 < marks.length ? Math.min(marks[index + 1]!.index ?? text.length, next < 0 ? text.length : next) : next < 0 ? text.length : next;
    return { name: mark[1]!, body: text.slice(start, end) };
  });
}

function looksLikeCommit(name: string, body: string): boolean {
  if (WRITE.test(body)) return true;
  if (NAMED.has(name)) return true;
  if (/^(?:import|commit|undo|purge|restore|retire|unretire|run)[A-Z]/.test(name) && /(?:Import|Purge|Trash|Volume|Directory|Catalog)/.test(name)) {
    return true;
  }
  return false;
}

async function shop() {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const q: Q = async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows;
  await pg.exec(`
    create table shop_mfa_step (
      id text primary key,
      user_id text not null,
      action text not null,
      scope text not null default '',
      method text not null,
      challenge_id text not null default '',
      expires_at timestamptz not null,
      used_at timestamptz,
      created_at timestamptz not null default now()
    );
    create table shop_mfa_hold (
      user_id text not null,
      action text not null,
      scope text not null default '',
      expires_at timestamptz not null,
      primary key (user_id, action, scope)
    );
    create table probe (id text primary key);
  `);
  return q;
}

async function grant(q: Q, id: string, action: string, scope: string, fresh: boolean) {
  if (fresh) {
    await q(
      `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
       values ($1, 'ada', $2, $3, 'passkey', now() + interval '10 minutes')`,
      [id, action, scope],
    );
    return;
  }
  await q(
    `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
     values ($1, 'ada', $2, $3, 'passkey', now() - interval '1 minute')`,
    [id, action, scope],
  );
}

describe("step-up on accounting, directory, shared import, and file purge", () => {
  for (const action of ACTIONS) {
    it(`${action} rejects a missing grant, accepts a fresh one, and rejects an expired one`, async () => {
      const q = await shop();
      assert.equal(action in MAJOR_ACTIONS, true);
      let ran = false;
      await assert.rejects(
        commitMajorStep(q, "ada", action, "", LOCAL, "batch-1", async () => {
          ran = true;
        }),
        (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
      );
      assert.equal(ran, false);

      await grant(q, `old-${action}`, action, "batch-1", false);
      ran = false;
      await assert.rejects(
        commitMajorStep(q, "ada", action, `old-${action}`, LOCAL, "batch-1", async () => {
          ran = true;
          await q(`insert into probe (id) values ($1)`, [action]);
        }),
        (err: unknown) => err instanceof Error && err.message === STEP_UP_EXPIRED,
      );
      assert.equal(ran, false);
      assert.equal((await q<{ n: number }>(`select count(*)::int as n from probe`))[0]?.n, 0);

      await grant(q, `ok-${action}`, action, "batch-1", true);
      const done = await commitMajorStep(q, "ada", action, `ok-${action}`, LOCAL, "batch-1", async () => {
        await q(`insert into probe (id) values ($1)`, [`saved-${action}`]);
        return "saved";
      });
      assert.equal(done.value, "saved");
      assert.equal(done.proof?.spent, true);
      assert.equal(done.proof?.action, action);
      assert.equal((await q<{ id: string }>(`select id from probe`))[0]?.id, `saved-${action}`);

      ran = false;
      await assert.rejects(
        commitMajorStep(q, "ada", action, `ok-${action}`, LOCAL, "batch-1", async () => {
          ran = true;
        }),
      );
      assert.equal(ran, false);
    });
  }

  it("estimating undo keeps one grant for the later chunks", async () => {
    const q = await shop();
    assert.equal(MAJOR_ACTIONS["estimating.undo"].hold, true);
    let ran = false;
    await assert.rejects(
      commitMajorStep(q, "ada", "estimating.undo", "", LOCAL, "batch-1", async () => {
        ran = true;
      }),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    assert.equal(ran, false);
    await grant(q, "undo-1", "estimating.undo", "batch-1", true);
    const first = await commitMajorStep(q, "ada", "estimating.undo", "undo-1", LOCAL, "batch-1", async () => "chunk");
    assert.equal(first.value, "chunk");
    const next = await commitMajorStep(q, "ada", "estimating.undo", "", LOCAL, "batch-1", async () => "rest");
    assert.equal(next.value, "rest");
    await assert.rejects(
      commitMajorStep(q, "ada", "estimating.undo", "undo-1", LOCAL, "other-batch", async () => "nope"),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
  });

  it("binds a directory import grant to the file bytes", async () => {
    const bytes = new TextEncoder().encode("abc");
    assert.equal(
      await directoryImportScope(bytes),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const q = await shop();
    const scope = await directoryImportScope(bytes);
    await grant(q, "dir-1", "directory.import", scope, true);
    let ran = false;
    await assert.rejects(
      commitMajorStep(q, "ada", "directory.import", "dir-1", LOCAL, "other-file", async () => {
        ran = true;
      }),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    assert.equal(ran, false);
    const done = await commitMajorStep(q, "ada", "directory.import", "dir-1", LOCAL, scope, async () => "imported");
    assert.equal(done.value, "imported");
    assert.equal(done.proof?.method, "passkey");
  });
});

describe("import and purge crawl", () => {
  const found: { key: string; body: string }[] = [];
  for (const path of walk(join(root, "src"))) {
    const rel = relative(root, path).replaceAll("\\", "/");
    const text = readFileSync(path, "utf8");
    for (const fn of serverFns(text)) {
      if (!looksLikeCommit(fn.name, fn.body)) continue;
      found.push({ key: `${rel}#${fn.name}`, body: fn.body });
    }
  }

  it("finds the gated commits", () => {
    const keys = found.map((row) => row.key);
    for (const key of [
      "src/lib/accounting-import.ts#runImport",
      "src/lib/directory-import.ts#importDirectory",
      "src/lib/shared-import.ts#runSharedImport",
      "src/lib/shared-import.ts#undoSharedImport",
      "src/lib/estimating-workbook.ts#undoEstimatingImport",
      "src/lib/assembly-import.ts#commitAssemblyImport",
      "src/lib/price-lists.ts#submitPriceList",
      "src/lib/price-lists.ts#decidePriceList",
      "src/lib/job-explorer.ts#purgeJobTrash",
      "src/lib/job-explorer.ts#restoreJobTrash",
      "src/lib/job-explorer.ts#setJobTrashRetention",
      "src/lib/cubby-purge.ts#purgeMyFile",
      "src/lib/storage-volume-retire.ts#retireVolume",
      "src/lib/storage-volume-retire.ts#restoreVolume",
      "src/lib/jobs.ts#deleteAttachment",
      "src/lib/shop-catalogs.ts#retireShopCatalog",
      "src/lib/shop-catalogs.ts#unretireShopCatalog",
    ]) {
      assert.ok(keys.includes(key), key);
    }
  });

  it("spends a grant before the write, and names every path that does not", () => {
    const open: string[] = [];
    for (const row of found) {
      const gated = row.body.includes("commitMajorStep(");
      if (!gated) {
        open.push(row.key);
        continue;
      }
      const writeAt = row.body.search(WRITE);
      if (writeAt >= 0) {
        assert.ok(row.body.indexOf("commitMajorStep(") < writeAt, `${row.key} spends the grant before the write`);
      }
    }
    for (const row of ALLOW) {
      assert.ok(row.reason.trim().length > 40, row.key);
      assert.equal(row.reason.includes("\n"), false, row.key);
    }
    assert.deepEqual(open.sort(), ALLOW.map((row) => row.key).sort());
  });

  it("keeps upload, preview, and discard off the grant", () => {
    const shared = readFileSync(join(root, "src/lib/shared-import.ts"), "utf8");
    const books = readFileSync(join(root, "src/lib/accounting-import.ts"), "utf8");
    for (const name of ["uploadSharedImport", "getSharedImportPreview", "saveSharedImportMapping", "discardSharedImport"]) {
      const start = shared.indexOf(`export const ${name}`);
      const body = shared.slice(start, shared.indexOf("\nexport const ", start + 10));
      assert.equal(body.includes("commitMajorStep("), false, name);
    }
    for (const name of ["uploadImport", "getImportPreview", "saveImportMapping", "discardImportBatch"]) {
      const start = books.indexOf(`export const ${name}`);
      const next = books.indexOf("\nexport const ", start + 10);
      const body = books.slice(start, next < 0 ? undefined : next);
      assert.equal(body.includes("commitMajorStep("), false, name);
    }
  });

  it("requires a permit for My Files delete-forever and leaves the timer ungated", () => {
    const office = readFileSync(join(root, "scripts/office-session.js"), "utf8");
    const screen = readFileSync(join(root, "src/components/my-files.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/cubby-purge.ts"), "utf8");
    assert.match(screen, /purgeMyFile\(/);
    assert.match(screen, /myfiles\.purge/);
    assert.match(server, /commitMajorStep\(/);
    assert.match(server, /mintCubbyPurgePermit/);
    const http = office.slice(office.indexOf('if (action === "purge")'), office.indexOf("return send(res, req, 200, { file: publicDoc(await restoreDoc"));
    assert.match(http, /purgePermitOk/);
    assert.ok(http.indexOf("purgePermitOk") < http.indexOf("purgeTrashed"), "the permit is checked before the file is removed");
    const timerAt = office.indexOf("async function purgeAll");
    const timerBody = office.slice(timerAt, office.indexOf("\nasync function ", timerAt + 10));
    assert.match(timerBody, /purgeTrashed\(uid, t, "system"\)/);
    assert.equal(timerBody.includes("purgePermitOk"), false);
  });
});

describe("step-up sits on the commit control", () => {
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");

  it("asks on each of the four screens", () => {
    const screens: [string, string][] = [
      ["src/components/account-books-import.tsx", "accounting.import"],
      ["src/components/directory-import.tsx", "directory.import"],
      ["src/components/shared-import-desk.tsx", "shared.import"],
      ["src/components/job-trash.tsx", "files.purge"],
    ];
    for (const [rel, action] of screens) {
      const src = read(rel);
      assert.match(src, /MajorStepUp/, rel);
      assert.match(src, new RegExp(action.replace(".", "\\.")), rel);
      assert.match(src, /majorCommitNote\(/, rel);
      assert.match(src, /grant === null/, rel);
    }
  });

  it("keeps the purge confirm in the viewport without a nested scroller", () => {
    const trash = read("src/components/job-trash.tsx");
    const list = trash.slice(trash.indexOf("overflow-y-auto"), trash.indexOf("Confirm permanent delete"));
    const confirm = trash.slice(trash.indexOf("Confirm permanent delete"));
    assert.doesNotMatch(list, /MajorStepUp/);
    assert.match(confirm, /files\.purge/);
    assert.equal(confirm.includes("overflow"), false);
    const directory = read("src/components/directory-import.tsx");
    assert.equal(/overflow-(?:auto|y-auto|x-auto)/.test(directory), false);
    const books = read("src/components/account-books-import.tsx");
    const commit = books.slice(books.indexOf('data-help="account-import-commit"'));
    assert.match(commit, /accounting\.import/);
    assert.equal(commit.includes("overflow-y-auto"), false);
  });
});
