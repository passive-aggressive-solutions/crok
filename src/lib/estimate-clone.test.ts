/**
 * Cloning an estimate copies the draft and leaves the source alone.
 * Revisions, signatures, accepted state, and job files stay on the source.
 * Shop names here are synthetic.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  CLONE_CONFIRM_MESSAGE,
  CLONE_CONFIRM_WORD,
  cloneConfirmOk,
  cloneEstimateRows,
  copyEstimateName,
  type CloneEstimateInput,
  type CloneQuery,
} from "./estimate-clone-core.ts";

const root = join(import.meta.dirname, "../..");

describe("clone confirm and name", () => {
  it("accepts only the exact word YES", () => {
    assert.equal(CLONE_CONFIRM_WORD, "YES");
    assert.equal(cloneConfirmOk("YES"), true);
    for (const value of ["", "yes", "Yes", "Y", " YES", "YES ", "YESS", "yes "]) {
      assert.equal(cloneConfirmOk(value), false, value);
    }
    assert.match(CLONE_CONFIRM_MESSAGE, /YES/);
  });

  it("prefixes the estimate name", () => {
    assert.equal(copyEstimateName("Panel rebuild"), "Copy of Panel rebuild");
    assert.equal(copyEstimateName("  Panel rebuild  "), "Copy of Panel rebuild");
    assert.equal(copyEstimateName("   "), "Copy of estimate");
  });
});

describe("clone estimate rows", () => {
  it("copies sections, lines, settings, and builder ids, and leaves the rest behind", async () => {
    const { db, q } = await openDb();
    try {
      await seed(q);
      const sourceBefore = await finger(q, "projects", 1);
      const lineBefore = await finger(q, "line_items", 1);
      const partsBefore = await q<{ part_number: string; unit_cost: number; is_assembly: boolean }>(
        `select part_number, unit_cost, is_assembly from parts order by id`,
      );

      const copied = await inTx(db, {
        userId: "shop",
        actorUserId: "clerk",
        sourceId: 1,
        year: 2026,
        seq: 99,
        number: "000099-2026",
      });
      assert.ok(copied);
      assert.equal(copied.number, "000099-2026");
      assert.notEqual(copied.id, 1);

      const project = (
        await q<Record<string, unknown>>(`select * from projects where id = $1`, [copied.id])
      )[0]!;
      assert.equal(project.name, "Copy of Panel rebuild");
      assert.equal(project.user_id, "shop");
      assert.equal(project.status, "estimate");
      assert.equal(project.bid_state, "draft");
      assert.equal(project.created_by, "clerk");
      assert.equal(project.number, "000099-2026");
      assert.equal(Number(project.year), 2026);
      assert.equal(Number(project.seq), 99);
      assert.equal(project.client, "North mill");
      assert.equal(project.description, "Panel scope");
      const due = await q<{ d: string }>(`select to_char(bid_due, 'YYYY-MM-DD') as d from projects where id = $1`, [copied.id]);
      assert.equal(due[0]!.d, "2026-12-01");
      assert.equal(Number(project.overhead_pct), 0.1);
      assert.equal(project.overhead_mode, "fixed");
      assert.equal(Number(project.overhead_amount), 50);
      assert.equal(Number(project.profit_pct), 0.15);
      assert.equal(Number(project.tax_pct), 0.0825);
      assert.equal(project.tax_exempt, false);
      assert.equal(Number(project.business_pct), 0.05);
      assert.equal(project.business_tabs, '["material"]');
      assert.equal(Number(project.misc_pct), 0.03);
      assert.equal(Number(project.labor_profit_pct), 0.12);
      assert.equal(Number(project.material_profit_pct), 0.18);
      assert.equal(project.inhouse_method, "percent");
      assert.equal(Number(project.inhouse_pct), 0.08);
      assert.equal(project.field_method, "rate");
      assert.equal(Number(project.field_pct), 0.04);
      assert.equal(project.print_show_parts, true);
      assert.equal(project.print_show_notes, true);
      assert.equal(Number(project.print_valid_days), 21);
      assert.equal(Number(project.terms_id), 5);
      assert.equal(Number(project.print_logo_id), 4);
      assert.equal(project.accred_logo_ids, "1,2");
      assert.equal(project.proposal_show, "section");
      assert.equal(project.pm_owner, "Desk");
      assert.equal(project.pm_notes, "Call first");
      assert.equal(project.is_test, true);
      assert.equal(project.estimate_number, null);
      assert.equal(project.revised_from, null);
      assert.equal(project.source_estimate_id, null);

      const section = (
        await q<{
          id: number;
          name: string;
          business_pct: number;
          business_material: boolean;
          locked: boolean;
          description: string;
          inhouse_hours: number;
          field_hours: number;
          proposal_notes: boolean;
          print_images: boolean;
        }>(
          `select id, name, business_pct, business_material, locked, description, inhouse_hours, field_hours, proposal_notes, print_images
             from estimate_sections where project_id = $1`,
          [copied.id],
        )
      )[0]!;
      assert.equal(section.name, "Gear");
      assert.equal(Number(section.business_pct), 0.2);
      assert.equal(section.business_material, true);
      assert.equal(section.locked, true);
      assert.equal(section.description, "Panel notes");
      assert.equal(Number(section.inhouse_hours), 3);
      assert.equal(Number(section.field_hours), 4);
      assert.equal(section.proposal_notes, true);
      assert.equal(section.print_images, true);
      assert.notEqual(Number(section.id), 1);

      const images = await q<{ image_id: number; section_id: number }>(
        `select image_id, section_id from estimate_section_images where project_id = $1`,
        [copied.id],
      );
      assert.equal(images.length, 1);
      assert.equal(Number(images[0]!.image_id), 42);
      assert.equal(Number(images[0]!.section_id), Number(section.id));

      const notes = await q<{ caption: string; image_id: number; section_id: number }>(
        `select caption, image_id, section_id from estimate_note_attachments where project_id = $1`,
        [copied.id],
      );
      assert.equal(notes.length, 1);
      assert.equal(notes[0]!.caption, "Riser note");
      assert.equal(Number(notes[0]!.image_id), 43);
      assert.equal(Number(notes[0]!.section_id), Number(section.id));

      const lists = await q<{ id: number; name: string }>(
        `select id, name from part_lists where project_id = $1`,
        [copied.id],
      );
      assert.equal(lists.length, 1);
      assert.equal(lists[0]!.name, "Gear list");
      assert.notEqual(Number(lists[0]!.id), 3);

      const lines = await q<{
        part_number: string;
        description: string;
        unit_cost: number;
        eng_hours: number;
        shop_hours: number;
        purchased: boolean;
        purchased_at: string | null;
        purchased_by: string | null;
        part_list_id: number | null;
        estimate_section_id: number | null;
        builder_item_id: number | null;
        price_list: string | null;
        line_notes: string;
        misc_applies: boolean;
        misc_base: number | null;
        section: string;
      }>(
        `select part_number, description, unit_cost, eng_hours, shop_hours, purchased, purchased_at, purchased_by,
                part_list_id, estimate_section_id, builder_item_id, price_list, line_notes, misc_applies, misc_base, section
           from line_items where project_id = $1 order by sort_order`,
        [copied.id],
      );
      assert.equal(lines.length, 2);
      assert.equal(lines[0]!.part_number, "PN-1");
      assert.equal(lines[0]!.section, "Material");
      assert.equal(Number(lines[0]!.unit_cost), 12.5);
      assert.equal(Number(lines[0]!.eng_hours), 1.5);
      assert.equal(lines[0]!.purchased, false);
      assert.equal(lines[0]!.purchased_at, null);
      assert.equal(lines[0]!.purchased_by, null);
      assert.equal(Number(lines[0]!.part_list_id), Number(lists[0]!.id));
      assert.equal(Number(lines[0]!.estimate_section_id), Number(section.id));
      assert.equal(lines[0]!.price_list, "Vendor book");
      assert.equal(lines[0]!.line_notes, "keep");
      assert.equal(lines[0]!.misc_applies, true);
      assert.equal(Number(lines[0]!.misc_base), 4);
      assert.equal(lines[1]!.part_number, "ASM-1");
      assert.equal(lines[1]!.description, "Panel assembly");
      assert.equal(Number(lines[1]!.shop_hours), 6);
      assert.equal(lines[1]!.builder_item_id, null);

      const items = await q<{ id: number; source_kind: string; part_id: number; part_number: string; pos_x: number }>(
        `select id, source_kind, part_id, part_number, pos_x from estimate_builder_items where project_id = $1 order by part_number`,
        [copied.id],
      );
      assert.equal(items.length, 2);
      const assembly = items.find((row) => row.source_kind === "assembly");
      const part = items.find((row) => row.source_kind === "part");
      assert.ok(assembly && part);
      assert.equal(part.part_number, "PN-1");
      assert.equal(Number(part.part_id), 7);
      assert.equal(Number(part.pos_x), 10);
      assert.equal(assembly.part_number, "ASM-1");
      assert.equal(Number(assembly.part_id), 8);
      assert.notEqual(Number(part.id), 11);
      assert.notEqual(Number(assembly.id), 12);
      assert.equal(Number(lines[0]!.builder_item_id), Number(part.id));

      const caps = await q<{ attr_key: string; attr_value: string }>(
        `select attr_key, attr_value from estimate_builder_capabilities where item_id = $1`,
        [part.id],
      );
      assert.deepEqual(caps, [{ attr_key: "poles", attr_value: "3" }]);

      const links = await q<{ from_item_id: number; to_item_id: number; from_slot: number; to_slot: number }>(
        `select from_item_id, to_item_id, from_slot, to_slot from estimate_builder_links where project_id = $1`,
        [copied.id],
      );
      assert.equal(links.length, 1);
      assert.equal(Number(links[0]!.from_item_id), Number(part.id));
      assert.equal(Number(links[0]!.to_item_id), Number(assembly.id));
      assert.equal(Number(links[0]!.from_slot), 1);
      assert.equal(Number(links[0]!.to_slot), 2);

      const schedule = await q<{ name: string; estimate_section_id: number }>(
        `select name, estimate_section_id from schedule_items where project_id = $1`,
        [copied.id],
      );
      assert.equal(schedule.length, 1);
      assert.equal(schedule[0]!.name, "Rough-in");
      assert.equal(Number(schedule[0]!.estimate_section_id), Number(section.id));

      const costs = await q<{ kind: string; description: string; amount: number; multiplier: number; frozen_rate: number | null }>(
        `select b.kind, r.description, r.amount, r.multiplier, r.frozen_rate
           from estimate_cost_blocks b
           join estimate_cost_rows r on r.block_id = b.id
          where b.project_id = $1
          order by b.kind`,
        [copied.id],
      );
      assert.equal(costs.length, 2);
      assert.equal(costs.find((row) => row.kind === "field")?.description, "Crew travel");
      assert.equal(Number(costs.find((row) => row.kind === "field")?.amount), 80);
      assert.equal(costs.find((row) => row.kind === "project")?.description, "Lift rental");
      assert.equal(Number(costs.find((row) => row.kind === "project")?.amount), 25);
      assert.equal(Number(costs.find((row) => row.kind === "project")?.multiplier), 1.5);
      assert.equal(costs.find((row) => row.kind === "project")?.frozen_rate, null);

      for (const table of [
        "estimate_revisions",
        "estimate_signoffs",
        "contract_reviews",
        "attachments",
        "shop_files",
        "estimate_hour_rates",
        "part_list_events",
      ]) {
        assert.equal(await countFor(q, table, copied.id), 0, table);
        assert.equal(await countFor(q, table, 1), 1, `${table} source`);
      }

      const sourceRate = await q<{ rate: number }>(`select rate from estimate_hour_rates where project_id = 1`);
      assert.equal(Number(sourceRate[0]!.rate), 85);
      const sourceFrozen = await q<{ frozen_rate: number }>(
        `select r.frozen_rate from estimate_cost_rows r
           join estimate_cost_blocks b on b.id = r.block_id
          where b.project_id = 1 and b.kind = 'project'`,
      );
      assert.equal(Number(sourceFrozen[0]!.frozen_rate), 40);

      assert.equal(await finger(q, "projects", 1), sourceBefore);
      assert.equal(await finger(q, "line_items", 1), lineBefore);
      const sourceProject = (await q<{ bid_state: string; name: string }>(`select bid_state, name from projects where id = 1`))[0]!;
      assert.equal(sourceProject.bid_state, "accepted");
      assert.equal(sourceProject.name, "Panel rebuild");
      assert.deepEqual(
        await q(`select part_number, unit_cost, is_assembly from parts order by id`),
        partsBefore,
      );
    } finally {
      await db.close();
    }
  });

  it("refuses another shop and a job, and rolls back when a later write fails", async () => {
    const { db, q } = await openDb();
    try {
      await seed(q);
      const projectsBefore = await count(q, "projects");
      const linesBefore = await count(q, "line_items");

      await assert.rejects(
        () =>
          inTx(db, {
            userId: "other-shop",
            actorUserId: "clerk",
            sourceId: 1,
            year: 2026,
            seq: 2,
            number: "000002-2026",
          }),
        /Estimate not found/,
      );
      await assert.rejects(
        () =>
          inTx(db, {
            userId: "shop",
            actorUserId: "clerk",
            sourceId: 9,
            year: 2026,
            seq: 3,
            number: "000003-2026",
          }),
        /Estimate not found/,
      );
      await assert.rejects(
        () =>
          inTx(db, {
            userId: "shop",
            actorUserId: "clerk",
            sourceId: 4,
            year: 2026,
            seq: 4,
            number: "000004-2026",
          }),
        /Open an estimate to clone it/,
      );
      assert.equal(await count(q, "projects"), projectsBefore);
      assert.equal(await count(q, "line_items"), linesBefore);

      await assert.rejects(
        () =>
          db.transaction(async (tx) => {
            const failing: CloneQuery = async <T>(text: string, params?: unknown[]) => {
              if (/insert into estimate_builder_links/i.test(text)) throw new Error("forced failure");
              return (await tx.query<T>(text, params)).rows;
            };
            await cloneEstimateRows(failing, {
              userId: "shop",
              actorUserId: "clerk",
              sourceId: 1,
              year: 2026,
              seq: 99,
              number: "000099-2026",
            });
          }),
        /forced failure/,
      );
      assert.equal(await count(q, "projects"), projectsBefore);
      assert.equal(await count(q, "line_items"), linesBefore);
      assert.equal(await count(q, "estimate_sections"), 1);
      assert.equal(await count(q, "estimate_builder_items"), 2);
      const names = await q<{ name: string }>(`select name from projects`);
      assert.equal(names.some((row) => row.name.startsWith("Copy of ")), false);
    } finally {
      await db.close();
    }
  });
});

describe("clone estimate screen", () => {
  it("puts a fixed Clone column on the estimates list and requires YES in the dialog and on the server", () => {
    const ui = readFileSync(join(root, "src/components/estimate-clone-button.tsx"), "utf8");
    const list = readFileSync(join(root, "src/components/job-list.tsx"), "utf8");
    const estimates = readFileSync(join(root, "src/routes/estimates.tsx"), "utf8");
    const jobsPage = readFileSync(join(root, "src/routes/jobs.index.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/estimate-clone.ts"), "utf8");
    const core = readFileSync(join(root, "src/lib/estimate-clone-core.ts"), "utf8");
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");

    assert.match(estimates, /cloneEstimates/);
    assert.doesNotMatch(jobsPage, /cloneEstimates/);
    assert.match(list, /data-testid="estimate-clone-col"/);
    assert.match(list, /w-16 shrink-0/);
    assert.match(list, /flex-wrap/);
    assert.match(list, /PHONE_TAPS/);
    const trailing = list.slice(list.indexOf("ml-auto flex shrink-0"));
    assert.ok(trailing.indexOf("CloneColumn") >= 0);
    assert.ok(trailing.indexOf("CloneColumn") < trailing.indexOf("StatusBadge"));

    assert.match(ui, /data-testid="estimate-clone"/);
    assert.match(ui, /data-testid="estimate-clone-pop"/);
    assert.match(ui, /data-testid="estimate-clone-yes"/);
    assert.match(ui, /data-testid="estimate-clone-confirm"/);
    assert.match(ui, /popover="auto"/);
    assert.match(ui, /Estimates cannot be deleted/);
    assert.match(ui, /copyEstimateName/);
    assert.match(ui, /placeAnchoredPanel/);
    assert.match(readFileSync(join(root, "src/lib/ui/pane-frame.ts"), "utf8"), /getBoundingClientRect/);
    assert.doesNotMatch(ui, /inset-0/);
    assert.match(ui, /disabled=\{!cloneConfirmOk\(typed\)/);
    assert.match(ui, /confirm: typed/);
    assert.match(ui, /event\.key !== "Escape"/);
    const submit = ui.slice(ui.indexOf("onSubmit"), ui.indexOf("onKeyDown={onDialogKey}"));
    assert.match(submit, /preventDefault/);
    assert.ok(submit.indexOf("cloneConfirmOk(typed)") < submit.indexOf("save.mutate()"));
    assert.match(submit, /type="submit"|save\.mutate/);

    assert.match(server, /jobEditMiddleware/);
    const create = jobs.slice(jobs.indexOf("export const createJob"), jobs.indexOf("export const patchJob"));
    assert.match(create, /jobEditMiddleware/);
    const handler = server.slice(server.indexOf(".handler"));
    assert.match(handler, /cloneConfirmOk\(data\.confirm\)/);
    assert.match(handler, /CLONE_CONFIRM_MESSAGE/);
    assert.ok(handler.indexOf("cloneConfirmOk") < handler.indexOf("allocateEstimateNumber"));
    assert.match(server, /inCloneTransaction/);
    assert.match(server, /withTransaction/);
    assert.match(server, /pg\.transaction/);
    assert.match(server, /actorUserId: context\.actorUserId/);
    assert.match(server, /loadJobForUser\(context\.userId/);
    assert.doesNotMatch(
      core,
      /insert into estimate_revisions|insert into estimate_signoffs|insert into contract_reviews|insert into attachments|insert into shop_files|insert into estimate_hour_rates|insert into part_list_events/,
    );
    assert.doesNotMatch(core, /update projects/);
  });
});

type Db = {
  query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  exec: (text: string) => Promise<unknown>;
  transaction: <T>(fn: (tx: { query: <R>(text: string, params?: unknown[]) => Promise<{ rows: R[] }> }) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

async function openDb(): Promise<{ db: Db; q: CloneQuery }> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite() as unknown as Db;
  await db.exec(`
    create table projects (
      id serial primary key,
      user_id text not null,
      year int not null default 2026,
      seq int not null default 1,
      number text not null,
      name text not null default '',
      client text not null default '',
      crm_account_id text,
      description text not null default '',
      bid_due date,
      overhead_pct double precision not null default 0,
      profit_pct double precision not null default 0,
      tax_pct double precision not null default 0,
      tax_exempt boolean not null default false,
      business_pct double precision not null default 0,
      business_tabs text not null default '[]',
      overhead_mode text not null default 'rate',
      overhead_amount double precision not null default 0,
      profit_mode text not null default 'rate',
      profit_amount double precision not null default 0,
      business_mode text not null default 'rate',
      business_amount double precision not null default 0,
      business_from_sections boolean not null default false,
      tax_scope text not null default 'lines',
      tax_material boolean not null default true,
      tax_labor boolean not null default false,
      labor_basis text not null default 'percent',
      labor_profit_pct double precision not null default 0,
      material_profit_pct double precision not null default 0,
      misc_pct double precision not null default 0,
      inhouse_method text not null default 'percent',
      inhouse_pct double precision not null default 0,
      field_method text not null default 'percent',
      field_pct double precision not null default 0,
      print_show_parts boolean not null default false,
      print_show_notes boolean not null default false,
      print_show_sigs boolean not null default false,
      print_valid_days int not null default 30,
      terms_id int,
      print_logo_id int,
      pm_owner text not null default '',
      pm_notes text not null default '',
      accred_logo_ids text not null default '',
      accred_placement text not null default '',
      proposal_show text not null default 'itemized',
      job_start date,
      job_finish date,
      is_test boolean not null default false,
      created_by text,
      status text not null default 'estimate',
      bid_state text not null default 'draft',
      estimate_number text,
      revised_from int,
      source_estimate_id int
    );
    create unique index projects_user_number_idx on projects (user_id, number);
    create table estimate_sections (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      name text not null,
      sort_order int not null default 0,
      is_default boolean not null default false,
      locked boolean not null default false,
      business_pct double precision not null default 0,
      business_material boolean not null default false,
      business_labor boolean not null default false,
      business_rest boolean not null default false,
      description text not null default '',
      inhouse_hours double precision not null default 0,
      field_hours double precision not null default 0,
      proposal_notes boolean not null default false,
      print_images boolean not null default false
    );
    create table estimate_section_images (
      id serial primary key,
      shop_id text not null,
      project_id int not null,
      section_id int not null,
      image_id bigint not null,
      sort_order int not null default 0
    );
    create table estimate_note_attachments (
      id serial primary key,
      shop_id text not null,
      project_id int not null,
      section_id int not null,
      image_id bigint not null,
      caption text not null default '',
      sort_order int not null default 0
    );
    create table part_lists (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      name text not null,
      sort_order int not null default 0,
      created_by text
    );
    create table line_items (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      section text not null default 'Material',
      part_number text not null default '',
      description text not null default '',
      qty double precision not null default 1,
      unit text not null default 'ea',
      unit_cost double precision not null default 0,
      sort_order int not null default 0,
      part_list_id int,
      line_notes text not null default '',
      purchased boolean not null default false,
      purchased_at timestamptz,
      purchased_by text,
      source_format text,
      estimate_section_id int,
      price_list text,
      eng_hours double precision not null default 0,
      eng_ot_hours double precision not null default 0,
      shop_hours double precision not null default 0,
      su_db_hours double precision not null default 0,
      su_db_ot_hours double precision not null default 0,
      sb_hours double precision not null default 0,
      sb_ot_hours double precision not null default 0,
      shop_wire_hours double precision not null default 0,
      misc_applies boolean not null default false,
      misc_base double precision,
      misc_resolved boolean not null default false,
      builder_item_id int
    );
    create table estimate_builder_items (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      part_id int,
      source_kind text not null,
      part_number text not null default '',
      name text not null default '',
      pos_x double precision not null default 0,
      pos_y double precision not null default 0,
      unit text not null default 'ea',
      unit_cost double precision not null default 0,
      qty double precision not null default 1,
      belongs_to text not null default '',
      power_zone text not null default '',
      load_amps double precision not null default 99,
      load_type text not null default 'AC',
      receives_from_1 text not null default '',
      receives_from_2 text not null default '',
      receives_from_3 text not null default '',
      receives_from_4 text not null default '',
      receives_from_5 text not null default '',
      sends_to_1 text not null default '',
      sends_to_2 text not null default '',
      sends_to_3 text not null default '',
      sends_to_4 text not null default '',
      sends_to_5 text not null default ''
    );
    create table estimate_builder_capabilities (
      item_id int not null,
      slot smallint not null,
      attr_key text not null default '',
      attr_value text not null default '',
      primary key (item_id, slot)
    );
    create table estimate_builder_links (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      from_item_id int not null,
      to_item_id int not null,
      from_slot smallint not null,
      to_slot smallint not null
    );
    create table schedule_items (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      name text not null,
      start_on date,
      finish_on date,
      pct double precision not null default 0,
      notes text not null default '',
      estimate_section_id int
    );
    create table estimate_cost_blocks (
      id serial primary key,
      project_id int not null,
      kind text not null,
      enabled boolean not null default false,
      spread boolean not null default false,
      unique (project_id, kind)
    );
    create table estimate_cost_rows (
      id serial primary key,
      block_id int not null,
      sort_order int not null default 0,
      row_kind text not null,
      description text not null default '',
      hour_code text,
      tab_item_id int,
      hours double precision not null default 0,
      category text,
      amount double precision not null default 0,
      multiplier double precision not null default 1,
      bm_pct double precision not null default 0,
      frozen_rate double precision,
      frozen_category text
    );
    create table parts (
      id int primary key,
      user_id text not null,
      part_number text not null,
      unit_cost double precision not null,
      is_assembly boolean not null default false
    );
    create table estimate_revisions (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      rev int not null,
      status text not null,
      snapshot text not null default ''
    );
    create table estimate_signoffs (
      id serial primary key,
      project_id int not null,
      revision_id int not null,
      status text not null
    );
    create table contract_reviews (
      id serial primary key,
      shop_id text not null,
      project_id int not null,
      status text not null
    );
    create table attachments (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      filename text not null
    );
    create table shop_files (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      filename text not null
    );
    create table estimate_hour_rates (
      project_id int not null,
      hour_code text not null,
      rate double precision not null
    );
    create table part_list_events (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      action text not null
    );
  `);
  const q: CloneQuery = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return { db, q };
}

async function seed(q: CloneQuery) {
  await q(
    `insert into projects (
       id, user_id, year, seq, number, name, client, description, bid_due,
       overhead_pct, overhead_mode, overhead_amount, profit_pct, tax_pct, business_pct, business_tabs, misc_pct,
       labor_profit_pct, material_profit_pct, inhouse_method, inhouse_pct, field_method, field_pct,
       print_show_parts, print_show_notes, print_valid_days, terms_id, print_logo_id, accred_logo_ids, proposal_show,
       pm_owner, pm_notes, is_test, created_by, status, bid_state, estimate_number, revised_from, source_estimate_id
     ) values (
       1, 'shop', 2025, 3, '000003-2025', 'Panel rebuild', 'North mill', 'Panel scope', '2026-12-01',
       0.1, 'fixed', 50, 0.15, 0.0825, 0.05, '["material"]', 0.03,
       0.12, 0.18, 'percent', 0.08, 'rate', 0.04,
       true, true, 21, 5, 4, '1,2', 'section',
       'Desk', 'Call first', true, 'author', 'estimate', 'accepted', 'E-OLD', 9, 8
     )`,
  );
  await q(
    `insert into projects (id, user_id, number, name, status, bid_state) values
      (4, 'shop', '000004-2026', 'Won job', 'won', 'accepted'),
      (9, 'other-shop', '000009-2026', 'West dock', 'estimate', 'draft')`,
  );
  await q(
    `insert into estimate_sections (
       id, user_id, project_id, name, sort_order, is_default, locked,
       business_pct, business_material, business_labor, description, inhouse_hours, field_hours,
       proposal_notes, print_images
     ) values (
       1, 'shop', 1, 'Gear', 0, true, true,
       0.2, true, true, 'Panel notes', 3, 4,
       true, true
     )`,
  );
  await q(
    `insert into estimate_section_images (shop_id, project_id, section_id, image_id, sort_order)
     values ('shop', 1, 1, 42, 0)`,
  );
  await q(
    `insert into estimate_note_attachments (shop_id, project_id, section_id, image_id, caption, sort_order)
     values ('shop', 1, 1, 43, 'Riser note', 0)`,
  );
  await q(
    `insert into part_lists (id, user_id, project_id, name, sort_order, created_by)
     values (3, 'shop', 1, 'Gear list', 0, 'author')`,
  );
  await q(
    `insert into line_items (
       id, user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
       part_list_id, line_notes, purchased, purchased_at, purchased_by, price_list, estimate_section_id,
       eng_hours, shop_hours, misc_applies, misc_base, misc_resolved, builder_item_id
     ) values
      (1, 'shop', 1, 'Material', 'PN-1', 'Sample plate', 2, 'ea', 12.5, 0,
       3, 'keep', true, '2026-01-02', 'buyer', 'Vendor book', 1,
       1.5, 0, true, 4, true, 11),
      (2, 'shop', 1, 'Labor', 'ASM-1', 'Panel assembly', 1, 'ea', 40, 1,
       null, '', false, null, null, null, 1,
       0, 6, false, null, false, null)`,
  );
  await q(
    `insert into parts (id, user_id, part_number, unit_cost, is_assembly) values
      (7, 'shop', 'PN-1', 99, false),
      (8, 'shop', 'ASM-1', 40, true)`,
  );
  await q(
    `insert into estimate_builder_items (
       id, user_id, project_id, part_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, load_amps, load_type
     ) values
      (11, 'shop', 1, 7, 'part', 'PN-1', 'Breaker', 10, 20, 'ea', 12.5, 12, 'AC'),
      (12, 'shop', 1, 8, 'assembly', 'ASM-1', 'Panel assembly', 30, 40, 'ea', 40, 99, 'AC')`,
  );
  await q(
    `insert into estimate_builder_capabilities (item_id, slot, attr_key, attr_value) values (11, 1, 'poles', '3')`,
  );
  await q(
    `insert into estimate_builder_links (user_id, project_id, from_item_id, to_item_id, from_slot, to_slot)
     values ('shop', 1, 11, 12, 1, 2)`,
  );
  await q(
    `insert into schedule_items (user_id, project_id, name, pct, notes, estimate_section_id)
     values ('shop', 1, 'Rough-in', 10, 'First pass', 1)`,
  );
  await q(
    `insert into estimate_cost_blocks (id, project_id, kind, enabled, spread) values
      (1, 1, 'project', true, false),
      (2, 1, 'field', true, true)`,
  );
  await q(
    `insert into estimate_cost_rows (block_id, sort_order, row_kind, description, hours, category, amount, multiplier, bm_pct, frozen_rate, frozen_category)
     values
      (1, 0, 'fixed', 'Lift rental', 0, 'labor', 25, 1.5, 0, 40, 'labor'),
      (2, 0, 'fixed', 'Crew travel', 0, 'labor', 80, 1, 0, 15, 'labor')`,
  );
  await q(`insert into estimate_revisions (user_id, project_id, rev, status, snapshot) values ('shop', 1, 1, 'published', '{"lines":[]}')`);
  await q(`insert into estimate_signoffs (project_id, revision_id, status) values (1, 1, 'approved')`);
  await q(`insert into contract_reviews (shop_id, project_id, status) values ('shop', 1, 'open')`);
  await q(`insert into attachments (user_id, project_id, filename) values ('shop', 1, 'spec.pdf')`);
  await q(`insert into shop_files (user_id, project_id, filename) values ('shop', 1, 'spec.pdf')`);
  await q(`insert into estimate_hour_rates (project_id, hour_code, rate) values (1, 'eng', 85)`);
  await q(`insert into part_list_events (user_id, project_id, action) values ('shop', 1, 'add')`);
  await q(`select setval('projects_id_seq', (select max(id) from projects))`);
  await q(`select setval('estimate_sections_id_seq', (select max(id) from estimate_sections))`);
  await q(`select setval('part_lists_id_seq', (select max(id) from part_lists))`);
  await q(`select setval('line_items_id_seq', (select max(id) from line_items))`);
  await q(`select setval('estimate_builder_items_id_seq', (select max(id) from estimate_builder_items))`);
  await q(`select setval('estimate_cost_blocks_id_seq', (select max(id) from estimate_cost_blocks))`);
}

async function finger(q: CloneQuery, table: "projects" | "line_items", id: number): Promise<string> {
  const rows = await q<{ fp: unknown }>(`select to_jsonb(${table}) as fp from ${table} where id = $1`, [id]);
  return JSON.stringify(rows[0]?.fp ?? null);
}

async function count(q: CloneQuery, table: string): Promise<number> {
  const rows = await q<{ n: number }>(`select count(*)::int as n from ${table}`);
  return Number(rows[0]?.n ?? 0);
}

async function countFor(q: CloneQuery, table: string, projectId: number): Promise<number> {
  const rows = await q<{ n: number }>(`select count(*)::int as n from ${table} where project_id = $1`, [projectId]);
  return Number(rows[0]?.n ?? 0);
}

function inTx(db: Db, input: CloneEstimateInput) {
  return db.transaction(async (tx) => {
    const q: CloneQuery = async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows;
    return cloneEstimateRows(q, input);
  });
}
