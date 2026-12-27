import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { serverFnDevId, serverFnProdId } from "../request-cap-core.ts";
import { SERVER_FN_EXPORTS, SERVER_FN_FILE_MODULE, moduleForServerFnId } from "./server-fn-map.ts";

describe("server function module map", () => {
  it("lists every server function export in a gated file", () => {
    const root = join(import.meta.dirname, "../../..");
    for (const [file, moduleId] of Object.entries(SERVER_FN_FILE_MODULE)) {
      assert.ok(moduleId, file);
      const src = readFileSync(join(root, file), "utf8");
      const names = [...src.matchAll(/export const (\w+) = createServerFn\(/g)].map((match) => match[1]).sort();
      const listed = SERVER_FN_EXPORTS.filter((row) => row.file === file).map((row) => row.fn).sort();
      assert.deepEqual(listed, names, file);
    }
  });

  it("resolves dev and production server function ids", () => {
    assert.equal(moduleForServerFnId(serverFnDevId("src/lib/jobs.ts", "listJobs")), "estimate");
    assert.equal(moduleForServerFnId(serverFnProdId("src/lib/mail.ts", "getMailStatus")), "mail");
    assert.equal(moduleForServerFnId(serverFnProdId("src/lib/access.ts", "myAccess")), null);
  });
});
