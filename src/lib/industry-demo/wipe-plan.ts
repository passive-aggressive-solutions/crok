/**
 * Delete order for one expired demo shop.
 * Children come first. The order is computed from foreign keys, not a hand list.
 * A shop that is not the demo id in $1 is not named by these predicates.
 */

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Append-only. The freeze trigger refuses every delete. The row has no child key. */
export const DEMO_WIPE_SKIP = new Set(["ai_access"]);

export type WipeColumn = { name: string; nullable: boolean };

export type WipeTable = {
  name: string;
  columns: WipeColumn[];
};

export type WipeFk = {
  name: string;
  child: string;
  parent: string;
  childCols: string[];
  parentCols: string[];
  deferrable: boolean;
  /** a no action, r restrict, c cascade, n set null, d set default */
  onDelete: string;
};

export type WipeStep =
  | { kind: "defer"; names: string[] }
  | { kind: "null"; table: string; columns: string[] }
  | { kind: "leaves"; table: string; column: string; parentColumn: string }
  | { kind: "delete"; table: string };

export type WipeScope = {
  /** Child-first delete order. demo_company is last so the demo guard still matches. */
  tables: string[];
  steps: WipeStep[];
  where: Map<string, string>;
  /** Restrict or no-action cycles that are not nullable and not deferrable. */
  unbreakable: string[];
};

