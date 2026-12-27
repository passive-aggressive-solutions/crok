import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * Apply every migration before 0265, seed an accepted estimate (revision,
 * section, line) and a submitted estimate, then apply 0265. The fill must
 * set shop_id. Every other change, and a change of a shop_id that is already
 * set, must still be refused.
 *
 * @param {import("node:assert/strict")} assert
 */
export async function assertAcceptedEstimateBackfill(assert) {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  try {
    const dir = join(root, "migrations");
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    for (const name of files) {
      if (name >= "0265_estimate_company.sql") continue;
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }

    await db.exec(
      `insert into employees (shop_id, user_id, name, email, role)
       values ('shop-frozen', 'owner-frozen', 'Owner', 'owner@example.com', 'owner')`,
    );
    const accepted = Number(
      (
        await db.query(
          `insert into projects (user_id, year, seq, number, name, client, status, bid_state)
           values ('shop-frozen', 2026, 1, 'E-ACC', 'Accepted bid', 'Pine', 'estimate', 'draft')
           returning id`,
        )
      ).rows[0].id,
    );
    const published = Number(
      (
        await db.query(
          `insert into projects (user_id, year, seq, number, name, client, status, bid_state)
           values ('shop-frozen', 2026, 2, 'E-PUB', 'Submitted bid', 'Pine', 'estimate', 'draft')
           returning id`,
        )
      ).rows[0].id,
    );
    const revision = Number(
      (
        await db.query(
          `insert into estimate_revisions (user_id, project_id, rev, status, snapshot)
           values ('shop-frozen', $1, 1, 'published', '{"items":[]}') returning id`,
          [accepted],
        )
      ).rows[0].id,
    );
    const section = Number(
      (
        await db.query(
          `insert into estimate_sections (user_id, project_id, name, sort_order)
           values ('shop-frozen', $1, 'Gear', 1) returning id`,
          [accepted],
        )
      ).rows[0].id,
    );
    const line = Number(
      (
        await db.query(
          `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, estimate_section_id)
           values ('shop-frozen', $1, 'Gear', 'Breaker', 2, 'ea', 40, $2) returning id`,
          [accepted, section],
        )
      ).rows[0].id,
    );
    await db.query(
      `insert into parts (user_id, part_number, description) values ('shop-frozen', 'BRK-1', 'Breaker')`,
    );
    await db.query(`update projects set name = 'Accepted bid', bid_state = 'accepted' where id = $1`, [accepted]);
    await db.query(`update projects set bid_state = 'published' where id = $1`, [published]);

    await db.exec(readFileSync(join(dir, "0265_estimate_company.sql"), "utf8"));

    const projects = (
      await db.query(`select id, shop_id, name, bid_state from projects order by id`)
    ).rows;
    const byId = new Map(projects.map((row) => [Number(row.id), row]));
    assert.equal(byId.get(accepted).shop_id, "shop-frozen");
    assert.equal(byId.get(accepted).name, "Accepted bid");
    assert.equal(byId.get(accepted).bid_state, "accepted");
    assert.equal(byId.get(published).shop_id, "shop-frozen");
    assert.equal(byId.get(published).name, "Submitted bid");
    assert.equal(byId.get(published).bid_state, "published");

    const rev = (await db.query(`select status, snapshot from estimate_revisions where id = $1`, [revision])).rows[0];
    assert.equal(rev.status, "published");
    assert.match(rev.snapshot, /items/);
    const sec = (await db.query(`select name from estimate_sections where id = $1`, [section])).rows[0];
    assert.equal(sec.name, "Gear");
    const ln = (await db.query(`select description, qty from line_items where id = $1`, [line])).rows[0];
    assert.equal(ln.description, "Breaker");
    assert.equal(Number(ln.qty), 2);
    const part = (await db.query(`select shop_id from parts where part_number = 'BRK-1'`)).rows[0];
    assert.equal(part.shop_id, "shop-frozen");

    await assert.rejects(
      db.query(`update projects set name = 'Renamed' where id = $1`, [accepted]),
      /This estimate was accepted/,
    );
    await assert.rejects(
      db.query(`update projects set client = 'Other' where id = $1`, [accepted]),
      /This estimate was accepted/,
    );
    await assert.rejects(
      db.query(`update projects set shop_id = 'other-shop' where id = $1`, [accepted]),
      /This estimate was accepted/,
    );
    await assert.rejects(
      db.query(`update projects set name = 'Renamed', shop_id = 'shop-frozen' where id = $1`, [accepted]),
      /This estimate was accepted/,
    );
    await assert.rejects(
      db.query(`update projects set name = 'Renamed' where id = $1`, [published]),
      /This revision was submitted/,
    );
    await assert.rejects(
      db.query(`update projects set shop_id = 'other-shop' where id = $1`, [published]),
      /This revision was submitted/,
    );

    const later = Number(
      (
        await db.query(
          `insert into projects (user_id, year, seq, number, name, status, bid_state)
           values ('shop-frozen', 2026, 3, 'E-LATER', 'Later', 'estimate', 'draft')
           returning id`,
        )
      ).rows[0].id,
    );
    await db.query(`update projects set bid_state = 'accepted' where id = $1`, [later]);
    await assert.rejects(
      db.query(`update projects set name = 'Nope', shop_id = 'shop-frozen' where id = $1`, [later]),
      /This estimate was accepted/,
    );
    await db.query(`update projects set shop_id = 'shop-frozen' where id = $1`, [later]);
    const laterRow = (await db.query(`select shop_id, name, bid_state from projects where id = $1`, [later])).rows[0];
    assert.equal(laterRow.shop_id, "shop-frozen");
    assert.equal(laterRow.name, "Later");
    assert.equal(laterRow.bid_state, "accepted");
    await assert.rejects(
      db.query(`update projects set shop_id = 'other-shop' where id = $1`, [later]),
      /This estimate was accepted/,
    );
    await assert.rejects(
      db.query(`update projects set shop_id = null where id = $1`, [later]),
      /This estimate was accepted/,
    );

    const draft = Number(
      (
        await db.query(
          `insert into projects (user_id, year, seq, number, name, status, bid_state)
           values ('shop-frozen', 2026, 4, 'E-DRAFT', 'Draft', 'estimate', 'draft')
           returning id`,
        )
      ).rows[0].id,
    );
    await db.query(`update projects set name = 'Draft renamed', shop_id = 'shop-frozen' where id = $1`, [draft]);
    const draftRow = (await db.query(`select name, shop_id from projects where id = $1`, [draft])).rows[0];
    assert.equal(draftRow.name, "Draft renamed");
    assert.equal(draftRow.shop_id, "shop-frozen");

    await db.exec(readFileSync(join(dir, "0266_api_core.sql"), "utf8"));
    const afterApi = (await db.query(`select shop_id, name, bid_state from projects where id = $1`, [accepted])).rows[0];
    assert.equal(afterApi.shop_id, "shop-frozen");
    assert.equal(afterApi.name, "Accepted bid");
    assert.equal(afterApi.bid_state, "accepted");
    await assert.rejects(
      db.query(`update projects set description = 'Changed' where id = $1`, [accepted]),
      /This estimate was accepted/,
    );

    const def = (
      await db.query(`select pg_get_functiondef('crok_accepted_estimate_frozen()'::regprocedure) as src`)
    ).rows[0].src;
    assert.match(def, /old\.shop_id is null/);
    assert.match(def, /new\.shop_id is not null/);
    assert.match(def, /to_jsonb\(old\) - 'shop_id'/);

    await db.exec(readFileSync(join(root, "migrations/down/0265_estimate_company.sql"), "utf8"));
    const gone = (
      await db.query(
        `select count(*)::int as n from information_schema.columns
          where table_schema = 'public' and table_name = 'projects' and column_name = 'shop_id'`,
      )
    ).rows[0].n;
    assert.equal(Number(gone), 0);
    const still = (await db.query(`select name, bid_state from projects where id = $1`, [accepted])).rows[0];
    assert.equal(still.name, "Accepted bid");
    assert.equal(still.bid_state, "accepted");
    await assert.rejects(
      db.query(`update projects set name = 'Still frozen' where id = $1`, [accepted]),
      /This estimate was accepted/,
    );
    const restored = (
      await db.query(`select pg_get_functiondef('crok_accepted_estimate_frozen()'::regprocedure) as src`)
    ).rows[0].src;
    assert.doesNotMatch(restored, /old\.shop_id is null/);
  } finally {
    await db.close();
  }
}
