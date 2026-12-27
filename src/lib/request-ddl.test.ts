import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const root = join(import.meta.dirname, "..", "..");
const mig = readFileSync(join(root, "migrations", "0140_request_path_ddl.sql"), "utf8");

async function migrate(db: { exec: (sql: string) => Promise<unknown> }, names: string[]) {
  const dir = join(root, "migrations");
  for (const name of names) {
    await db.exec(readFileSync(join(dir, name), "utf8"));
  }
}

describe("migration 0140", () => {
  it("adds the request-path tables and folds eight per-user number counters", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const all = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql")).sort();
    assert.ok(all.includes("0136_job_material_source.sql"));
    assert.ok("0140_request_path_ddl.sql" > "0136_job_material_source.sql");
    const before = all.filter((name) => name < "0140_request_path_ddl.sql");
    await migrate(db, before);

    const codeBefore = (await db.query<{ is_nullable: string }>(
      `select is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'time_segments' and column_name = 'code_id'`,
    )).rows[0];
    assert.equal(codeBefore?.is_nullable, "NO");
    const rolesBefore = (await db.query<{ t: string | null }>(`select to_regclass('public.shop_roles')::text as t`)).rows[0];
    assert.equal(rolesBefore?.t, null);
    const sourceBefore = (await db.query<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
        where table_schema = 'public' and table_name = 'parts' and column_name = 'source_id'`,
    )).rows[0];
    assert.equal(Number(sourceBefore?.n), 0);

    await db.exec(mig);
    await db.exec(mig);

    const codeAfter = (await db.query<{ is_nullable: string }>(
      `select is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'time_segments' and column_name = 'code_id'`,
    )).rows[0];
    assert.equal(codeAfter?.is_nullable, "YES");
    for (const table of ["shop_roles", "role_grants", "employee_records", "shop_files", "print_logos", "mail_settings", "knox_drops", "shop_drops", "catalog_prefs"]) {
      const row = (await db.query<{ t: string | null }>(`select to_regclass($1)::text as t`, [`public.${table}`])).rows[0];
      assert.equal(row?.t, table, table);
    }
    const sourceAfter = (await db.query<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
        where table_schema = 'public' and table_name = 'parts' and column_name in ('source_id', 'catalogs')`,
    )).rows[0];
    assert.equal(Number(sourceAfter?.n), 2);
    const biz = (await db.query<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
        where table_schema = 'public' and table_name = 'projects' and column_name in ('business_pct', 'business_tabs')`,
    )).rows[0];
    assert.equal(Number(biz?.n), 2);

    await db.exec(`
      insert into employees (shop_id, user_id, name, email, role) values
        ('shop-a', 'user-1', 'A', 'a@x', 'estimator'),
        ('shop-a', 'user-2', 'B', 'b@x', 'estimator'),
        ('shop-b', 'user-3', 'C', 'c@x', 'estimator'),
        ('shop-b', 'user-4', 'D', 'd@x', 'estimator'),
        ('shop-a', 'user-5', 'E', 'e@x', 'estimator'),
        ('shop-b', 'user-5', 'E2', 'e2@x', 'estimator');
      insert into projects (user_id, year, seq, number, name)
      values ('user-1', 2026, 4, 'E-0004-2026', 'kept');
      insert into estimate_number_formats
        (shop_id, kind, prefix, pad_width, year_suffix, year_sep, year_first, next_seq)
      values
        ('shop-a', 'estimate', 'E-', 4, true, '-', false, 10),
        ('user-1', 'estimate', 'Z-', 4, true, '-', false, 4),
        ('user-1', 'job', '', 6, false, '-', true, 2),
        ('user-2', 'estimate', 'Z-', 4, true, '-', false, 1),
        ('user-2', 'job', 'H-', 4, false, '-', true, 9),
        ('user-3', 'estimate', 'E-', 4, true, '-', false, 7),
        ('user-3', 'job', '', 6, false, '-', true, 1),
        ('user-4', 'estimate', 'Z-', 4, true, '-', false, 3),
        ('user-4', 'job', '', 6, false, '-', true, 3),
        ('user-5', 'estimate', 'E-', 4, true, '-', false, 8),
        ('user-6', 'job', '', 6, false, '-', true, 6);
    `);
    await db.exec(mig);

    const formats = (await db.query<{
      shop_id: string;
      kind: string;
      prefix: string;
      next_seq: number | string;
    }>(`select shop_id, kind, prefix, next_seq from estimate_number_formats order by shop_id, kind`)).rows.map((row) => ({
      shop_id: row.shop_id,
      kind: row.kind,
      prefix: row.prefix,
      next_seq: Number(row.next_seq),
    }));
    assert.deepEqual(formats, [
      { shop_id: "shop-a", kind: "estimate", prefix: "E-", next_seq: 10 },
      { shop_id: "shop-a", kind: "job", prefix: "H-", next_seq: 9 },
      { shop_id: "shop-b", kind: "estimate", prefix: "E-", next_seq: 7 },
      { shop_id: "shop-b", kind: "job", prefix: "", next_seq: 3 },
      { shop_id: "user-5", kind: "estimate", prefix: "E-", next_seq: 8 },
      { shop_id: "user-6", kind: "job", prefix: "", next_seq: 6 },
    ]);
    const project = (await db.query<{ number: string }>(`select number from projects where user_id = 'user-1'`)).rows[0];
    assert.equal(project?.number, "E-0004-2026");
    const forced = (await db.query<{ relforcerowsecurity: boolean }>(
      `select relforcerowsecurity from pg_class where relname = 'estimate_number_formats'`,
    )).rows[0];
    assert.equal(forced?.relforcerowsecurity, true);
    assert.match(mig, /set local lock_timeout = '2s'/);
    const dedupe = mig.indexOf("delete from expense_items a");
    const unique = mig.indexOf("expense_items_one_per_document");
    assert.ok(dedupe >= 0 && unique > dedupe, "dedupe runs before the unique index");
    for (const indexName of [
      "expense_items_one_per_document",
      "estimate_revisions_project_rev_idx",
      "attachments_project_idx",
      "attachments_user_idx",
      "print_logos_user_idx",
      "shop_files_project_idx",
      "shop_files_job_idx",
      "shop_files_shop_idx",
      "shop_drops_exp_idx",
      "accreditation_logos_shop_idx",
      "storage_volume_job_node_status",
      "storage_volume_job_one_open",
    ]) {
      const row = (await db.query<{ name: string | null }>(`select to_regclass($1)::text as name`, [`public.${indexName}`])).rows[0];
      assert.equal(row?.name, indexName, indexName);
    }

    await db.exec(mig);
    const again = (await db.query<{ shop_id: string; kind: string; next_seq: number | string }>(
      `select shop_id, kind, next_seq from estimate_number_formats order by shop_id, kind`,
    )).rows.map((row) => ({ shop_id: row.shop_id, kind: row.kind, next_seq: Number(row.next_seq) }));
    assert.deepEqual(
      again,
      formats.map((row) => ({ shop_id: row.shop_id, kind: row.kind, next_seq: row.next_seq })),
    );
    await db.close();
  });
});
