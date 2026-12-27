import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "./accounting-core.ts";
import { isAiExcluded } from "./ai-exclude.ts";
import { autoMapFields, parseIif, parseIifSection, readTable, splitHeader } from "./accounting-import-core.ts";
import { bomColumnMap, bomSheetMap } from "./bom-presets.ts";
import { csvCell, neutralizeFormula } from "./csv-safe.ts";
import { toCsv } from "./import-connect-core.ts";
import { zipBytes, zipStore } from "./qbo-export-zip.ts";
import { canOpenScreen, emptyGrants, screenByNo } from "./screens.ts";
import { assignStraightUntil40, qboSubCustomer } from "./shared-import-modules.ts";
import * as XLSX from "xlsx";
import {
  commitShared,
  discardShared,
  listSharedLog,
  previewShared,
  stageShared,
  tableContainsNul,
  undoShared,
} from "./shared-import-core.ts";
import { installVolumeHost, memoryVolumeHost } from "./module-volume.ts";
import { ImportError, SHARED_FIELDS, SHARED_FORMATS, assertImportAdmin, plainImportError, type ImportActor, type SharedKind } from "./shared-import-meta.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const admin: ImportActor = { userId: "amy", shopId: "doug", role: "admin", isOwner: false };
const estimator: ImportActor = { userId: "ed", shopId: "doug", role: "estimator", isOwner: false };
const other: ImportActor = { userId: "zed", shopId: "zed", role: "owner", isOwner: true };
const enc = (s: string) => new TextEncoder().encode(s);
const utf16 = (text: string, endian: "le" | "be") => {
  const body = Buffer.from(text, "utf16le");
  if (endian === "be") body.swap16();
  const bom = Buffer.from(endian === "le" ? [0xff, 0xfe] : [0xfe, 0xff]);
  return new Uint8Array(Buffer.concat([bom, body]));
};

