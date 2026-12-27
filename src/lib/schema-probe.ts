/**
 * Column and table checks are stable until a migration runs.
 * The first probe on a query function reads the public catalog once.
 * Later probes on that same function reuse it. A new query function
 * (another database in a test) has its own copy.
 * invalidateSchemaProbes() drops every copy. PGLite calls it after it
 * applies a migration file. Postgres calls it when the pool opens,
 * which is process start, after crok migrate has already finished.
 */

type Probe = <T>(text: string, params?: unknown[]) => Promise<T[]>;

type Catalog = {
  generation: number;
  ready: Promise<void> | null;
  tables: Set<string>;
  columns: Set<string>;
};

let generation = 0;
const catalogs = new WeakMap<object, Catalog>();

const probes = new WeakMap<object, { generation: number; values: Map<string, unknown[]> }>();

export function schemaProbeGeneration(): number {
  return generation;
}

/** Drop remembered probes. The next check reads the database again. */
export function invalidateSchemaProbes(): void {
  generation += 1;
}

function catalogFor(query: object): Catalog {
  const found = catalogs.get(query);
  if (found && found.generation === generation) return found;
  const next: Catalog = { generation, ready: null, tables: new Set(), columns: new Set() };
  catalogs.set(query, next);
  return next;
}

async function loadCatalog(query: Probe): Promise<Catalog> {
  const cat = catalogFor(query as object);
  if (!cat.ready) {
    cat.ready = (async () => {
      const rows = await query<{ table_name: string; column_name: string }>(
        `select table_name, column_name
           from information_schema.columns
          where table_schema = 'public'`,
      );
      for (const row of rows) {
        cat.tables.add(row.table_name);
        cat.columns.add(`${row.table_name}.${row.column_name}`);
      }
    })().catch((err) => {
      cat.ready = null;
      throw err;
    });
  }
  await cat.ready;
  return cat;
}

export async function cachedTableExists(query: Probe, table: string): Promise<boolean> {
  const cat = await loadCatalog(query);
  return cat.tables.has(table);
}

export async function cachedColumnExists(query: Probe, table: string, column: string): Promise<boolean> {
  const cat = await loadCatalog(query);
  return cat.columns.has(`${table}.${column}`);
}

/** Names from `columns` that exist on `table`. */
export async function cachedColumnSet(query: Probe, table: string, columns: readonly string[]): Promise<Set<string>> {
  const cat = await loadCatalog(query);
  const present = new Set<string>();
  for (const column of columns) {
    if (cat.columns.has(`${table}.${column}`)) present.add(column);
  }
  return present;
}

/**
 * One to_regclass (or any other probe statement) remembered on the query
 * function. A fresh arrow each request does not hit. Pass the shared
 * sql.query when the same check runs on later requests.
 */
export async function cachedProbe<T>(query: Probe, text: string, params: unknown[] = []): Promise<T[]> {
  const owner = query as object;
  let bucket = probes.get(owner);
  if (!bucket || bucket.generation !== generation) {
    bucket = { generation, values: new Map() };
    probes.set(owner, bucket);
  }
  const id = `${text}\n${JSON.stringify(params)}`;
  const hit = bucket.values.get(id);
  if (hit) return hit as T[];
  const rows = (await query<T>(text, params)).slice();
  bucket.values.set(id, rows);
  return rows;
}
