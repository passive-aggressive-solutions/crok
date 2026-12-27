/**
 * Cross-tenant vault. Another shop must not list, check out, check in, or pack
 * our file. A missing id and their id answer the same "File not found".
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Query } from "./accounting-core.ts";
import {
  VAULT_CHECKED_OUT,
  VAULT_NOT_FOUND,
  checkoutVaultFor,
  listVaultRows,
  todayVaultRows,
  type VaultScope,
} from "./vault-shop.ts";

const ada = (): VaultScope => ({ userId: "ada", users: ["ada", "cam", "shop-a"], bypass: false });
const bea = (): VaultScope => ({ userId: "bea", users: ["bea", "shop-b"], bypass: false });
const dev = (): VaultScope => ({ userId: "dev", users: ["dev"], bypass: true });

let q: Query;
let ours: number;
let mate: number;
let theirs: number;

async function rejected(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

describe("vault files stay in the shop", { concurrency: 1 }, () => {
  before(async () => {
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table "user" (id text primary key, name text, email text);
      create table vault_pockets (
        id serial primary key,
        label text not null
      );
      create table vault_files (
        id serial primary key,
        user_id text not null,
        created_by text not null,
        updated_by text not null,
        filename text not null,
        content_type text not null default 'application/octet-stream',
        size int not null default 0,
        data bytea,
        job_ref text not null default '',
        note text not null default '',
        locked_by text,
        locked_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        pocket_id int
      );
      create table vault_events (
        id serial primary key,
        file_id int not null,
        action text not null,
        user_id text not null,
        at timestamptz not null default now()
      );
    `);
    const stamp = "2026-06-15 16:00:00+00";
    const add = async (user: string, name: string, bytes: string) => {
      const rows = await q<{ id: number }>(
        `insert into vault_files (user_id, created_by, updated_by, filename, data, updated_at)
         values ($1,$1,$1,$2,$3,$4) returning id`,
        [user, name, Buffer.from(bytes), stamp],
      );
      return Number(rows[0].id);
    };
    ours = await add("ada", "ours.pdf", "OURS-BYTES");
    mate = await add("cam", "mate.pdf", "MATE-BYTES");
    theirs = await add("bea", "theirs.pdf", "THEIR-BYTES");
    await q(`update vault_files set updated_by = 'ada' where id = $1`, [theirs]);
  });

  it("lists the shop's files and not another shop's", async () => {
    const mine = (await listVaultRows(q, ada())).map((r) => r.filename).sort();
    assert.deepEqual(mine, ["mate.pdf", "ours.pdf"]);
    const other = (await listVaultRows(q, bea())).map((r) => r.filename);
    assert.deepEqual(other, ["theirs.pdf"]);
    const all = (await listVaultRows(q, dev())).map((r) => r.filename).sort();
    assert.deepEqual(all, ["mate.pdf", "ours.pdf", "theirs.pdf"]);
  });

  it("refuses checkout and check-in of another shop with the missing-id message", async () => {
    const missing = await rejected(checkoutVaultFor(q, ada(), 999999, true));
    const foreign = await rejected(checkoutVaultFor(q, ada(), theirs, true));
    const checkIn = await rejected(checkoutVaultFor(q, ada(), theirs, false));
    assert.equal(missing, VAULT_NOT_FOUND);
    assert.equal(foreign, missing);
    assert.equal(checkIn, missing);
    const row = await q<{ locked_by: string | null }>(`select locked_by from vault_files where id = $1`, [theirs]);
    assert.equal(row[0].locked_by, null);
    const events = await q<{ n: number }>(
      `select count(*)::int as n from vault_events where file_id = $1 and action in ('out','in')`,
      [theirs],
    );
    assert.equal(Number(events[0].n), 0);
  });

  it("checks out a shop file, and blocks a second person, including a teammate's file", async () => {
    const taken = await checkoutVaultFor(q, ada(), ours, true);
    assert.equal(taken.filename, "ours.pdf");
    const locked = await q<{ locked_by: string }>(`select locked_by from vault_files where id = $1`, [ours]);
    assert.equal(locked[0].locked_by, "ada");
    const clash = await rejected(checkoutVaultFor(q, { ...ada(), userId: "cam" }, ours, true));
    assert.equal(clash, VAULT_CHECKED_OUT);
    const mateTaken = await checkoutVaultFor(q, ada(), mate, true);
    assert.equal(mateTaken.filename, "mate.pdf");
    await checkoutVaultFor(q, ada(), ours, false);
    const back = await q<{ locked_by: string | null }>(`select locked_by from vault_files where id = $1`, [ours]);
    assert.equal(back[0].locked_by, null);
  });

  it("does not pack another shop's bytes even if this user was written as updated_by", async () => {
    await q(
      `update vault_files set updated_at = '2026-06-15 16:00:00+00', updated_by = 'ada' where id = any($1::int[])`,
      [[ours, theirs]],
    );
    const pack = await todayVaultRows(q, ada(), "2026-06-15");
    assert.deepEqual(pack.map((r) => r.filename), ["ours.pdf"]);
    const blob = pack.map((r) => Buffer.from(r.data ?? []).toString()).join("\n");
    assert.equal(blob.includes("THEIR-BYTES"), false);
    assert.equal(blob.includes("OURS-BYTES"), true);
  });

  it("the vault server functions call the shop helpers", () => {
    const src = readFileSync(join(import.meta.dirname, "vault.ts"), "utf8");
    assert.match(src, /listVaultRows/);
    assert.match(src, /checkoutVaultFor/);
    assert.match(src, /todayVaultRows/);
    assert.doesNotMatch(src, /from vault_files where id = \$1`/);
  });
});
