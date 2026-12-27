/**
 * Loaded with `node --import` before `node --test`.
 *
 * PGLite leaves the event loop active, so a test file that opens one sits
 * for several seconds after its last assertion. Registering `after` here,
 * before the test file loads, binds the hook to the file root: it runs
 * after every test in the file, not after `before()`.
 */
import { register } from "node:module";
import { after } from "node:test";
import { closeAll } from "./pglite-tracker.mjs";

register("./pglite-close-hook.mjs", import.meta.url);

// Tests have no clamd. This hook rejects the EICAR test string and accepts other bytes.
// Production never loads this file, so a missing daemon still rejects the upload.
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
globalThis.__CROK_FILE_SCAN__ = async (bytes) => {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  return buf.includes(EICAR) ? "infected" : "clean";
};

after(async () => {
  await closeAll();
});
