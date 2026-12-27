import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DATASETS } from "./report-spec.ts";
import { lookupJobOffice, lookupProposalOfficeId } from "./job-office-match.ts";

describe("job office lookup stays inside the shop", () => {
  it("two shops that share a job number keep their own office, and the estimate id beats the number", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table projects (
        id int primary key,
        user_id text not null,
        number text not null,
        name text not null,
        status text not null
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text,
        name text not null
      );
      create table office_locations (
        id int primary key,
        shop_id text not null,
        name text not null,
        time_zone text not null
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        source_ref text not null default '',
        source_project_id int,
        office_id int,
        year int
      );
      create table estimate_sections (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        name text not null
      );
      create table schedule_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        name text not null,
        start_on date,
        finish_on date,
        pct int not null default 0,
        estimate_section_id int
      );
      insert into projects (id, user_id, number, name, status) values
        (10, 'user-h', '2026-0007', 'Our job', 'active'),
        (11, 'user-l', '2026-0007', 'Lex job', 'active'),
        (12, 'user-h', '2026-0099', 'Linked', 'active');
      insert into employees (shop_id, user_id, name) values
        ('harbor', 'user-h', 'Harbor'),
        ('lex', 'user-l', 'Lexington');
      insert into office_locations (id, shop_id, name, time_zone) values
        (1, 'harbor', 'Harbor Main', 'America/New_York'),
        (2, 'lex', 'Denver', 'America/Denver'),
        (3, 'harbor', 'Harbor Branch', 'America/Chicago');
      insert into field_jobs (user_id, shop_id, number, source_project_id, office_id, year) values
        ('user-h', 'harbor', '2026-0099', 12, 1, 2026),
        ('user-h', 'harbor', '2026-0099', null, 3, 2024),
        ('user-h', 'harbor', '2026-0007', null, 1, 2026),
        ('user-l', 'lex', '2026-0007', 11, 2, 2026);
      insert into schedule_items (user_id, project_id, name, start_on, finish_on, pct) values
        ('user-h', 10, 'Rough-in', '2026-03-10', '2026-03-20', 40),
        ('user-l', 11, 'Rough-in', '2026-03-10', '2026-03-20', 40),
        ('user-h', 12, 'Trim', '2026-04-01', '2026-04-10', 10);
    `);
    const q = async (text: string, params?: unknown[]) =>
      (await db.query(text, params)).rows as { name: string | null; time_zone: string | null }[];

    const sharedNumber = await lookupJobOffice(q, 10, "2026-0007", "harbor");
    assert.equal(sharedNumber.name, "Harbor Main");
    assert.equal(sharedNumber.timeZone, "America/New_York");

    const lex = await lookupJobOffice(q, 11, "2026-0007", "lex");
    assert.equal(lex.name, "Denver");
    assert.equal(lex.timeZone, "America/Denver");

    const byId = await lookupJobOffice(q, 12, "2026-0099", "harbor");
    assert.equal(byId.name, "Harbor Main");
    assert.equal(byId.timeZone, "America/New_York");

    const report = async (userId: string) =>
      (await db.query(DATASETS.schedule_progress.baseSql, [[userId]])).rows as {
        job_number: string;
        office: string;
        office_zone: string;
      }[];
    const harborRows = await report("user-h");
    const harborShared = harborRows.find((r) => r.job_number === "2026-0007");
    const harborLinked = harborRows.find((r) => r.job_number === "2026-0099");
    assert.equal(harborShared?.office, "Harbor Main");
    assert.equal(harborShared?.office_zone, "America/New_York");
    assert.equal(harborLinked?.office, "Harbor Main");
    assert.equal(harborLinked?.office_zone, "America/New_York");
    const lexRows = await report("user-l");
    assert.equal(lexRows.length, 1);
    assert.equal(lexRows[0].office, "Denver");
    assert.equal(lexRows[0].office_zone, "America/Denver");

    const jobs = readFileSync(join(import.meta.dirname, "jobs.ts"), "utf8");
    assert.match(jobs, /lookupJobOffice\(/);
    const idQ = async (text: string, params?: unknown[]) =>
      (await db.query(text, params)).rows as { id?: number | string | null }[];
    assert.equal(await lookupProposalOfficeId(idQ, 10, "2026-0007", "harbor"), 1);
    assert.equal(await lookupProposalOfficeId(idQ, 12, "2026-0099", "harbor"), 1);
    assert.equal(await lookupProposalOfficeId(idQ, 11, "2026-0007", "lex"), 2);
    assert.equal(await lookupProposalOfficeId(idQ, 11, "2026-0007", "harbor"), 1);
    await db.close();
  });
});
