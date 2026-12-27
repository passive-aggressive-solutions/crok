// crok status helper: checks DATABASE_URL connectivity. Prints one line, never the URL.
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { utf8Refusal } from "./db-encoding.mjs";
const url = databaseUrlForClient(process.env);
if (!/^postgres(ql)?:\/\//i.test(url)) {
  console.log("not configured (run: crok setup db)");
  process.exit(1);
}
const db = new pg.Client(pgClientOptions(url, { connectionTimeoutMillis: 5000 }));
try {
  await db.connect();
  const r = await db.query("select current_database() db, pg_encoding_to_char(encoding) enc, split_part(version(), ' ', 2) v from pg_database where datname = current_database()");
  const { db: name, enc, v } = r.rows[0];
  if (enc !== "UTF8") {
    console.log(utf8Refusal(enc, `database ${name}`));
    await db.end();
    process.exit(1);
  }
  console.log(`ok (PostgreSQL ${v}, database ${name}, ${enc})`);
  await db.end();
  process.exit(0);
} catch (e) {
  console.log(`FAILED: ${String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/gi, "<url>")}`);
  process.exit(1);
}
