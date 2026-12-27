// crok module helper: prints "<id> <status>" for each company_module row with a status override.
// Read-only. Never prints DATABASE_URL. Exit 1 when the database can't be reached.
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
const url = databaseUrlForClient(process.env);
if (!/^postgres(ql)?:\/\//i.test(url)) {
  console.error("DATABASE_URL isn't set (run: sudo crok setup db)");
  process.exit(1);
}
const db = new pg.Client(pgClientOptions(url, { connectionTimeoutMillis: 5000 }));
try {
  await db.connect();
  const t = await db.query("select to_regclass('company_module') is not null as ok");
  if (t.rows[0]?.ok) {
    const r = await db.query("select module_id, status from company_module where status is not null order by module_id");
    for (const row of r.rows) {
      const id = row.module_id === "boss" ? "crok" : row.module_id;
      if (/^[a-z0-9-]+$/.test(id) && /^[a-z_]+$/.test(row.status)) console.log(`${id} ${row.status}`);
    }
  }
  await db.end();
} catch (e) {
  console.error(`database: ${String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/gi, "<url>")}`);
  process.exit(1);
}
