/**
 * Request code checks that a migration already created the table.
 * It does not CREATE or ALTER. Those locks wait out the statement timeout
 * when another request is reading the same table.
 * The check is remembered on the query function until a migration invalidates it.
 */
import { cachedProbe } from "./schema-probe.ts";

type Rows = (text: string, params: unknown[]) => Promise<unknown[]>;

export async function requireTables(query: Rows, tables: string[], label: string): Promise<void> {
  for (const table of tables) {
    const rows = await cachedProbe<{ t?: string | null }>(
      query as <T>(text: string, params?: unknown[]) => Promise<T[]>,
      `select to_regclass($1)::text as t`,
      [`public.${table}`],
    );
    if (!rows[0]?.t) throw new Error(`${label} is not set up.`);
  }
}
