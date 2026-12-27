import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  MAJOR_ACTIONS,
  STEP_UP_GRANT,
  STEP_UP_USED,
  assertMajorGrantReady,
  commitMajorStep,
  majorCommitNote,
  majorProofText,
  type MajorAction,
  type Q,
} from "./mfa-methods-core.ts";

const LOCAL = { CROK_AUTH_MODE: "local" };
const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };
const root = join(import.meta.dirname, "..", "..", "..");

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
    create table probe (id int primary key, note text not null);
    create table line_items (
      id int primary key,
      project_id int not null,
      estimate_section_id int
    );
  `);
  await q(`insert into line_items (id, project_id, estimate_section_id) values (1, 9, 1)`);
  return { pg, q };
}

async function grant(q: Q, id: string, action: string, scope: string, method = "passkey") {
  await q(
    `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
     values ($1, 'ada', $2, $3, $4, now() + interval '10 minutes')`,
    [id, action, scope, method],
  );
}

describe("major step-up commit", () => {
  it("does not run the change for an empty, used, or mismatched grant", async () => {
    const { q } = await shop();
    for (const action of Object.keys(MAJOR_ACTIONS) as MajorAction[]) {
      let ran = false;
      await assert.rejects(
        commitMajorStep(q, "ada", action, "", LOCAL, "scope-1", async () => {
          ran = true;
        }),
        (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
      );
      assert.equal(ran, false, action);
    }
    await grant(q, "used-1", "parts.merge", "7", "totp");
    await q(`update shop_mfa_step set used_at = now() where id = 'used-1'`);
    let ran = false;
    await assert.rejects(
      commitMajorStep(q, "ada", "parts.merge", "used-1", LOCAL, "7", async () => {
        ran = true;
      }),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_USED,
    );
    assert.equal(ran, false);
    await grant(q, "other", "people.remove", "example.com", "email");
    ran = false;
    await assert.rejects(
      commitMajorStep(q, "ada", "catalog.purge", "other", LOCAL, "Widgets", async () => {
        ran = true;
      }),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    assert.equal(ran, false);
  });

  it("returns proof for every gated action and rolls both back when the change fails", async () => {
    const { pg, q } = await shop();
    for (const action of Object.keys(MAJOR_ACTIONS) as MajorAction[]) {
      const id = `ok-${action}`;
      await grant(q, id, action, "scope-1", action === "passkey.reset" ? "totp" : "passkey");
      const done = await commitMajorStep(q, "ada", action, id, LOCAL, "scope-1", async () => ({ saved: action }));
      assert.equal(done.value.saved, action);
      assert.equal(done.proof?.spent, true);
      assert.equal(done.proof?.committed, true);
      assert.equal(done.proof?.action, action);
      assert.equal(done.proof?.method, action === "passkey.reset" ? "totp" : "passkey");
      assert.match(majorProofText(done.proof) ?? "", /Confirmed with /);
      const spec = MAJOR_ACTIONS[action];
      if ("hold" in spec && spec.hold) {
        const held = await commitMajorStep(q, "ada", action, "", LOCAL, "scope-1", async () => ({ saved: "held" }));
        assert.equal(held.value.saved, "held");
        assert.equal(held.proof?.method, done.proof?.method);
      } else {
        await assert.rejects(commitMajorStep(q, "ada", action, id, LOCAL, "scope-1", async () => ({ saved: action })));
      }
    }
    await grant(q, "roll", "section.remove", "9:1", "email");
    await assert.rejects(
      pg.transaction(async (tx) => {
        const txq: Q = async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows;
        await commitMajorStep(txq, "ada", "section.remove", "roll", LOCAL, "9:1", async () => {
          await txq(`update line_items set estimate_section_id = 2 where id = 1`);
          throw new Error("stop the remove");
        });
      }),
      /stop the remove/,
    );
    const spent = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'roll'`);
    assert.equal(spent[0]?.used_at ?? null, null);
    const lines = await q<{ estimate_section_id: number }>(`select estimate_section_id from line_items where id = 1`);
    assert.equal(lines[0]?.estimate_section_id, 1);
    const off = await commitMajorStep(q, "ada", "section.remove", "", DEMO, "9:1", async () => "moved");
    assert.equal(off.value, "moved");
    assert.equal(off.proof, null);
    assert.equal(majorCommitNote("", null, "Removed.").ok, true);
    assert.equal(majorCommitNote("", null, "Removed.").text, "Removed.");
    const missing = majorCommitNote("grant-1", null, "Removed.");
    assert.equal(missing.ok, false);
    assert.equal(missing.text.includes("["), false);
    const shown = majorCommitNote(
      "grant-1",
      { method: "passkey", spent: true, action: "section.remove", committed: true },
      "Removed.",
    );
    assert.equal(shown.ok, true);
    if (shown.ok) assert.equal(shown.text, "Removed. Confirmed with passkey");
    assert.equal(majorProofText({ method: "email", spent: true, action: "company.export", committed: true }), "Confirmed with secure email");
    assert.equal(majorProofText({ method: "totp", spent: true, action: "parts.merge", committed: true }), "Confirmed with authenticator");
    assert.equal(majorProofText({ method: "passkey", spent: true, action: "section.remove", committed: false }), null);
    await assertMajorGrantReady(q, "ada", "section.remove", "", DEMO, "9:1");
    await assert.rejects(assertMajorGrantReady(q, "ada", "section.remove", "", LOCAL, "9:1"), new Error(STEP_UP_GRANT));
  });

  it("shows proof only from the commit, and each gated screen asks for it", () => {
    const read = (rel: string) => readFileSync(join(root, rel), "utf8");
    const step = read("src/components/major-step-up.tsx");
    assert.doesNotMatch(step, /Sign-in method confirmed/);
    assert.doesNotMatch(step, /Confirmed with passkey/);
    for (const rel of [
      "src/components/section-tabs.tsx",
      "src/components/catalog-lifecycle.tsx",
      "src/components/company-data.tsx",
      "src/components/part-duplicates.tsx",
      "src/components/remove-people.tsx",
      "src/components/estimating-workbook-desk.tsx",
      "src/components/assembly-block-sync.tsx",
      "src/components/account-books-import.tsx",
      "src/components/directory-import.tsx",
      "src/components/shared-import-desk.tsx",
      "src/components/job-trash.tsx",
    ]) {
      assert.match(read(rel), /majorCommitNote\(/, rel);
    }
    const wired: [string, string][] = [
      ["src/lib/estimate-section-remove.ts", "section.remove"],
      ["src/lib/shop-catalogs.ts", "catalog.purge"],
      ["src/lib/shop-catalogs.ts", "catalog.purge-unused"],
      ["src/lib/company-archive.ts", "company.export"],
      ["src/lib/company-archive.ts", "company.restore"],
      ["src/lib/company-archive.ts", "company.reset"],
      ["src/lib/remove-people.ts", "people.remove"],
      ["src/lib/user-flags-core.ts", "people.developer"],
      ["src/lib/estimating-workbook.ts", "workbook.import"],
      ["src/lib/assembly-block.ts", "assembly.blocks"],
      ["src/lib/estimating-workbook.ts", "workbook.history"],
      ["src/lib/part-duplicates.ts", "parts.merge"],
      ["src/lib/auth/passkey-admin.ts", "passkey.reset"],
      ["src/lib/auth/passkey-admin.ts", "passkey.only"],
      ["src/lib/contract-review.ts", "contract.sign"],
      ["src/routes/api/company-export.ts", "company.restore"],
      ["src/lib/accounting-import.ts", "accounting.import"],
      ["src/lib/directory-import.ts", "directory.import"],
      ["src/lib/shared-import.ts", "shared.import"],
      ["src/lib/job-explorer.ts", "files.purge"],
      ["src/lib/lan-only.ts", "lan_only.set"],
    ];
    for (const [rel, action] of wired) {
      const src = read(rel);
      assert.match(src, /commitMajorStep\(/, rel);
      assert.match(src, new RegExp(action.replace(".", "\\.")), rel);
    }
    assert.match(read("src/lib/estimate-sections.ts"), /inShopTransaction/);
    assert.match(read("src/lib/shop-catalogs.ts"), /inShopTransaction/);
    assert.match(read("src/lib/company-archive.ts"), /inShopTransaction/);
    assert.match(read("src/routes/api/company-export.ts"), /inShopTransaction/);
    assert.match(read("src/components/section-tabs.tsx"), /key=\{removing\}/);
    assert.match(read("src/components/section-tabs.tsx"), /useState<string \| null>\(null\)/);
    assert.match(read("src/components/section-tabs.tsx"), /if \(!noted\.ok\)/);
    assert.doesNotMatch(read("src/components/section-tabs.tsx"), /section-remove-proof/);
  });
});
