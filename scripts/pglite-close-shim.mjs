/**
 * PGLite keeps the event loop alive after the last assertion. Node's test
 * runner then waits several seconds per file before it will exit. Every
 * instance opened under `node --test` is closed in an `after` hook so the
 * process can leave as soon as the assertions finish.
 *
 * `relaxedDurability` skips fsync. These databases are thrown away with the
 * process; a crash mid-test does not have to survive.
 */
import {
  IdbFs,
  MemoryFS,
  Mutex,
  PGlite as RealPGlite,
  formatQuery,
  messages,
  parse,
  protocol,
  types,
} from "@electric-sql/pglite";
import { open } from "./pglite-tracker.mjs";

export { IdbFs, MemoryFS, Mutex, formatQuery, messages, parse, protocol, types };

/**
 * @param {unknown} options
 */
function withRelaxed(options) {
  if (options == null) return { relaxedDurability: true };
  if (typeof options !== "object" || Array.isArray(options)) return options;
  const record = /** @type {Record<string, unknown>} */ (options);
  if (record.relaxedDurability !== undefined) return options;
  return { ...record, relaxedDurability: true };
}

/**
 * @param {InstanceType<typeof RealPGlite>} db
 */
function track(db) {
  const orig = db.close.bind(db);
  let closed = false;
  db.close = async (...args) => {
    if (closed) return;
    closed = true;
    open.delete(db);
    return orig(...args);
  };
  open.add(db);
  return db;
}

/**
 * @param {unknown} [options]
 */
export function PGlite(options) {
  const db = new RealPGlite(/** @type {ConstructorParameters<typeof RealPGlite>[0]} */ (withRelaxed(options)));
  return track(db);
}
Object.setPrototypeOf(PGlite, RealPGlite);
PGlite.prototype = RealPGlite.prototype;
