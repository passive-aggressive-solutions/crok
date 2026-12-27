import { crokpitMiddleware } from "@/lib/crokpit";
import { createServerFn } from "@tanstack/react-start";
import { getSql, type Sql } from "@/lib/db";

export type ChangeLine = {
  id: number;
  at: string;
  kind: string;
  sentence: string;
  who: string;
};

let ready = false;

async function ensure(sql: Sql) {
  if (ready) return;
  ready = true;
}

function logName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  if (parts.length === 1) return parts[0].toLowerCase();
  return `${parts[0].charAt(0)}${parts[parts.length - 1]}`.toLowerCase();
}

async function who(sql: Sql, userId: string): Promise<string> {
  try {
    const rows = await sql.query<{ name: string | null; email: string | null }>(
      `select name, email from "user" where id = $1 limit 1`,
      [userId],
    );
    const named = logName(rows[0]?.name || "");
    if (named) return named;
    const email = (rows[0]?.email || "").split("@")[0];
    if (email) return email.toLowerCase();
  } catch {
    /* user table shape can vary */
  }
  return "someone";
}

/** Writes a sentence. The same sentence from the same person is kept once per 10 minutes. */
export async function noteChange(userId: string, kind: string, sentence: string) {
  try {
    const sql = await getSql();
    await ensure(sql);
    const name = await who(sql, userId);
    const line = sentence.replaceAll("{who}", name);
    const recent = await sql.query<{ id: number }>(
      `select id from shop_changes
       where user_id = $1 and sentence = $2 and at > now() - interval '10 minutes'
       limit 1`,
      [userId, line],
    );
    if (recent[0]) return;
    await sql.query(`insert into shop_changes (user_id, kind, sentence) values ($1, $2, $3)`, [
      userId,
      kind,
      line,
    ]);
  } catch (err) {
    console.error("[changelog]", err instanceof Error ? err.message : err);
  }
}

export const listChanges = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async (): Promise<ChangeLine[]> => {
    const sql = await getSql();
    await ensure(sql);
    const n = await sql.query<{ n: number }>(`select count(*)::int as n from shop_changes`);
    if (!n[0] || Number(n[0].n) === 0) {
      await sql.query(
        `insert into shop_changes (user_id, kind, sentence) values
         ('', 'book', 'The book is open. This page writes down major changes in plain language.'),
         ('', 'book', 'The book records estimates, lines, files, bids, scores, people, time, terms, and settings. The same sentence is kept once every 10 minutes.')`,
      );
    }
    const rows = await sql.query<{ id: number; at: string; kind: string; sentence: string }>(
      `select id, at, kind, sentence from shop_changes order by at desc, id desc limit 400`,
    );
    return rows.map((r) => ({
      id: Number(r.id),
      at: String(r.at),
      kind: r.kind,
      sentence: r.sentence,
      who: "",
    }));
  });

/** Short log name for a user (same as {who} in noteChange). */
export async function logNameFor(userId: string): Promise<string> {
  const sql = await getSql();
  return who(sql, userId);
}
