import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canSeeDeploys,
  commitUrl,
  crokCommitBase,
  commitsFromGithubCompare,
  environmentLabel,
  formatDeviceStamp,
  formatDuration,
  requireDeploysBoard,
  resultLabel,
  shortSha,
  showPending,
  sortSteps,
  sourceLabel,
} from "./deploys-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("who can open Deploys", () => {
  it("follows the Diagnostics seat: owner, IT admin, and developer", () => {
    assert.equal(canSeeDeploys({ role: "owner" }), true);
    assert.equal(canSeeDeploys({ isOwner: true, role: "estimator" }), true);
    assert.equal(canSeeDeploys({ role: "it_admin" }), true);
    assert.equal(canSeeDeploys({ role: "developer" }), true);
    assert.equal(canSeeDeploys({ isDeveloper: true, role: "viewer" }), true);
    assert.equal(canSeeDeploys({ role: "admin" }), false);
    assert.equal(canSeeDeploys({ role: "it" }), false);
    assert.equal(canSeeDeploys({}), false);
  });
});

describe("version links and times", () => {
  it("links a full sha and hides a blank one", () => {
    assert.equal(commitUrl("abc1234"), "https://192.0.2.27" + "/crok/CROK/commit/abc1234");
    assert.equal(commitUrl("abc1234", "https://git.example.com/crok/CROK/commit"), "https://git.example.com/crok/CROK/commit/abc1234");
    assert.equal(
      commitUrl("abc1234", "https://github.com/passive-aggressive-solutions/crok/commit/"),
      "https://github.com/passive-aggressive-solutions/crok/commit/abc1234",
    );
    assert.equal(commitUrl("abc1234", "https://evil.example/crok/CROK/commit/"), "https://192.0.2.27" + "/crok/CROK/commit/abc1234");
    assert.equal(crokCommitBase({}), "https://192.0.2.27" + "/crok/CROK/commit/");
    assert.equal(shortSha("ABCDEF1234567890"), "abcdef1");
    assert.equal(commitUrl("not-a-sha"), null);
    assert.equal(shortSha(""), "");
  });
  it("formats a duration from the timestamps the server sends", () => {
    assert.equal(formatDuration("2026-10-20T16:00:00.000Z", "2026-10-20T16:01:05.000Z"), "1m 5s");
    assert.equal(formatDuration("nope", null), "—");
  });
  it("shows the device zone with a short label, and reads a zone-less value as UTC", () => {
    assert.equal(
      formatDeviceStamp("2026-10-22T16:24:00.000Z", "America/New_York"),
      "Oct 22, 2026, 12:24 PM EDT",
    );
    assert.equal(
      formatDeviceStamp("2026-10-22T12:24:00-04:00", "America/New_York"),
      "Oct 22, 2026, 12:24 PM EDT",
    );
    assert.equal(
      formatDeviceStamp("2026-10-22 16:24:00", "America/New_York"),
      "Oct 22, 2026, 12:24 PM EDT",
    );
    assert.equal(formatDeviceStamp("2026-10-22T16:24:00", "UTC"), "Oct 22, 2026, 4:24 PM UTC");
    assert.equal(formatDeviceStamp("", "America/New_York"), "—");
    assert.equal(formatDeviceStamp(null, "America/New_York"), "—");
  });
  it("names the two servers", () => {
    assert.equal(environmentLabel("production"), "Production");
    assert.equal(environmentLabel("staging"), "Staging");
  });
  it("uses plain result words", () => {
    assert.equal(resultLabel("ok"), "Healthy");
    assert.equal(resultLabel("rolled_back"), "Rolled back");
    assert.equal(sourceLabel("forgejo"), "Forgejo");
    assert.equal(sourceLabel("github"), "GitHub");
  });
});

describe("pending commits", () => {
  it("hides the section when GitHub was not read", () => {
    assert.equal(showPending(null), false);
    assert.equal(showPending([]), true);
  });
  it("reads a compare payload newest first and rejects a different shape", () => {
    const parsed = commitsFromGithubCompare({
      commits: [
        {
          sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          commit: { message: "older\nbody", author: { name: "A", date: "2026-10-01T00:00:00Z" } },
        },
        {
          sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          commit: { message: "newer", author: { name: "B", date: "2026-10-02T00:00:00Z" } },
        },
      ],
    });
    assert.equal(parsed?.[0]?.subject, "newer");
    assert.equal(parsed?.[1]?.subject, "older");
    assert.equal(commitsFromGithubCompare({ message: "no" }), null);
    assert.deepEqual(commitsFromGithubCompare({ commits: [] }), []);
  });
});