export function quoteIdent(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Refusing identifier ${name}`);
  return `"${name}"`;
}

function hasCol(table: WipeTable, name: string): boolean {
  return table.columns.some((col) => col.name === name);
}

function nullable(table: WipeTable, name: string): boolean {
  return table.columns.some((col) => col.name === name && col.nullable);
}

/** Restrict and no action still point at the parent after a child row is gone. */
function blocksDelete(fk: WipeFk): boolean {
  return fk.onDelete === "a" || fk.onDelete === "r";
}

function topo(nodes: string[], edges: { child: string; parent: string }[]): string[] {
  const incoming = new Map<string, Set<string>>();
  for (const name of nodes) incoming.set(name, new Set());
  for (const edge of edges) {
    if (!incoming.has(edge.parent) || !incoming.has(edge.child)) continue;
    if (edge.child === edge.parent) continue;
    incoming.get(edge.parent)!.add(edge.child);
  }
  const ready = [...nodes].filter((name) => incoming.get(name)!.size === 0).sort();
  const order: string[] = [];
  const left = new Set(nodes);
  while (ready.length) {
    const name = ready.shift()!;
    if (!left.delete(name)) continue;
    order.push(name);
    for (const deps of incoming.values()) {
      if (!deps.delete(name)) continue;
    }
    for (const node of [...left].sort()) {
      if (incoming.get(node)!.size === 0 && !ready.includes(node)) ready.push(node);
    }
    ready.sort();
  }
  for (const name of [...left].sort()) order.push(name);
  return order;
}

function cycleMembers(nodes: string[], edges: { child: string; parent: string }[]): Set<string> {
  const deps = new Map<string, Set<string>>();
  for (const name of nodes) deps.set(name, new Set());
  for (const edge of edges) {
    if (edge.child === edge.parent) continue;
    if (!deps.has(edge.child) || !deps.has(edge.parent)) continue;
    deps.get(edge.parent)!.add(edge.child);
  }
  const left = new Set(nodes);
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const name of [...left]) {
      const waiting = [...(deps.get(name) ?? [])].filter((dep) => left.has(dep));
      if (waiting.length === 0) {
        left.delete(name);
        progressed = true;
      }
    }
  }
  return left;
}

function inParent(fk: WipeFk, parentPred: string): string {
  const child = fk.childCols.map((col) => quoteIdent(col)).join(", ");
  const parent = fk.parentCols.map((col) => quoteIdent(col)).join(", ");
  const row = fk.childCols.length === 1 ? child : `(${child})`;
  const cols = fk.parentCols.length === 1 ? parent : parent;
  return `${row} in (select ${cols} from ${quoteIdent(fk.parent)} where ${parentPred})`;
}

function linkOk(fk: WipeFk, parentPred: string): string {
  const nulls = fk.childCols.map((col) => `${quoteIdent(col)} is null`).join(" or ");
  return `((${nulls}) or ${inParent(fk, parentPred)})`;
}

/**
 * Shop rows are shop_id = $1.
 * A table that also has user_id still matches a row the backfill left null,
 * when that user id is this shop or a person who sits only in this shop.
 * Older catalog tables store that same shop id in user_id.
 * A person id matches only when every employee row for that person is in this shop.
 * $1 is the demo shop id.
 */
function predicates(tables: Map<string, WipeTable>, fks: WipeFk[], included: Set<string>): Map<string, string> {
  const preds = new Map<string, string>();
  const exclusive = `${quoteIdent("user_id")} in (
    select e.user_id from ${quoteIdent("employees")} e
    where e.shop_id = $1 and e.user_id is not null
      and not exists (
        select 1 from ${quoteIdent("employees")} o
        where o.user_id = e.user_id and o.shop_id <> $1
      )
  )`;
  for (const name of included) {
    const table = tables.get(name);
    if (!table || !hasCol(table, "shop_id")) continue;
    const shop = `${quoteIdent("shop_id")} = $1`;
    if (hasCol(table, "user_id")) {
      preds.set(
        name,
        `(${shop} or (${quoteIdent("shop_id")} is null and (${quoteIdent("user_id")} = $1 or ${exclusive})))`,
      );
    } else {
      preds.set(name, shop);
    }
  }
  let guard = 0;
  let grew = true;
  while (grew && guard++ < included.size + 2) {
    grew = false;
    for (const name of included) {
      const table = tables.get(name);
      if (!table || hasCol(table, "shop_id")) continue;
      const links = fks.filter(
        (fk) =>
          fk.child === name &&
          fk.child !== fk.parent &&
          included.has(fk.parent) &&
          fk.childCols.length > 0 &&
          fk.childCols.length === fk.parentCols.length &&
          fk.childCols.every((col) => IDENT.test(col)) &&
          fk.parentCols.every((col) => IDENT.test(col)),
      );
      if (links.some((fk) => !preds.has(fk.parent))) continue;
      const ors: string[] = [];
      if (hasCol(table, "user_id")) {
        ors.push(`${quoteIdent("user_id")} = $1`);
        if (included.has("employees")) ors.push(exclusive);
      }
      for (const fk of links) {
        ors.push(inParent(fk, preds.get(fk.parent)!));
      }
      if (!ors.length) continue;
      const ands = links.map((fk) => linkOk(fk, preds.get(fk.parent)!));
      const orSql = ors.length === 1 ? ors[0]! : `(${ors.join(" or ")})`;
      const sql = ands.length ? `(${orSql} and ${ands.join(" and ")})` : orSql;
      if (preds.get(name) !== sql) {
        preds.set(name, sql);
        grew = true;
      }
    }
  }
  return preds;
}

export function buildWipeScope(tables: WipeTable[], fks: WipeFk[]): WipeScope {
  const byName = new Map<string, WipeTable>();
  for (const table of tables) {
    if (!IDENT.test(table.name) || table.name.startsWith("_")) continue;
    byName.set(table.name, table);
  }
  const clean = fks.filter(
    (fk) =>
      IDENT.test(fk.name) &&
      IDENT.test(fk.child) &&
      IDENT.test(fk.parent) &&
      fk.childCols.length > 0 &&
      fk.childCols.length === fk.parentCols.length &&
      fk.childCols.every((col) => IDENT.test(col)) &&
      fk.parentCols.every((col) => IDENT.test(col)) &&
      byName.has(fk.child) &&
      byName.has(fk.parent),
  );

  const included = new Set<string>();
  for (const table of byName.values()) {
    if (DEMO_WIPE_SKIP.has(table.name)) continue;
    if (hasCol(table, "shop_id") || hasCol(table, "user_id")) included.add(table.name);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const fk of clean) {
      if (!included.has(fk.parent) || included.has(fk.child) || DEMO_WIPE_SKIP.has(fk.child)) continue;
      included.add(fk.child);
      grew = true;
    }
  }

  const blocking = clean.filter((fk) => included.has(fk.child) && included.has(fk.parent) && blocksDelete(fk));
  const nulls = new Map<string, Set<string>>();
  const defer = new Set<string>();
  const leaves: { table: string; column: string; parentColumn: string }[] = [];
  const unbreakable: string[] = [];

  const self = blocking.filter((fk) => fk.child === fk.parent);
  for (const fk of self) {
    if (fk.childCols.length === 1 && fk.childCols[0] !== "shop_id" && fk.childCols[0] !== "user_id" && nullable(byName.get(fk.child)!, fk.childCols[0]!)) {
      const cols = nulls.get(fk.child) ?? new Set<string>();
      cols.add(fk.childCols[0]!);
      nulls.set(fk.child, cols);
    } else if (fk.deferrable) {
      defer.add(fk.name);
    } else if (fk.childCols.length === 1 && fk.parentCols.length === 1) {
      leaves.push({ table: fk.child, column: fk.childCols[0]!, parentColumn: fk.parentCols[0]! });
    } else {
      unbreakable.push(fk.name);
    }
  }

  let edges = blocking.filter((fk) => fk.child !== fk.parent);
  const names = [...included];
  for (let i = 0; i < blocking.length + 2; i += 1) {
    const stuck = cycleMembers(names, edges);
    if (stuck.size === 0) break;
    const edge = edges
      .filter((fk) => stuck.has(fk.child) && stuck.has(fk.parent))
      .sort((a, b) => a.name.localeCompare(b.name))[0];
    if (!edge) break;
    const table = byName.get(edge.child)!;
    if (edge.childCols.every((col) => col !== "shop_id" && col !== "user_id" && nullable(table, col))) {
      const cols = nulls.get(edge.child) ?? new Set<string>();
      for (const col of edge.childCols) cols.add(col);
      nulls.set(edge.child, cols);
      edges = edges.filter((fk) => fk.name !== edge.name);
      continue;
    }
    if (edge.deferrable) {
      defer.add(edge.name);
      edges = edges.filter((fk) => fk.name !== edge.name);
      continue;
    }
    unbreakable.push(edge.name);
    edges = edges.filter((fk) => fk.name !== edge.name);
  }

  if (included.has("employees") && cycleMembers(names, edges).size === 0) {
    for (const name of [...included].sort()) {
      const table = byName.get(name);
      if (!table || name === "employees" || hasCol(table, "shop_id") || !hasCol(table, "user_id")) continue;
      const pointsAtEmployees = blocking.some((fk) => fk.child === name && fk.parent === "employees");
      if (pointsAtEmployees) continue;
      const extra = { child: name, parent: "employees" };
      if (cycleMembers(names, [...edges, extra]).size > 0) continue;
      edges.push({
        name: `employees_after_${name}`,
        child: name,
        parent: "employees",
        childCols: ["user_id"],
        parentCols: ["user_id"],
        deferrable: false,
        onDelete: "a",
      });
    }
  }

  let order = topo(names, edges);
  const demoIsChild = blocking.some((fk) => fk.child === "demo_company" && fk.parent !== "demo_company");
  if (order.includes("demo_company") && !demoIsChild) {
    order = [...order.filter((name) => name !== "demo_company"), "demo_company"];
  }

  const where = predicates(byName, clean, included);
  const steps: WipeStep[] = [];
  if (defer.size) steps.push({ kind: "defer", names: [...defer].sort() });
  const nullBefore = new Map<string, string[]>();
  for (const [table, cols] of nulls) {
    if (!included.has(table)) continue;
    nullBefore.set(table, [...cols].sort());
  }
  const leafBefore = new Map<string, { column: string; parentColumn: string }>();
  for (const leaf of leaves) {
    if (!included.has(leaf.table) || nullBefore.has(leaf.table)) continue;
    leafBefore.set(leaf.table, { column: leaf.column, parentColumn: leaf.parentColumn });
  }
  for (const table of order) {
    const cols = nullBefore.get(table);
    if (cols?.length) steps.push({ kind: "null", table, columns: cols });
    const leaf = leafBefore.get(table);
    if (leaf) steps.push({ kind: "leaves", table, column: leaf.column, parentColumn: leaf.parentColumn });
    steps.push({ kind: "delete", table });
  }

  return { tables: order, steps, where, unbreakable: [...new Set(unbreakable)].sort() };
}

/** Every delete also requires this shop to be an expired demo. $2 is that instant. */
export function guardedWhere(predicate: string): string {
  return `(${predicate}) and exists (
    select 1 from ${quoteIdent("demo_company")} d
    where d.shop_id = $1 and d.expires_at <= $2::timestamptz
  )`;
}
