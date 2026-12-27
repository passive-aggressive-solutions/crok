/**
 * CROK stores names, notes, and messages as UTF-8. A SQL_ASCII database
 * (seen on a field install) accepts the bytes and then shows them wrong.
 */

/**
 * @param {string} encoding
 * @param {string} [databaseName]
 */
export function utf8Refusal(encoding, databaseName = "the database") {
  const enc = String(encoding || "unknown");
  const name = String(databaseName || "the database");
  return (
    `CROK refused to start: ${name} uses encoding ${enc}, not UTF8. ` +
    `Create it with ENCODING 'UTF8' TEMPLATE template0 and locale C.UTF-8 or en_US.UTF-8. ` +
    `SQL_ASCII cannot store this app's text. Dump the data, create a UTF8 database, and restore into it.`
  );
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<{ enc?: string, datname?: string }[]>} q
 */
export async function assertDatabaseUtf8(q) {
  const rows = await q(
    `select current_database() as datname, pg_encoding_to_char(encoding) as enc
       from pg_database where datname = current_database()`,
  );
  const enc = String(rows[0]?.enc ?? "");
  if (enc === "UTF8") return;
  const err = /** @type {Error & { code?: string }} */ (new Error(utf8Refusal(enc, `database "${rows[0]?.datname ?? ""}"`)));
  err.code = "CROK_DB_ENCODING";
  throw err;
}