describe("shared import parsing", () => {
  it("reads IIF item and employee sections and a QBO export zip as-is", () => {
    const iif = "!INVITEM\tNAME\tDESC\tCOST\nINVITEM\tWidget\tA widget\t4\n!EMP\tNAME\nEMP\tSam\n!ACCNT\tNAME\nACCNT\tChecking\n";
    assert.deepEqual(parseIifSection(iif, "INVITEM"), [["NAME", "DESC", "COST"], ["Widget", "A widget", "4"]]);
    assert.deepEqual(parseIifSection(iif, "EMP"), [["NAME"], ["Sam"]]);
    const zip = zipStore([
      { name: "Customers.csv", text: "Customer,Email\nZip Co,a@b.test\n" },
      { name: "Vendors.csv", text: "Vendor\nAce\n" },
    ]);
    assert.deepEqual(readTable("Export data.zip", zip, "customers"), [["Customer", "Email"], ["Zip Co", "a@b.test"]]);
    assert.deepEqual(readTable("Export data.zip", zip, "vendors"), [["Vendor"], ["Ace"]]);
  });

  it("maps STACK, PlanSwift and Bluebeam takeoff headers", () => {
    const stack = autoMapFields(SHARED_FIELDS.takeoff_lines, ["Item Code", "Description", "Quantity", "Unit", "Unit Cost"]);
    assert.equal(stack.part, 0);
    assert.equal(stack.qty, 2);
    assert.equal(stack.cost, 4);
    const planswift = autoMapFields(SHARED_FIELDS.takeoff_lines, ["Name", "Qty", "Price"]);
    assert.equal(planswift.description, 0);
    assert.equal(planswift.qty, 1);
    const bluebeam = autoMapFields(SHARED_FIELDS.takeoff_lines, ["Subject", "Label", "Count"]);
    assert.equal(bluebeam.description, 0);
    assert.equal(bluebeam.part, 1);
    assert.equal(bluebeam.qty, 2);
  });

  it("keeps weekend hours straight until 40, then overtime", () => {
    assert.deepEqual(assignStraightUntil40([], [{ workDate: "2026-10-17", hours: 8, pay: "straight" }]), [{ straight: 8, ot: 0 }]);
    assert.deepEqual(
      assignStraightUntil40([], [
        { workDate: "2026-10-12", hours: 36, pay: "straight" },
        { workDate: "2026-10-17", hours: 8, pay: "straight" },
      ]),
      [{ straight: 36, ot: 0 }, { straight: 4, ot: 4 }],
    );
    assert.deepEqual(
      assignStraightUntil40([{ workDate: "2026-10-12", hours: 40, pay: "straight" }], [{ workDate: "2026-10-17", hours: 8, pay: "straight" }]),
      [{ straight: 0, ot: 8 }],
    );
    assert.deepEqual(assignStraightUntil40([], [{ workDate: "2026-10-12", hours: 8, pay: "ot" }]), [{ straight: 0, ot: 8 }]);
    assert.deepEqual(
      assignStraightUntil40(
        [{ workDate: "2026-10-12", hours: 32, pay: "straight" }],
        [
          { workDate: "2026-10-16", hours: 8, pay: "straight" },
          { workDate: "2026-10-17", hours: 8, pay: "straight" },
        ],
        38,
        { weekendOt: true },
      ),
      [
        { straight: 6, ot: 2 },
        { straight: 0, ot: 8 },
      ],
    );
  });

  it("reads the Customers list, not Customer Balance Detail, and drops the timestamp footer", () => {
    const sheet = (rows: string[][]) => {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
      return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
    };
    const zip = zipBytes([
      { name: "QuickBooks Online Export_Acme_10-22-2026/Customer Balance Detail.xlsx", bytes: sheet([["Customer", "Balance"], ["Wrong Co", "1"]]) },
      { name: "QuickBooks Online Export_Acme_10-22-2026/Customers.xlsx", bytes: sheet([["Customer", "Full Name"], ["Bluegrass Builders DD9X", "Pat"]]) },
      { name: "QuickBooks Online Export_Acme_10-22-2026/Vendor Balance Detail.xlsx", bytes: sheet([["Vendor"], ["Wrong Vendor"]]) },
      { name: "QuickBooks Online Export_Acme_10-22-2026/Vendors.xlsx", bytes: sheet([["Vendor"], ["Graybar"]]) },
    ]);
    assert.equal(readTable("Export data.zip", zip, "customers")[1][0], "Bluegrass Builders DD9X");
    assert.equal(readTable("Export data.zip", zip, "crm_companies")[1][0], "Bluegrass Builders DD9X");
    assert.equal(readTable("Export data.zip", zip, "crm_contacts")[1][0], "Bluegrass Builders DD9X");
    assert.equal(readTable("Export data.zip", zip, "jobs")[1][0], "Bluegrass Builders DD9X");
    assert.equal(readTable("Export data.zip", zip, "vendors")[1][0], "Graybar");
    const contacts = autoMapFields(SHARED_FIELDS.crm_contacts, ["Customer", "Phone", "Email", "Full Name", "Billing Address"]);
    assert.equal(contacts.company, 0);
    assert.equal(contacts.name, 3);
    assert.equal(contacts.email, 2);
    const footer = "Thursday, October 22, 2026 01:35 PM GMT-04:00";
    const table = splitHeader([
      ["Bluegrass Mechanical"],
      ["Customer Contact List"],
      ["Thursday", "October 22", "2026 01:35 PM GMT-04:00"],
      ["Customer", "Full Name"],
      ["Bluegrass Builders DD9X", "Pat"],
      ["Bluegrass Builders DD9X:Hamburg Pavilion", "Pat"],
      [footer],
    ]);
    assert.deepEqual(table.headers, ["Customer", "Full Name"]);
    assert.equal(table.data.length, 2);
    assert.equal(table.data.some((row) => row.cells.join(" ").includes("Thursday")), false);
  });

  it("reads a QuickBooks Online export zip of workbooks", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Customer", "Email"], ["Zip Co", "a@b.test"]]), "Customers");
    const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const zip = zipBytes([{ name: "Customers.xlsx", bytes: new Uint8Array(bytes) }]);
    assert.deepEqual(readTable("Export data.zip", zip, "customers"), [["Customer", "Email"], ["Zip Co", "a@b.test"]]);
  });

  it("maps BOM presets for STACK, PlanSwift, Bluebeam and a parent/child sheet", () => {
    const stack = bomColumnMap("stack", ["Assembly", "Item Code", "Quantity"]);
    assert.equal(stack.assembly, 0);
    assert.equal(stack.component, 1);
    assert.equal(stack.qty, 2);
    const planswift = bomSheetMap("planswift", ["Folder", "Name", "Qty"]);
    assert.equal(planswift.assemblyName, 0);
    assert.equal(planswift.componentPn, 1);
    assert.equal(planswift.qty, 2);
    const parent = bomColumnMap("parent", ["Parent", "Child PN", "Qty"]);
    assert.equal(parent.assembly, 0);
    assert.equal(parent.component, 1);
    const bluebeam = bomColumnMap("bluebeam", ["Layer", "Label", "Count"]);
    assert.equal(bluebeam.assembly, 0);
    assert.equal(bluebeam.component, 1);
    assert.equal(bluebeam.qty, 2);
  });

  it("only an owner or admin may import", () => {
    assert.doesNotThrow(() => assertImportAdmin(owner));
    assert.doesNotThrow(() => assertImportAdmin(admin));
    assert.throws(() => assertImportAdmin(estimator), /Owner or Admin/);
  });

  it("maps roster and company columns without treating an id or email as the name or address", () => {
    const bamboo = autoMapFields(SHARED_FIELDS.employees, ["Employee #", "Name", "Work Email"]);
    assert.equal(bamboo.name, 1);
    assert.equal(bamboo.email, 2);
    const qboRoster = autoMapFields(SHARED_FIELDS.employees, ["Employee", "Email"]);
    assert.equal(qboRoster.name, 0);
    assert.equal(qboRoster.email, 1);
    const xero = autoMapFields(SHARED_FIELDS.crm_companies, ["Name", "EmailAddress", "Address"]);
    assert.equal(xero.name, 0);
    assert.equal(xero.address, 2);
    const emailOnly = autoMapFields(SHARED_FIELDS.crm_companies, ["Name", "EmailAddress"]);
    assert.equal(emailOnly.address, null);
    const contacts = autoMapFields(SHARED_FIELDS.crm_contacts, ["ContactName", "AccountNumber", "Company"]);
    assert.equal(contacts.company, 2);
    assert.equal(contacts.name, 0);
  });

  it("maps Fishbowl and Katana bills and reads IIF job sub-customers", () => {
    const fishbowl = bomColumnMap("fishbowl", ["BOMNum", "PartNumber", "Quantity"]);
    assert.equal(fishbowl.assemblyPn, 0);
    assert.equal(fishbowl.component, 1);
    assert.equal(fishbowl.qty, 2);
    const katana = bomColumnMap("katana", ["Product SKU", "Ingredient SKU", "Quantity"]);
    assert.equal(katana.assemblyPn, 0);
    assert.equal(katana.component, 1);
    assert.equal(katana.qty, 2);
    const crok = bomColumnMap("crok", ["BOMNum", "Ingredient", "Quantity"]);
    assert.equal(crok.assemblyPn, 0);
    assert.equal(crok.component, 1);
    const iif = "!CUST\tNAME\nCUST\tAcme\nCUST\tAcme:Kitchen remodel\n";
    assert.deepEqual(parseIif(iif, "jobs"), [["Job number", "Name", "Client"], ["Kitchen remodel", "Kitchen remodel", "Acme"]]);
    assert.throws(() => parseIif("!CUST\tNAME\nCUST\tAcme\n", "jobs"), /no job sub-customers/);
  });

  it("prefixes formula cells and leaves a negative amount as a number", () => {
    assert.equal(neutralizeFormula("=cmd|'/c calc'!A0"), "'=cmd|'/c calc'!A0");
    assert.equal(neutralizeFormula("+1+1"), "'+1+1");
    assert.equal(neutralizeFormula("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(neutralizeFormula("\t=1"), "'=1");
    assert.equal(neutralizeFormula("\tHello"), "'Hello");
    assert.equal(neutralizeFormula("\r=1"), "'=1");
    assert.equal(neutralizeFormula("-12.50"), "-12.50");
    assert.equal(csvCell("=1+1"), "'=1+1");
    assert.equal(csvCell("hello, there"), '"hello, there"');
    assert.equal(toCsv(["Name"], [["=1+1"], ["-12.50"]]), "Name\n'=1+1\n-12.50\n");
  });

  it("refuses a binary file named like a csv and hides the Postgres escape error", () => {
    const bin = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0xff]);
    for (const name of ["parts.csv", "notes.txt", "upload"]) {
      assert.throws(() => readTable(name, bin, "items"), /This file isn't a readable spreadsheet or CSV/);
    }
    assert.deepEqual(readTable("parts.csv", new Uint8Array([0x41, 0x01, 0x42]), "items"), [["AB"]]);
    assert.equal(readTable("people.csv", enc("Name\nJosé\n"), "items")[1][0], "José");
    assert.equal(tableContainsNul(["Name"], [{ cells: ["Ada"] }]), false);
    assert.equal(tableContainsNul(["Na\0me"], [{ cells: ["Ada"] }]), true);
    assert.equal(tableContainsNul(["Name"], [{ cells: ["A\0da"] }]), true);
    const detail = "unsupported Unicode escape sequence\nDETAIL: \\u0000 cannot be converted to text.";
    assert.equal(plainImportError(new Error(detail))?.message, "This file isn't a readable spreadsheet or CSV.");
    assert.equal(plainImportError(new Error("unsupported Unicode escape sequence"))?.message, "This file isn't a readable spreadsheet or CSV.");
    assert.equal(plainImportError(new Error("duplicate key value")), null);
    assert.equal(plainImportError(new ImportError("Name is required."))?.message, "Name is required.");
  });

  it("reads UTF-16 text and drops a stray control byte", () => {
    const le = utf16("Customer\tPhone\r\nBluegrass\t555\r\n", "le");
    assert.deepEqual(readTable("Customers.txt", le, "customers"), [["Customer", "Phone"], ["Bluegrass", "555"]]);
    const be = utf16("Name,City\nJosé,Paris\n", "be");
    assert.deepEqual(readTable("people.csv", be, "customers"), [["Name", "City"], ["José", "Paris"]]);
    assert.equal(readTable("notes.csv", enc("Name,Note\nAda,hello\u001bworld\n"), "items")[1][1], "helloworld");
    assert.equal(readTable("people.txt", enc("Name\nA\u0000d\u0001a\u000b\n"), "items")[1][0], "Ada");
    assert.deepEqual(readTable("people.tsv", enc("Name\tCity\r\nAda\tParis\r\n"), "customers"), [["Name", "City"], ["Ada", "Paris"]]);
  });

  it("still refuses a zip, OLE workbook, image, or PDF renamed as text", () => {
    const cases: [string, Uint8Array][] = [
      ["pack.csv", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])],
      ["book.txt", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
      ["photo.csv", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      ["pic.txt", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])],
      ["icon.csv", new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00])],
      ["scan.txt", enc("%PDF-1.4\n1 0 obj")],
      ["upload", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ];
    for (const [name, bytes] of cases) {
      assert.throws(() => readTable(name, bytes, "items"), /This file isn't a readable spreadsheet or CSV/, name);
    }
  });

  it("rejects a renamed binary spreadsheet and still reads CSV, TSV, and UTF-16 saved as .xls", () => {
    const plain = /^This file isn't a readable spreadsheet or CSV\.$/;
    const refuse = (name: string, bytes: Uint8Array) => {
      assert.throws(
        () => readTable(name, bytes, "crm_companies"),
        (err: unknown) => {
          const message = err instanceof Error ? err.message : "";
          assert.match(message, plain);
          assert.doesNotMatch(message, /Major Version|Unsupported ZIP|not a zip|Company is required/);
          return true;
        },
        name,
      );
    };
    const samples: [string, Uint8Array][] = [
      ["pdf", enc("%PDF-1.4\n1 0 obj\n")],
      ["jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])],
      ["gif", new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00])],
      ["png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])],
      ["zip", zipStore([{ name: "note.txt", text: "hello" }])],
      ["gzip", new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03])],
    ];
    for (const [label, bytes] of samples) {
      for (const ext of ["xls", "xlsx", "xlsm", "ods"]) refuse(`${label}.${ext}`, bytes);
    }
    const csv = enc("Company,Phone\nAcme,555\n");
    assert.deepEqual(readTable("customers.xls", csv, "crm_companies"), [["Company", "Phone"], ["Acme", "555"]]);
    refuse("customers.xlsx", csv);
    refuse("customers.ods", csv);
    const tsv = enc("Company\tPhone\nAcme\t555\n");
    assert.deepEqual(readTable("customers.xls", tsv, "crm_companies"), [["Company", "Phone"], ["Acme", "555"]]);
    const utf = utf16("Company\tPhone\nAcme\t555\n", "le");
    assert.deepEqual(readTable("customers.xls", utf, "crm_companies"), [["Company", "Phone"], ["Acme", "555"]]);
  });

  it("reads a one-line and a multi-line HTML table saved as .xls", () => {
    const one = enc("<table><tr><td>Company</td><td>Phone</td></tr><tr><td>Acme</td><td>555</td></tr></table>");
    const oneRows = readTable("customers.xls", one, "crm_companies");
    assert.deepEqual(oneRows, [["Company", "Phone"], ["Acme", "555"]]);
    assert.equal(splitHeader(oneRows).data[0].cells[0], "Acme");
    const multi = enc(`<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta name="ProgId" content="Excel.Sheet">
<style>td { font-family: Calibri; }</style>
</head>
<body>
<table border="1" cellpadding="0" cellspacing="0">
 <tr height="22"><td class="xl24">Company</td><td class="xl24">Phone</td></tr>
 <tr><td>Acme</td><td>555</td></tr>
 <tr><td>Beta</td><td>444</td></tr>
</table>
</body>
</html>`);
    const multiRows = readTable("customers.xls", multi, "crm_companies");
    assert.deepEqual(multiRows, [["Company", "Phone"], ["Acme", "555"], ["Beta", "444"]]);
    const header = splitHeader(multiRows);
    assert.deepEqual(header.headers.slice(0, 2), ["Company", "Phone"]);
    assert.equal(header.data.length, 2);
    assert.equal(header.data[0].cells[0], "Acme");
    assert.throws(() => readTable("customers.xlsx", one, "crm_companies"), /This file isn't a readable spreadsheet or CSV/);
    assert.throws(() => readTable("page.ods", multi, "crm_companies"), /This file isn't a readable spreadsheet or CSV/);
  });
});