describe("a restart must not resolve the board query to undefined", () => {
  const board = {
    version: { sha: "1f4486f", shortSha: "1f4486f" },
    history: [],
  };

  it("keeps a real board", () => {
    assert.equal(requireDeploysBoard(board), board);
  });

  it("throws when the server function client resolved an empty restart body", () => {
    for (const value of [undefined, null, {}, { status: 502, message: "Bad Gateway" }, { errors: [{ code: 502 }] }, "Bad Gateway", 502]) {
      assert.throws(() => requireDeploysBoard(value), /Could not read deploys\./);
    }
  });
});

describe("steps", () => {
  it("keeps install order even if the rows come back mixed", () => {
    const names = sortSteps([{ name: "health" }, { name: "backup" }, { name: "migrate" }]).map(
      (s) => s.name,
    );
    assert.deepEqual(names, ["backup", "migrate", "health"]);
  });
});

describe("the page is wired for the owner", () => {
  it("sits on the Diagnostics rail item, and the old Me links redirect", () => {
    const rail = read("src/components/nav-rail.tsx");
    const glyph = read("src/components/module-glyph.tsx");
    const modules = read("src/lib/modules.ts");
    const groups = read("src/lib/nav-rail.ts");
    assert.match(modules, /id: "deploys"/);
    assert.match(modules, /to: "\/diagnostics\/deploys"/);
    assert.match(rail, /"deploys-grid-link"/);
    assert.match(rail, /<ModuleGlyph id=\{mod\.id\}/);
    assert.match(glyph, /function DiagnosticsIcon/);
    assert.match(glyph, /id === "diagnostics"/);
    assert.match(groups, /"apps", "storage", "diagnostics", "crok"/);
    assert.doesNotMatch(rail, /function DeploysLink/);
    assert.doesNotMatch(rail, /function DiagLink/);
    assert.match(read("src/routes/me.diagnostics.tsx"), /to: "\/diagnostics"/);
    assert.match(read("src/routes/me.diagnostics.deploys.tsx"), /to: "\/diagnostics\/deploys"/);
    assert.match(read("src/components/deploys-page.tsx"), /pathname|to="\/diagnostics"/);
  });
  it("shows device time and does not call GitHub from the browser", () => {
    const page = read("src/components/deploys-page.tsx");
    assert.match(page, /formatDeviceStamp\(iso\)/);
    assert.match(page, /useEffect/);
    assert.match(page, /useState\(false\)/);
    assert.match(page, /Times are on this device\./);
    assert.match(page, /to="\/diagnostics"/);
    assert.doesNotMatch(page, />Diagnostics<\/p>/);
    assert.doesNotMatch(page, /environmentLabel/);
    assert.doesNotMatch(page, /toLocaleString\(\)/);
    assert.doesNotMatch(page, /timeZone/);
    assert.doesNotMatch(page, /America\/New_York/);
    assert.doesNotMatch(page, /api\.github\.com/);
    assert.match(page, /authMiddleware|getDeploysBoard/);
    assert.match(page, /requireDeploysBoard\(await getDeploysBoard\(\)\)/);
    const server = read("src/lib/deploys.ts");
    assert.match(server, /authMiddleware/);
    assert.match(server, /assertDiagnosticsRead/);
    assert.match(server, /CROK_GITHUB_TOKEN/);
    assert.match(server, /commitBase: crokCommitBase\(\)/);
    assert.match(page, /commitBase/);
    assert.doesNotMatch(server, /createFileRoute/);
  });
  it("migration 0101 is the next file and is not an edit of an older one", () => {
    const sql = read("migrations/0101_deploys.sql");
    assert.match(sql, /create table if not exists deploys/i);
    assert.match(sql, /create table if not exists deploy_steps/i);
    assert.match(read("src/lib/deploys.ts"), /applied_at/);
    assert.doesNotMatch(read("migrations/0100_tab_item_codes.sql"), /deploys/);
  });
});
