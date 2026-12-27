import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Test databases are empty. Mail tables come from migration 0140, not from a request. */
export async function applyMailTables(exec: (sql: string) => Promise<unknown>) {
  const text = readFileSync(join(import.meta.dirname, "..", "..", "..", "migrations", "0140_request_path_ddl.sql"), "utf8");
  const mailCreate = new RegExp("^create\\s+table if not exists mail_", "i");
  const stmts = text
    .split(/;\n/)
    .map((part) => part.trim())
    .filter((part) => mailCreate.test(part));
  if (stmts.length !== 4) throw new Error("Mail tables were not found in migration 0140.");
  await exec(`${stmts.join(";\n")};`);
}