describe("shared import (PGLite)", () => {
  let q: Query;
  after(() => installVolumeHost(null));
  const stage = (actor: ImportActor, kind: SharedKind, csv: string, extra: { sourceFormat?: string; options?: { fieldJobId?: number; templateName?: string; projectNumber?: string; recruitJob?: string } } = {}) =>
    stageShared(q, actor, { kind, filename: `${kind}.csv`, bytes: enc(csv), sourceFormat: extra.sourceFormat, options: extra.options });

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await q(`insert into projects (user_id, year, seq, number, name, status) values ('doug', 2026, 1, 'E-1', 'Mill', 'estimate')`);
    await q(`insert into parts (user_id, part_number, description) values ('doug', 'PN-1', 'Widget')`);
    await q(`insert into acct_customers (shop_id, name) values ('doug', 'Acme')`);
    await q(`insert into employees (shop_id, user_id, name, email, role) values ('doug', 'sam', 'Sam', 'sam@shop.test', 'estimator')`);
    installVolumeHost(memoryVolumeHost());
    for (const spec of [
      ["expense", "expense-files", "knox/crok/expense-files"],
      ["recruit", "recruit-files", "knox/crok/recruit-files"],
    ] as const) {
      const vol = await q<{ id: number }>(
        `insert into storage_volume (name, node, pool, dataset, quota_bytes, mount_path, purpose, status, created_by)
         values ($1, 'node2', 'knox', $2, 10000000000, $3, 'files', 'adopted', 'doug') returning id`,
        [spec[1], spec[2], `/srv/crok/${spec[1]}`],
      );
      await q(`insert into company_module_volume (module_id, volume_id) values ($1, $2)`, [spec[0], vol[0].id]);
    }
  });

  it("refuses another shop and a non-admin", async () => {
    const id = await stage(owner, "employees", "Name,Email,Role,Labor rate\nAda,ada@shop.test,estimator,42.50\n");
    await assert.rejects(previewShared(q, other, id), /not found/);
    await assert.rejects(stage(estimator, "employees", "Name\nNope\n"), /Owner or Admin/);
  });

  it("does not insert a binary file named csv, txt, or with no extension", async () => {
    const before = (await q<{ n: number }>(`select count(*)::int as n from shop_import_batches`))[0].n;
    const bin = new Uint8Array([0x4d, 0x5a, 0x00, 0x01, 0xff]);
    for (const filename of ["parts.csv", "notes.txt", "upload"]) {
      await assert.rejects(stageShared(q, owner, { kind: "items", filename, bytes: bin }), /This file isn't a readable spreadsheet or CSV/);
    }
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_batches`))[0].n, before);
    const staged = await stageShared(q, owner, { kind: "items", filename: "parts.txt", bytes: utf16("Name\tPrice\nWidget\t10\n", "le") });
    assert.ok(staged > 0);
    const esc = await stageShared(q, owner, { kind: "items", filename: "notes.csv", bytes: enc("Name,Note\nAda,hello\u001bworld\n") });
    assert.ok(esc > 0);
    await assert.rejects(
      stageShared(q, owner, { kind: "crm_contacts", filename: "customers.xls", bytes: enc("%PDF-1.4\n1 0 obj\n") }),
      /This file isn't a readable spreadsheet or CSV/,
    );
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_batches`))[0].n, before + 2);
    const csvXls = await stageShared(q, owner, { kind: "crm_companies", filename: "customers.xls", bytes: enc("Company,Phone\nAcme Built,555\n") });
    const pv = await previewShared(q, owner, csvXls);
    assert.equal(pv.counts.error, 0);
    assert.equal(pv.rows[0].values.name, "Acme Built");
  });

  it("commits the roster in one transaction, stamps xero, and undoes the batch", async () => {
    const bad = await stage(admin, "employees", "Name,Role\n,estimator\nPat,estimator\n", { sourceFormat: "xero" });
    assert.equal((await previewShared(q, admin, bad)).counts.error, 1);
    await assert.rejects(commitShared(q, admin, bad), /errors/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from employees where name = 'Pat'`))[0].n, 0);

    const id = await stage(owner, "employees", "Name,Email,Role,Labor rate\nAda,ada@shop.test,estimator,42.50\n", { sourceFormat: "xero" });
    const r = await commitShared(q, owner, id);
    assert.deepEqual(r, { imported: 1, skipped: 0, flagged: 0 });
    const ada = (await q<{ labor_rate: string; source_format: string }>(`select labor_rate::text, source_format from employees where shop_id = 'doug' and name = 'Ada'`))[0];
    assert.equal(ada.source_format, "xero");
    assert.equal(isAiExcluded(ada), true);
    assert.equal(Number(ada.labor_rate), 42.5);
    const stamp = (await q<{ source_format: string }>(`select source_format from import_source_stamps where shop_id = 'doug' and entity_table = 'employees'`))[0];
    assert.equal(stamp.source_format, "xero");
    await undoShared(q, owner, id);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from employees where name = 'Ada'`))[0].n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from import_source_stamps where shop_id = 'doug' and entity_table = 'employees'`))[0].n, 0);
    assert.ok((await listSharedLog(q, owner)).some((row) => row.action === "undo"));
  });

  it("dedupes CRM companies against accounting customers", async () => {
    const id = await stage(owner, "crm_companies", "Company,Phone\nAcme,555\nNewCo,1\n", { sourceFormat: "xero" });
    const pv = await previewShared(q, owner, id);
    assert.equal(pv.counts.create, 2);
    await commitShared(q, owner, id);
    const rows = await q<{ name: string; kind: string; source_format: string }>(`select name, kind, source_format from crm_accounts where shop_id = 'doug' order by name`);
    assert.deepEqual(rows.map((r) => [r.name, r.kind, r.source_format]), [["Acme", "customer", "xero"], ["NewCo", "prospect", "xero"]]);
    const link = (await q<{ crm_account_id: string | null }>(`select crm_account_id::text from acct_customers where shop_id = 'doug' and name = 'Acme'`))[0];
    assert.ok(link.crm_account_id);
    const again = await stage(owner, "crm_companies", "Company\nAcme\n");
    assert.equal((await previewShared(q, owner, again)).counts.skip, 1);
    await discardShared(q, owner, again);
  });

  it("puts cost codes on a job or in a template, and rejects a bad code", async () => {
    const job = await stage(owner, "jobs", "Job number,Name,Client\n000002-2026,Tank,Acme\n");
    await commitShared(q, owner, job);
    const jobId = Number((await q<{ id: number }>(`select id from field_jobs where shop_id = 'doug' and number = '000002-2026'`))[0].id);
    const bad = await stage(owner, "cost_codes", "Code,Description\nBAD CODE,no\nAB-1,Steel\n", { options: { fieldJobId: jobId } });
    assert.equal((await previewShared(q, owner, bad)).counts.error, 1);
    await assert.rejects(commitShared(q, owner, bad), /errors/);
    const ok = await stage(owner, "cost_codes", "Code,Description\nAB-1,Steel\n", { options: { templateName: "Shop standard" }, sourceFormat: "qbo" });
    await commitShared(q, owner, ok);
    const code = (await q<{ code: string; source_format: string }>(`select code, source_format from cost_code_templates where shop_id = 'doug'`))[0];
    assert.equal(code.code, "AB-1");
    assert.equal(code.source_format, "qbo");
    const onJob = await stage(owner, "cost_codes", "Code,Description\nAB-1,Steel\n", { options: { fieldJobId: jobId } });
    await commitShared(q, owner, onJob);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from job_cost_codes where field_job_id = $1`, [jobId]))[0].n, 1);
  });

  it("flags takeoff lines that do not match a part and still imports them", async () => {
    const id = await stage(owner, "takeoff_lines", "Item Code,Description,Quantity,Unit Cost\nPN-1,Widget,2,5\nZZ-9,Missing,1,1\n", {
      sourceFormat: "stack",
      options: { projectNumber: "E-1" },
    });
    const pv = await previewShared(q, owner, id);
    assert.equal(pv.counts.flag, 1);
    assert.equal(pv.counts.create, 1);
    assert.match(pv.rows.find((r) => r.action === "flag")!.note, /ZZ-9/);
    await commitShared(q, owner, id);
    const lines = await q<{ part_number: string; source_format: string }>(`select part_number, source_format from line_items where part_number in ('PN-1', 'ZZ-9') order by part_number`);
    assert.deepEqual(lines.map((l) => l.part_number), ["PN-1", "ZZ-9"]);
    assert.ok(lines.every((l) => l.source_format === "stack"));
    const foreign = await stage(other, "takeoff_lines", "Description,Quantity\nNope,1\n", { options: { projectNumber: "E-1" } });
    assert.match((await previewShared(q, other, foreign)).rows[0].errors.join(" "), /not on this shop/);
  });

  it("refuses a closed week and splits weekend hours after 40", async () => {
    await q(`insert into time_weeks (user_id, week_start, straight, ot, status) values ('sam', '2026-10-05', 8, 0, 'submitted')`);
    const closed = await stage(owner, "timesheets", "Employee,Date,Hours\nSam,2026-10-07,8\n");
    assert.match((await previewShared(q, owner, closed)).rows[0].errors.join(" "), /closed/);
    await assert.rejects(commitShared(q, owner, closed), /errors/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from time_segments where user_id = 'sam'`))[0].n, 0);

    const unknown = await stage(owner, "timesheets", "Employee,Date,Hours\nNobody,2026-10-12,8\n");
    assert.match((await previewShared(q, owner, unknown)).rows[0].errors.join(" "), /No employee/);

    const id = await stage(owner, "timesheets", "Employee,Date,Hours\nSam,2026-10-12,36\nSam,2026-10-17,8\n", { sourceFormat: "qbo" });
    await commitShared(q, owner, id);
    const segs = await q<{ hours: number; pay: string; source_format: string }>(
      `select hours, pay, source_format from time_segments where user_id = 'sam' order by work_date, pay`,
    );
    assert.equal(segs.length, 3);
    assert.equal(segs.filter((s) => s.pay === "straight").reduce((n, s) => n + Number(s.hours), 0), 40);
    assert.equal(segs.filter((s) => s.pay === "ot").reduce((n, s) => n + Number(s.hours), 0), 4);
    assert.ok(segs.every((s) => s.source_format === "qbo"));
  });

  it("keeps both punches of a split shift and still skips a real re-import", async () => {
    const csv = "Employee,Date,Hours,Note,Clock In,Clock Out\nSam,2026-10-21,4,,7:00 AM,11:00 AM\nSam,2026-10-21,4,,12:00 PM,4:00 PM\n";
    const id = await stage(owner, "timesheets", csv);
    const pv = await previewShared(q, owner, id);
    assert.equal(pv.counts.create, 2);
    assert.equal(pv.counts.skip, 0);
    await commitShared(q, owner, id);
    const segs = await q<{ hours: number; in_min: number; out_min: number }>(
      `select hours, in_min, out_min from time_segments where user_id = 'sam' and work_date = '2026-10-21' order by in_min`,
    );
    assert.equal(segs.length, 2);
    assert.equal(segs.reduce((n, s) => n + Number(s.hours), 0), 8);
    assert.deepEqual(segs.map((s) => [Number(s.in_min), Number(s.out_min)]), [[7 * 60, 11 * 60], [12 * 60, 16 * 60]]);
    const again = await stage(owner, "timesheets", csv);
    const second = await previewShared(q, owner, again);
    assert.equal(second.counts.create, 0);
    assert.equal(second.counts.skip, 2);
    assert.match(second.rows[0].note, /Already imported/);
    await q(`insert into time_codes (code, name, sort_order) values (1, 'Regular', 10) on conflict (code) do nothing`);
    const code = (await q<{ id: number }>(`select id from time_codes where code = 1`))[0].id;
    await q(
      `insert into time_segments (user_id, work_date, hours, pay, charge, code_id, note) values ('sam', '2026-10-22', 4, 'straight', 'straight', $1, '')`,
      [code],
    );
    const other = await stage(owner, "timesheets", "Employee,Date,Hours,Clock In,Clock Out\nSam,2026-10-22,4,7:00 AM,11:00 AM\n");
    assert.equal((await previewShared(q, owner, other)).counts.create, 1);
  });

  it("skips a timesheet that was already imported", async () => {
    const csv = "Employee,Date,Hours\nSam,2026-10-13,8\nSam,2026-10-13,8\n";
    const first = await stage(owner, "timesheets", "Employee,Date,Hours\nSam,2026-10-13,8\n");
    await commitShared(q, owner, first);
    const again = await stage(owner, "timesheets", csv);
    const pv = await previewShared(q, owner, again);
    assert.equal(pv.counts.create, 0);
    assert.equal(pv.counts.skip, 2);
    assert.match(pv.rows[0].note, /Already imported/);
    assert.match(pv.rows[1].note, /listed twice|Already imported/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from time_segments where user_id = 'sam' and work_date = '2026-10-13'`))[0].n, 1);
  });

  it("uses the shop week, the hours-before-OT cap, and Weekend OT", async () => {
    await q(
      `insert into time_shop_settings (shop_id, weekend_ot, week_start, day_hours, week_hours, clock_style)
       values ('doug', true, 'Monday', '8', '38', 'ampm')
       on conflict (shop_id) do update
         set weekend_ot = true, week_start = 'Monday', week_hours = '38'`,
    );
    await q(`insert into time_codes (code, name, sort_order) values (1, 'Regular', 10) on conflict (code) do nothing`);
    const code = (await q<{ id: number }>(`select id from time_codes where code = 1`))[0].id;
    await q(
      `insert into time_segments (user_id, work_date, hours, pay, charge, code_id) values ('sam', '2026-11-02', 32, 'straight', 'straight', $1)`,
      [code],
    );
    const id = await stage(owner, "timesheets", "Employee,Date,Hours\nSam,2026-11-06,8\nSam,2026-11-07,8\n");
    await commitShared(q, owner, id);
    const rows = await q<{ work_date: string; hours: number; pay: string }>(
      `select work_date::text, hours, pay from time_segments where user_id = 'sam' and work_date >= '2026-11-06' and work_date <= '2026-11-07' order by work_date, pay`,
    );
    const friday = rows.filter((r) => String(r.work_date).slice(0, 10) === "2026-11-06");
    const saturday = rows.filter((r) => String(r.work_date).slice(0, 10) === "2026-11-07");
    assert.equal(friday.reduce((n, r) => n + (r.pay === "straight" ? Number(r.hours) : 0), 0), 6);
    assert.equal(friday.reduce((n, r) => n + (r.pay === "ot" ? Number(r.hours) : 0), 0), 2);
    assert.equal(saturday.reduce((n, r) => n + (r.pay === "ot" ? Number(r.hours) : 0), 0), 8);
    assert.equal(saturday.reduce((n, r) => n + (r.pay === "straight" ? Number(r.hours) : 0), 0), 0);

    await q(`update time_shop_settings set week_start = 'Sunday', weekend_ot = false, week_hours = '40' where shop_id = 'doug'`);
    await q(`insert into time_weeks (user_id, week_start, straight, ot, status) values ('sam', '2026-11-08', 8, 0, 'approved')`);
    const closed = await stage(owner, "timesheets", "Employee,Date,Hours\nSam,2026-11-09,8\n");
    assert.match((await previewShared(q, owner, closed)).rows[0].errors.join(" "), /Week of 2026-11-08 is closed/);
    await q(`update time_shop_settings set week_start = 'Monday', weekend_ot = false, week_hours = '40' where shop_id = 'doug'`);
  });

  it("turns a QuickBooks sub-customer into the parent company and a job", async () => {
    const csv = "Customer,Phone\nBluegrass Builders DD9X,555\nBluegrass Builders DD9X:Hamburg Pavilion,555\n";
    const id = await stage(owner, "crm_companies", csv, { sourceFormat: "qbo" });
    const pv = await previewShared(q, owner, id);
    assert.equal(pv.counts.error, 0);
    assert.equal(pv.counts.create, 2);
    await commitShared(q, owner, id);
    const companies = await q<{ name: string }>(`select name from crm_accounts where shop_id = 'doug' and name ilike 'Bluegrass Builders DD9X%' order by name`);
    assert.deepEqual(companies.map((c) => c.name), ["Bluegrass Builders DD9X"]);
    const job = (await q<{ number: string; client: string }>(`select number, client from field_jobs where shop_id = 'doug' and number = 'Hamburg Pavilion'`))[0];
    assert.equal(job.client, "Bluegrass Builders DD9X");
    const again = await stage(owner, "crm_companies", csv, { sourceFormat: "qbo" });
    const againPv = await previewShared(q, owner, again);
    assert.equal(againPv.counts.error, 0);
    assert.equal(againPv.counts.create, 0);
    assert.match(againPv.rows.map((row) => row.note).join(" "), /Already/);
    await commitShared(q, owner, again);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from field_jobs where shop_id = 'doug' and number = 'Hamburg Pavilion'`))[0].n, 1);
    await undoShared(q, owner, id);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from crm_accounts where shop_id = 'doug' and name ilike 'Bluegrass%'`))[0].n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from field_jobs where shop_id = 'doug' and number = 'Hamburg Pavilion'`))[0].n, 0);

    await q(`insert into crm_accounts (shop_id, name, created_by) values ('doug', 'Bluegrass Builders DD9X', 'doug')`);
    const people = await stage(owner, "crm_contacts", "Customer,Full Name,Email\nBluegrass Builders DD9X:Hamburg Pavilion,Pat,pat@b.test\n");
    const contactPv = await previewShared(q, owner, people);
    assert.equal(contactPv.counts.error, 0);
    assert.equal(contactPv.rows[0].values.company, "Bluegrass Builders DD9X");
    assert.equal(contactPv.rows[0].values.name, "Pat");
    const blank = await stage(owner, "crm_contacts", "Customer,Full Name\nBluegrass Builders DD9X:Hamburg Pavilion,\n");
    const blankPv = await previewShared(q, owner, blank);
    assert.equal(blankPv.counts.error, 0);
    assert.equal(blankPv.counts.create, 0);
    assert.equal(blankPv.counts.skip, 1);
    assert.equal(blankPv.rows[0].values.company, "Bluegrass Builders DD9X");
    assert.equal(blankPv.rows[0].values.name, "");
    assert.match(blankPv.rows[0].note, /not a contact/);
    await commitShared(q, owner, blank);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from crm_contacts where shop_id = 'doug' and name = 'Hamburg Pavilion'`))[0].n, 0);

    const billed = "Builders Inc A4A1 Attn: Accounts Payable";
    assert.equal(qboSubCustomer(billed), null);
    const attn = await stage(owner, "crm_companies", `Company\nAttn:\n${billed}\n"=HYPERLINK(""http://example.com"",""Acme Site"")"\n`);
    const attnPv = await previewShared(q, owner, attn);
    assert.equal(attnPv.counts.error, 0);
    assert.equal(attnPv.rows[0].values.name, "Attn:");
    assert.equal(attnPv.rows[1].values.name, billed);
    assert.equal(attnPv.rows[2].values.name, "Acme Site");
    await commitShared(q, owner, attn);
    const names = await q<{ name: string }>(`select name from crm_accounts where shop_id = 'doug' and name in ('Attn:', 'Acme Site', 'http', $1) order by name`, [billed]);
    assert.deepEqual(names.map((r) => r.name), ["Acme Site", "Attn:", billed]);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from field_jobs where shop_id = 'doug' and (number = 'Accounts Payable' or client in ('Attn:', 'http', 'Acme Site', 'Builders Inc A4A1 Attn'))`))[0].n, 0);
  });

  it("stores a sales price as the list price and leaves a blank purchase cost at zero", async () => {
    const id = await stage(owner, "items", "Name,Sales Price,Purchase Cost\nService call,145.00,\nWidget sale,20,8\n");
    await commitShared(q, owner, id);
    const rows = await q<{ part_number: string; unit_cost: number; list_price: number }>(
      `select part_number, unit_cost, list_price from parts where part_number in ('Service call', 'Widget sale') order by part_number`,
    );
    assert.equal(rows[0].part_number, "Service call");
    assert.equal(Number(rows[0].unit_cost), 0);
    assert.equal(Number(rows[0].list_price), 145);
    assert.equal(Number(rows[1].unit_cost), 8);
    assert.equal(Number(rows[1].list_price), 20);
  });

  it("does not import a QuickBooks timestamp footer as an employee", async () => {
    const csv = "Bluegrass Mechanical\nEmployee List\nThursday, October 22, 2026 01:35 PM GMT-04:00\nName,Email\nRita,rita@shop.test\nThursday, October 22, 2026 01:35 PM GMT-04:00\n";
    const id = await stage(owner, "employees", csv);
    const pv = await previewShared(q, owner, id);
    assert.equal(pv.counts.create, 1);
    assert.equal(pv.counts.error, 0);
    assert.equal(pv.rows.some((row) => String(row.values.name).includes("Thursday")), false);
  });

  it("imports an IIF item section onto parts", async () => {
    const iif = "!INVITEM\tNAME\tDESC\tCOST\nINVITEM\tValve\tBrass valve\t12.5\n";
    const id = await stageShared(q, owner, { kind: "items", filename: "items.iif", bytes: enc(iif), sourceFormat: "qbd" });
    await commitShared(q, owner, id);
    const part = (await q<{ description: string; source_format: string; unit_cost: number }>(`select description, source_format, unit_cost from parts where part_number = 'Valve'`))[0];
    assert.equal(part.description, "Brass valve");
    assert.equal(part.source_format, "qbd");
    assert.equal(Number(part.unit_cost), 12.5);
  });

  it("builds an assembly from a STACK preset and refuses a missing part", async () => {
    await q(`insert into parts (user_id, part_number, description, unit_cost) values ('doug', 'PN-2', 'Bolt', 2)`);
    const bad = await stage(owner, "bom", "Assembly,Item Code,Quantity\nPump,ZZ-9,1\n", { sourceFormat: "stack" });
    assert.match((await previewShared(q, owner, bad)).rows[0].errors.join(" "), /ZZ-9/);
    await assert.rejects(commitShared(q, owner, bad), /ZZ-9/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from parts where description = 'Pump'`))[0].n, 0);

    const id = await stage(owner, "bom", "Assembly,Item Code,Quantity\nPump skid,PN-1,2\nPump skid,PN-2,1\n", { sourceFormat: "stack" });
    await commitShared(q, owner, id);
    const asm = (await q<{ id: number; source_format: string }>(`select id, source_format from parts where description = 'Pump skid' and is_assembly`))[0];
    assert.equal(asm.source_format, "stack");
    const members = await q<{ part_number: string; source_format: string }>(
      `select p.part_number, m.source_format from assembly_members m join parts p on p.id = m.component_id where m.assembly_id = $1 order by p.part_number`,
      [asm.id],
    );
    assert.deepEqual(members.map((m) => m.part_number), ["PN-1", "PN-2"]);
    assert.ok(members.every((m) => m.source_format === "stack"));
    await undoShared(q, owner, id);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from parts where description = 'Pump skid'`))[0].n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from assembly_members m where not exists (select 1 from parts p where p.id = m.assembly_id)`))[0].n, 0);
  });

  it("saves imported parts and kits on the shop and continues the shop assembly numbers", async () => {
    const buyer: ImportActor = { userId: "pat", shopId: "doug", role: "admin", isOwner: false };
    await q(
      `insert into parts (user_id, part_number, description, is_assembly) values ('doug', 'ASM-000001', 'Existing kit', true)`,
    );
    const item = await stage(buyer, "items", "Name,Description,Cost\nGasket,Red gasket,3\n", { sourceFormat: "qbd" });
    await commitShared(q, buyer, item);
    const part = (await q<{ user_id: string }>(`select user_id from parts where part_number = 'Gasket'`))[0];
    assert.equal(part.user_id, "doug");

    const kit = await stage(buyer, "bom", "Assembly,Item Code,Quantity\nTank kit,PN-1,2\n", { sourceFormat: "katana" });
    await commitShared(q, buyer, kit);
    const asm = (await q<{ user_id: string; part_number: string }>(
      `select user_id, part_number from parts where description = 'Tank kit' and is_assembly`,
    ))[0];
    assert.equal(asm.user_id, "doug");
    assert.equal(asm.part_number, "ASM-000002");
    const member = (await q<{ user_id: string }>(
      `select m.user_id from assembly_members m join parts p on p.id = m.assembly_id where p.part_number = 'ASM-000002'`,
    ))[0];
    assert.equal(member.user_id, "doug");
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from parts where part_number = 'ASM-000001'`))[0].n, 1);
  });

  it("imports expenses with a receipt zip, stamps xero, and keeps infected bytes out", async () => {
    const docsBefore = (await q<{ n: number }>(`select count(*)::int as n from documents`))[0].n;
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const zip = zipBytes([{ name: "lowes.jpg", bytes: jpeg }]);
    const id = await stageShared(q, owner, {
      kind: "expenses",
      filename: "expenses.csv",
      bytes: enc("Vendor,Amount,Date,Receipt\nLowes,12.50,2026-10-01,lowes.jpg\n"),
      sourceFormat: "xero",
      options: { projectNumber: "E-1" },
      attachment: { filename: "receipts.zip", bytes: zip },
      scan: async () => "clean",
    });
    const pv = await previewShared(q, owner, id);
    assert.equal(pv.counts.error, 0);
    assert.equal(pv.counts.create, 1);
    await commitShared(q, owner, id);
    const row = (await q<{ amount: number; source_format: string; document_id: number | null }>(
      `select amount, source_format, document_id from expense_items where vendor = 'Lowes'`,
    ))[0];
    assert.equal(Number(row.amount), 12.5);
    assert.equal(row.source_format, "xero");
    assert.equal(isAiExcluded(row), true);
    assert.ok(row.document_id);
    const doc = (await q<{ status: string; filename: string; nbytes: number | null; volume_key: string | null }>(
      `select status, filename, octet_length(file_data)::int as nbytes, volume_key from documents where id = $1`,
      [row.document_id],
    ))[0];
    assert.equal(doc.status, "posted");
    assert.equal(doc.filename, "lowes.jpg");
    assert.equal(doc.nbytes, null);
    assert.ok(doc.volume_key);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from documents`))[0].n, docsBefore + 1);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_files where filename = 'lowes.jpg'`))[0].n, 0);
    await undoShared(q, owner, id);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from expense_items where vendor = 'Lowes'`))[0].n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from documents where filename = 'lowes.jpg'`))[0].n, 0);

    const infected = await stageShared(q, owner, {
      kind: "expenses",
      filename: "expenses.csv",
      bytes: enc("Vendor,Amount,Receipt\nAce,9.00,ace.jpg\n"),
      options: { projectNumber: "E-1" },
      attachment: { filename: "ace.jpg", bytes: jpeg },
      scan: async () => "infected",
    });
    assert.match((await previewShared(q, owner, infected)).rows[0].errors.join(" "), /virus scan/);
    await assert.rejects(commitShared(q, owner, infected), /virus scan/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from expense_items where vendor = 'Ace'`))[0].n, 0);
    const kept = (await q<{ empty: boolean }>(`select bytes is null as empty from shop_import_files where filename = 'ace.jpg'`))[0];
    assert.equal(kept.empty, true);

    const foreign = await stage(other, "expenses", "Vendor,Amount\nNope,4\n", { options: { projectNumber: "E-1" } });
    assert.match((await previewShared(q, other, foreign)).rows[0].errors.join(" "), /not on this shop/);
  });

  it("imports candidates with a scanned resume and will not use another shop's job", async () => {
    if ((process.env.BETTER_AUTH_SECRET || "").trim().length < 24) process.env.BETTER_AUTH_SECRET = "test-recruit-file-key-0123456789";
    await q(`insert into recruit_job (shop_id, title, created_by) values ('doug', 'Welder', 'doug')`);
    const pdf = new TextEncoder().encode("%PDF-1.4\n");
    const id = await stageShared(q, owner, {
      kind: "candidates",
      filename: "people.csv",
      bytes: enc("Name,Email\nAda,ada@shop.test\n"),
      sourceFormat: "xero",
      options: { recruitJob: "Welder" },
      attachment: { filename: "ada.pdf", bytes: pdf },
      scan: async () => "clean",
    });
    await commitShared(q, owner, id);
    const person = (await q<{ source_format: string }>(`select source_format from recruit_candidate where shop_id = 'doug' and email = 'ada@shop.test'`))[0];
    assert.equal(person.source_format, "xero");
    assert.equal(isAiExcluded(person), true);
    const resume = (await q<{ scan_status: string; n: number }>(`select scan_status, count(*)::int as n from recruit_file where shop_id = 'doug' group by scan_status`))[0];
    assert.equal(resume.n, 1);
    assert.equal(resume.scan_status, "clean");
    await undoShared(q, owner, id);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from recruit_candidate where email = 'ada@shop.test'`))[0].n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from recruit_file where shop_id = 'doug'`))[0].n, 0);

    const foreign = await stage(other, "candidates", "Name,Email\nZed,zed@shop.test\n", { options: { recruitJob: "Welder" } });
    assert.match((await previewShared(q, other, foreign)).rows[0].errors.join(" "), /not on this shop/);
  });

  it("skips an expense that was already imported and stores a formula as text", async () => {
    const first = await stage(owner, "expenses", "Vendor,Amount,Date\nHarbor,8.00,2026-10-02\nHarbor,8.00,2026-10-02\n", {
      options: { projectNumber: "E-1" },
    });
    const pv = await previewShared(q, owner, first);
    assert.equal(pv.counts.create, 1);
    assert.equal(pv.counts.skip, 1);
    assert.equal(pv.rows[1].note, "Already imported.");
    await commitShared(q, owner, first);
    const again = await stage(owner, "expenses", "Vendor,Amount,Date\nHarbor,8.00,2026-10-02\n", { options: { projectNumber: "E-1" } });
    assert.equal((await previewShared(q, owner, again)).rows[0].note, "Already imported.");

    const items = await stage(owner, "items", "Name,Cost\n=cmd|calc,-12.50\n");
    const itemPv = await previewShared(q, owner, items);
    assert.equal(itemPv.rows[0].values.name, "'=cmd|calc");
    assert.equal(itemPv.counts.error, 0);
    await commitShared(q, owner, items);
    const part = (await q<{ part_number: string; unit_cost: number }>(`select part_number, unit_cost from parts where part_number = $1`, ["'=cmd|calc"]))[0];
    assert.equal(part.part_number, "'=cmd|calc");
    assert.equal(Number(part.unit_cost), -12.5);
  });

  it("skips a finished-good BOM line and imports the component", async () => {
    const id = await stage(owner, "bom", "BOMNum,PartNumber,Quantity\nFG-1,FG-1,1\nFG-1,PN-1,2\n", { sourceFormat: "fishbowl" });
    const pv = await previewShared(q, owner, id);
    assert.equal(pv.rows[0].note, "Finished good, not a component.");
    assert.equal(pv.rows[0].action, "skip");
    assert.equal(pv.counts.create, 1);
    assert.equal(pv.counts.error, 0);
    await commitShared(q, owner, id);
    const asm = (await q<{ id: number }>(`select id from parts where part_number = 'FG-1' and is_assembly`))[0];
    const members = await q<{ part_number: string }>(
      `select p.part_number from assembly_members m join parts p on p.id = m.component_id where m.assembly_id = $1`,
      [asm.id],
    );
    assert.deepEqual(members.map((m) => m.part_number), ["PN-1"]);
    assert.equal((await q<{ source_format: string }>(`select source_format from shop_import_batches where id = $1`, [id]))[0].source_format, "fishbowl");
    const katana = await stage(owner, "bom", "Product SKU,Ingredient SKU,Quantity\nKAT-1,PN-1,3\n", { sourceFormat: "katana" });
    const katanaPv = await previewShared(q, owner, katana);
    assert.equal(katanaPv.counts.error, 0);
    assert.equal(katanaPv.rows[0].values.assemblyPn, "KAT-1");
    assert.equal(katanaPv.rows[0].values.component, "PN-1");
    assert.equal((await q<{ source_format: string }>(`select source_format from shop_import_batches where id = $1`, [katana]))[0].source_format, "katana");
  });

  it("imports an IIF job sub-customer and leaves the parent customer off the job list", async () => {
    const iif = "!CUST\tNAME\nCUST\tAcme\nCUST\tAcme:Kitchen remodel\n";
    const id = await stageShared(q, owner, { kind: "jobs", filename: "jobs.iif", bytes: enc(iif), sourceFormat: "qbd" });
    assert.equal((await previewShared(q, owner, id)).counts.create, 1);
    await commitShared(q, owner, id);
    const jobs = await q<{ number: string; client: string }>(`select number, client from field_jobs where shop_id = 'doug' and number = 'Kitchen remodel'`);
    assert.deepEqual(jobs, [{ number: "Kitchen remodel", client: "Acme" }]);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from field_jobs where shop_id = 'doug' and number = 'Acme'`))[0].n, 0);
  });

  it("refuses to undo hours on a submitted or approved week", async () => {
    const id = await stage(owner, "timesheets", "Employee,Date,Hours\nSam,2026-10-20,8\n");
    await commitShared(q, owner, id);
    await q(`insert into time_weeks (user_id, week_start, straight, ot, status) values ('sam', '2026-10-19', 8, 0, 'submitted')`);
    await assert.rejects(undoShared(q, owner, id), /Week of 2026-10-19 is submitted, so those hours stay/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from time_segments where user_id = 'sam' and work_date = '2026-10-20'`))[0].n, 1);
    await q(`update time_weeks set status = 'approved' where user_id = 'sam' and week_start = '2026-10-19'`);
    await assert.rejects(undoShared(q, owner, id), /approved, so those hours stay/);
    await q(`update time_weeks set status = 'rejected' where user_id = 'sam' and week_start = '2026-10-19'`);
    await undoShared(q, owner, id);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from time_segments where user_id = 'sam' and work_date = '2026-10-20'`))[0].n, 0);
  });
});

describe("import screen", () => {
  it("shows one step at a time and saves the column mapping with the save bar", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "components", "shared-import-desk.tsx"), "utf8");
    for (const step of ["choose", "file", "map", "preview", "done"]) {
      assert.match(src, new RegExp(`data-testid="import-step-${step}"`));
      assert.match(src, new RegExp(`step === "${step}"`));
    }
    assert.match(src, /StickySaveBar/);
    assert.match(src, /Import another|Undo this import/);
    assert.match(src, /aria-label="Resumes"/);
    assert.match(src, /aria-label="Receipts"/);
    const asm = readFileSync(join(import.meta.dirname, "..", "components", "assembly-import.tsx"), "utf8");
    assert.match(asm, /BOM_PRESET_LIST/);
    assert.match(asm, /sourceFormat/);
    assert.match(asm, /fishbowl/);
    assert.match(asm, /katana/);
    assert.equal(SHARED_FORMATS.fishbowl, "Fishbowl");
    assert.equal(SHARED_FORMATS.katana, "Katana");
    const kits = readFileSync(join(import.meta.dirname, "import-connect-core.ts"), "utf8");
    assert.match(kits, /csvCell\(value\)/);
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    assert.match(shell, /role: access\.role/);
    const access = readFileSync(join(import.meta.dirname, "use-access.ts"), "utf8");
    assert.match(access, /role: my\.role/);
    const screen = screenByNo(1010)!;
    const grants = emptyGrants();
    const open = (role: string, extra: { isOwner?: boolean; isDeveloper?: boolean } = {}) =>
      canOpenScreen({ isOwner: extra.isOwner === true, isDeveloper: extra.isDeveloper === true, role, access: { account: "admin" }, grants }, screen);
    assert.equal(open("estimator"), false);
    assert.equal(open("admin"), true);
    assert.equal(open("estimator", { isOwner: true }), true);
    assert.equal(open("estimator", { isDeveloper: true }), true);
  });
});

describe("server functions", () => {
  it("every shared import server function is signed in and checks Owner or Admin", () => {
    const src = readFileSync(join(import.meta.dirname, "shared-import.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 7, `found ${fns.length}`);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /actorFor\(context\.userId\)/, `${fn} needs the Owner or Admin check`);
    }
    assert.match(src, /plainImportError\(err\)/);
  });
});
