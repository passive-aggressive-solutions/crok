/**
 * UL programs, the release gate, label serials, the authorized flag, and step-up.
 * Time and payroll math are not part of this file.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Query } from "../approvals-settings.ts";
import { createWorkOrder, moveWorkOrder, releaseWorkOrder } from "./work-orders.ts";
import {
  expandSerialRange,
  parseLabelImport,
  sccrResultKa,
  ulLabelMenu,
  ulProgramMenu,
  ulReleaseReasons,
} from "./ul-core.ts";
import {
  deleteUlLabels,
  importLabelRanges,
  issueUlLabel,
  receiveLabelRanges,
  saveSccr,
  saveUlComponent,
  saveUlProgram,
  setUlAuthorized,
  setWorkOrderProgram,
  signUlCheck,
  ulReleaseMessages,
  voidUlLabels,
  type StepGate,
} from "./ul.ts";

const migration247 = readFileSync(new URL("../../../migrations/0247_work_orders.sql", import.meta.url), "utf8");
const migration248 = readFileSync(new URL("../../../migrations/0248_work_order_bom.sql", import.meta.url), "utf8");
const migration250 = readFileSync(new URL("../../../migrations/0250_ul_program.sql", import.meta.url), "utf8");
const down250 = readFileSync(new URL("../../../migrations/down/0250_ul_program.sql", import.meta.url), "utf8");

const PARENTS = `
  create table field_jobs (
    id serial primary key,
    shop_id text,
    number text not null default '',
    name text not null default ''
  );
  create table employees (
    id serial primary key,
    shop_id text,
    user_id text,
    name text,
    active boolean default true
  );
  create table shop_mfa_step (
    id text primary key,
    user_id text not null,
    action text not null,
    scope text not null default '',
    method text not null,
    challenge_id text not null default '',
    expires_at timestamptz not null,
    used_at timestamptz,
    created_at timestamptz not null default now()
  );
`;

const openGate: StepGate = { userId: "mgr", grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } };
const closedGate: StepGate = { userId: "mgr", grantId: "", env: { CROK_AUTH_MODE: "local" } };
const manager = { userId: "mgr", role: "Manufacturing Manager" };

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  await db.exec(migration247);
  await db.exec(migration248);
  await db.exec(migration250);
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  await q(`insert into employees (shop_id, user_id, name) values ('shop', 'mgr', 'Floor lead'), ('shop', 'signer', 'Panel tech')`);
  return { db, q };
}

async function stock(q: Query, woType: "ul" | "general", title: string) {
  return createWorkOrder(q, {
    shopId: "shop",
    userId: "mgr",
    title,
    woType,
    discipline: "electrical",
    kind: "stock",
    fieldJobId: null,
    projectId: null,
    amount: 10,
  });
}

describe("UL rules", () => {
  it("takes the lowest SCCR and lists every release block", () => {
    assert.equal(sccrResultKa({ availableKa: 65, mainKa: 22, branchKa: 10, letThroughKa: null }), 10);
    assert.equal(sccrResultKa({ availableKa: 65, mainKa: 22, branchKa: 10, letThroughKa: 5 }), 5);
    assert.equal(sccrResultKa({ availableKa: null, mainKa: 22, branchKa: 10, letThroughKa: null }), null);
    assert.equal(sccrResultKa({ availableKa: 65, mainKa: 22, branchKa: 10, letThroughKa: 0 }), null);
    const blocked = ulReleaseReasons({
      woType: "ul",
      programCode: null,
      programActive: false,
      lines: [{ partNumber: "", description: "Lug" }, { partNumber: "CB-1", description: "Breaker" }],
      approvals: [{ partNumber: "CB-1", status: "revoked" }],
      checks: [{ code: "hipot", label: "Hipot", kind: "sign" }],
      sccrKa: null,
      signoffs: [{ code: "release", authorized: false }],
    });
    assert.equal(blocked.some((line) => line.includes("UL program")), true);
    assert.equal(blocked.some((line) => line.includes("Lug")), true);
    assert.equal(blocked.some((line) => line.includes("CB-1")), true);
    assert.equal(blocked.some((line) => line.includes("SCCR")), true);
    assert.equal(blocked.some((line) => line.includes("Release sign-off")), true);
    assert.equal(blocked.some((line) => line.includes("Hipot")), true);
    assert.deepEqual(ulReleaseReasons({
      woType: "general",
      programCode: null,
      programActive: false,
      lines: [],
      approvals: [],
      checks: [],
      sccrKa: null,
      signoffs: [],
    }), []);
    assert.deepEqual(expandSerialRange("ul", 8, 9), ["UL000008", "UL000009"]);
    assert.equal(parseLabelImport("508A, 1, 2\n# note\nUL, 3, 3").error, null);
    assert.match(parseLabelImport("UL, 1, 1\nUL, 1, 1").error ?? "", /twice/);
    assert.equal(ulProgramMenu("view", "folder").some((item) => item.id === "new-program"), false);
    assert.equal(ulProgramMenu("edit", "folder").some((item) => item.id === "new-component"), true);
    assert.equal(ulLabelMenu("edit", "leaf", "issued").some((item) => item.id === "delete"), false);
    assert.equal(ulLabelMenu("edit", "leaf", "issued").some((item) => item.id === "void"), true);
  });

  it("blocks a UL release until the program, kit, worksheet, and sign-off are ready", async () => {
    const { q } = await openDb();
    const general = await stock(q, "general", "Spare");
    const releasedGeneral = await releaseWorkOrder(q, "shop", "mgr", general.id);
    assert.equal(releasedGeneral.status, "released");
    assert.equal(releasedGeneral.number, "WO-000001");

    const order = await stock(q, "ul", "Panel");
    await assert.rejects(releaseWorkOrder(q, "shop", "mgr", order.id), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /UL program/);
      assert.match(err.message, /kit has no components/);
      assert.match(err.message, /SCCR/);
      assert.match(err.message, /sign-off/);
      return true;
    });
    const programs = await q<{ id: number; code: string }>(`select id, code from ul_programs where shop_id = 'shop' order by code`);
    assert.deepEqual(programs.map((row) => row.code), ["508A"]);
    const extra = await saveUlProgram(q, "shop", "mgr", { id: null, code: "891", name: "UL 891", notes: "", active: true });
    assert.equal(extra.code, "891");
    await setWorkOrderProgram(q, "shop", order.id, programs[0]!.id);
    await q(
      `insert into work_order_bom_lines (shop_id, work_order_id, source, source_key, part_number, description, qty)
       values ('shop', $1, 'manual', 'line-1', 'CB-1', 'Breaker', 1)`,
      [order.id],
    );
    const still = await ulReleaseMessages(q, "shop", order.id);
    assert.equal(still.some((line) => line.includes("CB-1")), true);
    await saveUlComponent(q, "shop", "mgr", {
      id: null,
      programId: programs[0]!.id,
      partNumber: "cb-1",
      description: "Breaker",
      manufacturer: "Shop line",
      fileRef: "E123",
      listingRef: "NKJH",
      notes: "",
      status: "approved",
    });
    await saveSccr(q, "shop", "mgr", order.id, {
      voltage: 480,
      availableKa: 65,
      mainKa: 22,
      mainPart: "Main",
      branchKa: 10,
      branchPart: "CB-1",
      letThroughKa: null,
      notes: "",
    });
    const sheet = await q<{ result_ka: string }>(`select result_ka from ul_sccr_sheets where work_order_id = $1`, [order.id]);
    assert.equal(Number(sheet[0]?.result_ka), 10);
    await assert.rejects(signUlCheck(q, "shop", "signer", order.id, "release", ""), /UL-authorized/);
    await assert.rejects(setUlAuthorized(q, "shop", { userId: "own", role: "owner" }, "signer", true, ""), /Manufacturing Manager/);
    await assert.rejects(setUlAuthorized(q, "shop", { userId: "est", role: "estimator" }, "signer", true, ""), /Manufacturing Manager/);
    await assert.rejects(setUlAuthorized(q, "shop", manager, "missing", true, ""), /not in this shop/);
    await setUlAuthorized(q, "shop", manager, "signer", true, "floor");
    const audit = await q<{ authorized: boolean; actor: string }>(
      `select authorized, actor from ul_authorization_events where user_id = 'signer'`,
    );
    assert.equal(audit[0]?.authorized, true);
    assert.equal(audit[0]?.actor, "mgr");
    await signUlCheck(q, "shop", "signer", order.id, "release", "");
    const ready = await releaseWorkOrder(q, "shop", "mgr", order.id);
    assert.equal(ready.pending, false);
    assert.equal(ready.status, "released");
    assert.equal(ready.number, "UL-000001");
    assert.equal(ready.typeLocked, true);

    await moveWorkOrder(q, "shop", "mgr", order.id, "start");
    await moveWorkOrder(q, "shop", "mgr", order.id, "qc");
    await saveUlComponent(q, "shop", "mgr", {
      id: null,
      programId: programs[0]!.id,
      partNumber: "CB-1",
      description: "Breaker",
      manufacturer: "Shop line",
      fileRef: "E123",
      listingRef: "NKJH",
      notes: "",
      status: "revoked",
    });
    await assert.rejects(moveWorkOrder(q, "shop", "mgr", order.id, "complete"), /CB-1/);
    await saveUlComponent(q, "shop", "mgr", {
      id: null,
      programId: programs[0]!.id,
      partNumber: "CB-1",
      description: "Breaker",
      manufacturer: "Shop line",
      fileRef: "E123",
      listingRef: "NKJH",
      notes: "",
      status: "approved",
    });
    const done = await moveWorkOrder(q, "shop", "mgr", order.id, "complete");
    assert.equal(done.status, "complete");
  });

  it("issues one serial once, keeps a void, and asks for step-up on import, void, and bulk delete", async () => {
    const { q } = await openDb();
    const order = await stock(q, "ul", "Panel");
    await ulReleaseMessages(q, "shop", order.id);
    const programId = Number((await q<{ id: string }>(`select id from ul_programs where code = '508A'`))[0]?.id);
    await setWorkOrderProgram(q, "shop", order.id, programId);
    await assert.rejects(
      importLabelRanges(q, "shop", "mgr", programId, "UL, 1, 3", closedGate),
      /Confirm with your sign-in method/,
    );
    assert.equal(Number((await q<{ n: number }>(`select count(*)::int as n from ul_labels`))[0]?.n), 0);
    const imported = await importLabelRanges(q, "shop", "mgr", programId, "UL, 1, 3", openGate);
    assert.equal(imported.labels, 3);
    await assert.rejects(importLabelRanges(q, "shop", "mgr", programId, "UL, 2, 4", openGate), /already in stock/);
    const labels = await q<{ id: number; serial: string; status: string }>(`select id, serial, status from ul_labels order by serial`);
    assert.deepEqual(labels.map((row) => row.serial), ["UL000001", "UL000002", "UL000003"]);
    const issued = await issueUlLabel(q, "shop", "mgr", labels[0]!.id, order.id, "Panel A");
    assert.equal(issued.status, "issued");
    await assert.rejects(issueUlLabel(q, "shop", "mgr", labels[0]!.id, order.id, "Panel A"), /already issued/);
    await assert.rejects(deleteUlLabels(q, "shop", "mgr", [labels[0]!.id], openGate, false), /Void it before deleting/);
    await assert.rejects(voidUlLabels(q, "shop", "mgr", [labels[0]!.id], "damaged", closedGate), /Confirm with your sign-in method/);
    assert.equal((await q<{ status: string }>(`select status from ul_labels where id = $1`, [labels[0]!.id]))[0]?.status, "issued");
    const voided = await voidUlLabels(q, "shop", "mgr", [labels[0]!.id], "damaged", openGate);
    assert.equal(voided.voided, 1);
    assert.equal((await q<{ status: string; void_reason: string }>(`select status, void_reason from ul_labels where id = $1`, [labels[0]!.id]))[0]?.void_reason, "damaged");
    await assert.rejects(issueUlLabel(q, "shop", "mgr", labels[0]!.id, order.id, "Panel A"), /void/);
    const one = await deleteUlLabels(q, "shop", "mgr", [labels[1]!.id], closedGate, false);
    assert.equal(one.deleted, 1);
    await assert.rejects(deleteUlLabels(q, "shop", "mgr", [labels[2]!.id, labels[1]!.id], closedGate, true), /Confirm with your sign-in method/);
    assert.equal(Number((await q<{ n: number }>(`select count(*)::int as n from ul_labels where status = 'stock'`))[0]?.n), 1);
    const grant = "passkey-grant-ul-labels-0001";
    await q(
      `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
       values ($1, 'mgr', 'manufacture.ul-label-import', 'ul-labels', 'passkey', now() + interval '10 minutes')`,
      [grant],
    );
    const spent = await receiveLabelRanges(q, "shop", "mgr", programId, [{ prefix: "LAB", start: 7, end: 7 }], {
      userId: "mgr",
      grantId: grant,
      env: { CROK_AUTH_MODE: "local" },
    });
    assert.equal(spent.labels, 1);
    const used = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = $1`, [grant]);
    assert.ok(used[0]?.used_at);
    const actions = await q<{ action: string }>(`select action from ul_label_events order by id`);
    assert.deepEqual(actions.map((row) => row.action), ["receive", "receive", "receive", "issue", "void", "delete", "receive"]);
    const kept = await q<{ serial: string }>(`select serial from ul_label_events where action = 'delete'`);
    assert.equal(kept[0]?.serial, "UL000002");
  });

  it("drops the UL tables in the down file and leaves the screens on the shared controls", async () => {
    const { db, q } = await openDb();
    await db.exec(down250);
    await assert.rejects(q(`select id from ul_programs`), /does not exist/);
    await assert.rejects(q(`select ul_program_id from work_orders`), /does not exist/);
    const orders = await q<{ id: number }>(`select id from work_orders`);
    assert.equal(orders.length, 0);
    await db.exec(migration250);
    const again = await q<{ code: string }>(`select code from ul_programs`);
    assert.deepEqual(again, []);
    const ui = [
      readFileSync(new URL("../../components/ul-desk.tsx", import.meta.url), "utf8"),
      readFileSync(new URL("../../components/sccr-print.tsx", import.meta.url), "utf8"),
    ].join("\n");
    assert.match(ui, /from "@\/components\/ui\/tree"/);
    assert.match(ui, /ContextMenu/);
    assert.match(ui, /role="tablist"/);
    assert.match(ui, /StatusDot/);
    assert.match(ui, /StepUpButton/);
    assert.match(ui, /data-testid="ul-programs"/);
    assert.match(ui, /data-testid="ul-sccr"/);
    assert.match(ui, /data-testid="ul-labels"/);
    assert.match(ui, /data-testid="sccr-sheet"/);
    assert.doesNotMatch(ui, /\b(?:text|bg|border)-(?:red|green|amber|brown|emerald|lime|rose|yellow|orange)-\d/);
    assert.doesNotMatch(readFileSync(new URL("./ul.ts", import.meta.url), "utf8"), /time_segments/);
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    const flag = api.slice(api.indexOf("export const setUlAuthorizedFile"), api.indexOf("export const receiveUlLabelsFile"));
    assert.match(flag, /authMiddleware/);
    assert.match(flag, /canSetUlAuthorized/);
    assert.match(flag, /MODULE_NOT_FOUND/);
    assert.match(readFileSync(new URL("../../components/work-order-desk.tsx", import.meta.url), "utf8"), /data-help="manufacture-ul"/);
    assert.match(migration250, /0156 is reserved/);
    assert.match(migration250, /0178 is unused/);
    assert.doesNotMatch(`${migration250}\n${down250}`, /Doug|BOSS/i);
  });
});
