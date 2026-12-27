import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  addressLines,
  cssString,
  letterheadContactLines,
  letterheadIdentity,
  preparedForRows,
  PROPOSAL_HEADER_OFFICE_CAP,
  proposalHeaderOffices,
  proposalOfficeLines,
  revisionLabel,
  revisionMark,
  previewLayoutScale,
  SIGNATURE_KEEP_ABOVE_PX,
  signatureDropPx,
  siteAddressColumn,
  unscaledPreviewPx,
  splitGroupRows,
  type ProposalOfficePick,
} from "./proposal-layout-core.ts";
import { loadProposalHeaderOffices } from "./proposal-header-offices.ts";
import { loadProposalParty, PROPOSAL_PARTY_SQL, selectProposalParty, type PartyAccount, type PartyContact, type PartyOpp } from "./proposal-party-core.ts";

test("short groups stay whole", () => {
  assert.deepEqual(splitGroupRows([1, 2, 3, 4]), { head: [1, 2, 3, 4], rest: [] });
  assert.deepEqual(splitGroupRows([1]), { head: [1], rest: [] });
});

test("long groups keep the first rows with the heading", () => {
  const r = splitGroupRows([1, 2, 3, 4, 5, 6]);
  assert.deepEqual(r.head, [1, 2, 3]);
  assert.deepEqual(r.rest, [4, 5, 6]);
});

test("revision label", () => {
  assert.equal(revisionLabel(null), "Original");
  assert.equal(revisionLabel(0), "Original");
  assert.equal(revisionLabel(3), "Rev 3");
  assert.equal(revisionMark(null), "Original");
  assert.equal(revisionMark(0), "Original");
  assert.equal(revisionMark(3), "3");
});

test("css string escapes quotes and backslashes", () => {
  assert.equal(cssString('A "b" \\ c\nd'), '"A \\"b\\" \\\\ c d"');
});

import { proposalCompanyName, contractFormCompanyName, companyInitials } from "./proposal-layout-core.ts";

test("company name falls back to shop id, then CROK", () => {
  assert.equal(proposalCompanyName({ name: " Huge Company ", shopId: "FastnSecure" }), "Huge Company");
  assert.equal(proposalCompanyName({ name: "", shopId: "FastnSecure" }), "FastnSecure");
  assert.equal(proposalCompanyName({ name: " ", shopId: "" }), "CROK");
  assert.equal(proposalCompanyName(null), "CROK");
});

test("the contract form uses the proposal company name", () => {
  const stored = { name: " Cedar Lane Fabrication ", shopId: "other-desk" };
  assert.equal(contractFormCompanyName(stored), "Cedar Lane Fabrication");
  assert.equal(contractFormCompanyName(stored), proposalCompanyName(stored));
  assert.equal(contractFormCompanyName({ name: "", shopId: "pine-yard" }), proposalCompanyName({ name: "", shopId: "pine-yard" }));
  assert.equal(contractFormCompanyName({ name: " ", shopId: " " }), "");
  assert.equal(contractFormCompanyName(null), "");
  assert.notEqual(contractFormCompanyName(null), proposalCompanyName(null));
});

test("initials", () => {
  assert.equal(companyInitials("Huge Company"), "HC");
  assert.equal(companyInitials("FastnSecure"), "FAS");
  assert.equal(companyInitials("The Acme Controls Co., Inc."), "AC");
});

test("letterhead keeps stored punctuation and shows the name once", () => {
  const stored = "Acme Controls Inc,.";
  const withLogo = letterheadIdentity({ companyName: `  ${stored}  `, hasLogo: true, contactLines: ["555-0190", " "] });
  assert.equal(withLogo.wordmark, null);
  assert.equal(withLogo.name, stored);
  assert.deepEqual(withLogo.lines, ["555-0190"]);
  const bare = letterheadIdentity({ companyName: stored, hasLogo: false, contactLines: [] });
  assert.equal(bare.wordmark, stored);
  assert.equal(bare.name, null);
  assert.deepEqual(bare.lines, []);
});

test("letterhead contact skips blanks and adds no punctuation", () => {
  assert.deepEqual(
    letterheadContactLines({
      address1: "900 Warehouse Row",
      address2: " ",
      city: "Lexington",
      region: "KY",
      postalCode: "40511",
      country: "",
      phone: "555-0190",
      web: "harborpine.example",
    }),
    ["900 Warehouse Row", "Lexington KY 40511", "555-0190", "harborpine.example"],
  );
  assert.deepEqual(letterheadContactLines(null), []);
  assert.deepEqual(addressLines("12 Reading Lane\n\nLexington KY 40508"), ["12 Reading Lane", "Lexington KY 40508"]);
});

test("site address column is only a known name", () => {
  assert.equal(siteAddressColumn(["name", "site_address"]), "site_address");
  assert.equal(siteAddressColumn(["Job_Address"]), "job_address");
  assert.equal(siteAddressColumn(["address", "phone"]), null);
});

const shop = "shop-a";
const oakbind = (over: Partial<PartyAccount> = {}): PartyAccount => ({
  id: "oak",
  shopId: shop,
  name: "Oakbind Library",
  clientRef: "C-14",
  phone: "555-0100",
  address: "400 Oak Street\nLexington KY 40507",
  ...over,
});
const mira = (over: Partial<PartyContact> = {}): PartyContact => ({
  id: "mira",
  accountId: "oak",
  shopId: shop,
  name: "Mira Chen",
  title: "Library Director",
  email: "mira@oakbind.example",
  phone: "555-0142",
  mobile: "",
  sortOrder: 1,
  ...over,
});

test("prepared for uses the linked CRM record and skips empty fields", () => {
  const party = selectProposalParty({
    shopId: shop,
    clientText: "Oakbind Library",
    numbers: ["2026-00120"],
    accounts: [oakbind({ phone: "555-0100" })],
    contacts: [mira({ title: "", mobile: "555-0199", phone: "" })],
    opps: [],
  });
  assert.deepEqual(party, {
    name: "Oakbind Library",
    contactName: "Mira Chen",
    title: "",
    addressLines: ["400 Oak Street", "Lexington KY 40507"],
    phone: "555-0199",
    email: "mira@oakbind.example",
    lines: ["Mira Chen", "400 Oak Street", "Lexington KY 40507", "555-0199", "mira@oakbind.example"],
  });
  const titled = selectProposalParty({
    shopId: shop,
    clientText: "C-14",
    numbers: [],
    accounts: [oakbind({ name: "Oakbind Library, Inc,." })],
    contacts: [mira()],
    opps: [],
  });
  assert.equal(titled?.name, "Oakbind Library, Inc,.");
  assert.equal(titled?.lines[0], "Mira Chen");
  assert.equal(titled?.lines[1], "Library Director");
  assert.equal(titled?.lines.includes("555-0142"), true);
  assert.equal(titled?.lines.includes("555-0100"), false);
});

test("an opportunity link wins, and another shop never matches", () => {
  const other: PartyAccount = { ...oakbind(), id: "other", shopId: "shop-b", name: "Oakbind Library" };
  const pine: PartyAccount = { ...oakbind(), id: "pine", name: "Pine Hall", clientRef: "" };
  const linked = selectProposalParty({
    shopId: shop,
    clientText: "Pine Hall",
    numbers: ["2026-00120"],
    accounts: [oakbind(), pine, other],
    contacts: [mira(), mira({ id: "ada", accountId: "oak", name: "Ada Ruiz", title: "", sortOrder: 0, phone: "", email: "" })],
    opps: [{ accountId: "oak", shopId: shop, contactId: "mira", jobNumber: "2026-00120" }, { accountId: "other", shopId: "shop-b", contactId: null, jobNumber: "2026-00120" }],
  });
  assert.equal(linked?.name, "Oakbind Library");
  assert.equal(linked?.lines[0], "Mira Chen");
  assert.equal(
    selectProposalParty({
      shopId: shop,
      clientText: "Oakbind Library",
      numbers: [],
      accounts: [other],
      contacts: [],
      opps: [],
    }),
    null,
  );
  assert.equal(
    selectProposalParty({
      shopId: shop,
      clientText: "Oakbind Library",
      numbers: ["2026-00120"],
      accounts: [oakbind(), pine],
      contacts: [],
      opps: [
        { accountId: "oak", shopId: shop, contactId: null, jobNumber: "2026-00120" },
        { accountId: "pine", shopId: shop, contactId: null, jobNumber: "2026-00120" },
      ],
    }),
    null,
  );
  assert.equal(
    selectProposalParty({
      shopId: shop,
      clientText: "Someone else",
      numbers: [],
      accounts: [oakbind()],
      contacts: [],
      opps: [],
    }),
    null,
  );
  const stored = selectProposalParty({
    shopId: shop,
    clientText: "Someone else",
    accountId: oakbind().id,
    numbers: [],
    accounts: [oakbind(), pine],
    contacts: [],
    opps: [],
  });
  assert.equal(stored?.name, "Oakbind Library");
  assert.equal(
    selectProposalParty({
      shopId: shop,
      clientText: "Oakbind Library",
      accountId: "missing",
      numbers: [],
      accounts: [oakbind()],
      contacts: [],
      opps: [],
    }),
    null,
  );
});

test("the party query is bound to the caller's shop", async () => {
  assert.match(PROPOSAL_PARTY_SQL, /a\.shop_id = \$1/);
  assert.match(PROPOSAL_PARTY_SQL, /c\.shop_id = a\.shop_id/);
  assert.match(PROPOSAL_PARTY_SQL, /o\.shop_id = a\.shop_id/);
  let params: unknown[] | undefined;
  const none = await loadProposalParty(
    async (_text, bound) => {
      params = bound;
      return [];
    },
    { shopId: "shop-a", clientText: "Oakbind Library", numbers: ["2026-00120", ""] },
  );
  assert.equal(none, null);
  assert.equal(params?.[0], "shop-a");
  assert.deepEqual(params?.[1], ["2026-00120"]);
  const leaked = await loadProposalParty(
    async <T,>() =>
      [
      {
        id: "other",
        shop_id: "shop-b",
        name: "Oakbind Library",
        client_ref: "",
        phone: "555-0100",
        address: "Secret",
        contact_id: null,
        contact_name: null,
        title: null,
        email: null,
        contact_phone: null,
        mobile: null,
        sort_order: null,
        opp_id: null,
        opp_contact_id: null,
        job_number: null,
      },
    ] as T[],
    { shopId: "shop-a", clientText: "Oakbind Library", numbers: [] },
  );
  assert.equal(leaked, null);
  assert.equal(await loadProposalParty(async () => [], { shopId: " ", clientText: "Oakbind", numbers: ["1"] }), null);
});

test("prepared for shows the customer fields it has and skips the rest", () => {
  assert.deepEqual(
    preparedForRows({
      company: "Oakbind Library",
      contactName: "Mira Chen",
      title: "",
      address: ["400 Oak Street", " ", "Lexington KY 40507"],
      phone: "555-0142",
      email: "mira@oakbind.example",
    }),
    ["Mira Chen", "Oakbind Library", "400 Oak Street", "Lexington KY 40507", "555-0142", "mira@oakbind.example"],
  );
  assert.deepEqual(preparedForRows({ fallback: "55555555" }), ["55555555"]);
  assert.deepEqual(preparedForRows({ company: "Oakbind", contactName: "Oakbind", phone: "" }), ["Oakbind"]);
});

test("a scaled preview converts visual boxes back to layout pixels", () => {
  assert.equal(previewLayoutScale(816, 816), 1);
  assert.equal(previewLayoutScale(815.2, 816), 1);
  assert.equal(previewLayoutScale(0, 816), 1);
  const phone = previewLayoutScale(358, 816);
  assert.ok(Math.abs(phone - 358 / 816) < 1e-9);
  assert.equal(unscaledPreviewPx(120, 1), 120);
  assert.equal(unscaledPreviewPx(120, phone), 120 / phone);
  assert.equal(unscaledPreviewPx(Number.NaN, phone), Number.NaN);
});

test("spare room on a sheet drops the signature block toward the footer", () => {
  assert.equal(signatureDropPx({ pageH: 900, signTop: 400, signBottom: 520, sliceBottom: 536 }), 900 - 520 - 12);
  assert.equal(signatureDropPx({ pageH: 900, signTop: 400, signBottom: 520, sliceBottom: 880 }), 0);
  assert.equal(signatureDropPx({ pageH: 900, signTop: 760, signBottom: 880, sliceBottom: 890 }), 0);
  assert.equal(signatureDropPx({ pageH: 900, signTop: 920, signBottom: 1040, sliceBottom: 1040 }), 0);
  assert.equal(signatureDropPx({ pageH: 0, signTop: 0, signBottom: 40, sliceBottom: 40 }), 0);
});

test("the acceptance block anchors at the bottom of the last page", () => {
  const pageH = 900;
  const signBottom = 440;
  const drop = signatureDropPx({ pageH, signTop: 0, signBottom, sliceBottom: signBottom });
  assert.equal(drop, pageH - signBottom - SIGNATURE_KEEP_ABOVE_PX);
  assert.equal(signBottom + drop, pageH - SIGNATURE_KEEP_ABOVE_PX);
  assert.equal(signatureDropPx({ pageH, signTop: 20, signBottom: pageH - 10, sliceBottom: pageH - 4 }), 0);
  const doc = readFileSync(join(import.meta.dirname, "..", "components", "proposal-doc.tsx"), "utf8");
  const block = doc.slice(doc.indexOf('className="pp-accept"'), doc.indexOf("<AttachmentAppendix"));
  assert.ok(block.indexOf('className="pp-sign"') < block.indexOf('className="pp-terms"'));
  const guides = readFileSync(join(import.meta.dirname, "..", "components", "proposal-page-guides.tsx"), "utf8");
  const seat = guides.slice(guides.indexOf("function seatSignature"), guides.indexOf("export function previewBreaks"));
  assert.match(seat, /querySelector<HTMLElement>\("\.pp-accept"\)/);
  assert.match(seat, /marginTop/);
});

test("the proposal header is a short top-aligned band and each sheet owns its slice", () => {
  const doc = readFileSync(join(import.meta.dirname, "..", "components", "proposal-doc.tsx"), "utf8");
  const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
  const guides = readFileSync(join(import.meta.dirname, "..", "components", "proposal-page-guides.tsx"), "utf8");
  const rev = readFileSync(join(import.meta.dirname, "revisions.ts"), "utf8");
  assert.equal((doc.match(/<p className="pp-doctype">Proposal<\/p>/g) ?? []).length, 1);
  assert.doesNotMatch(doc, /quotation/i);
  assert.doesNotMatch(doc, /Estimate #/);
  assert.doesNotMatch(doc, /pp-initials|pp-company-tag|pp-company|width=\{LOGO/);
  assert.match(doc, /letterheadIdentity/);
  assert.match(doc, /data-runfoot=/);
  assert.match(doc, /@page \{ size: letter; margin: 0; \}/);
  assert.match(css, /max-height:\s*68px/);
  assert.match(css, /object-fit:\s*contain/);
  assert.match(css, /object-position:\s*left top/);
  assert.match(css, /max-width:\s*min\(3\.3in,\s*100%\)/);
  assert.match(css, /padding:\s*0\.32in 0\.6in 0\.6in/);
  assert.match(css, /\.pp-letterhead \{[^}]*align-items:\s*flex-start/s);
  assert.match(css, /\.pp-brand \{[^}]*flex-direction:\s*column/s);
  assert.match(css, /\.pp-sheets \{[^}]*gap:\s*28px/s);
  assert.match(css, /\.pp-measure,\s*\.pp-work \{ display: none !important; \}/);
  assert.match(css, /\.pp-sheet:last-child \{[^}]*break-after:\s*auto/s);
  assert.match(guides, /pageSlices/);
  assert.match(guides, /contentEnd/);
  assert.match(guides, /topIn:\s*0\.32/);
  assert.match(guides, /packMeasuredChunks/);
  assert.match(guides, /proposal-accred-footer"\)\.forEach\(\(node\) => node\.remove\(\)\)/);
  assert.match(guides, /data-testid="proposal-sheet"/);
  assert.match(guides, /signatureDropPx/);
  assert.match(guides, /seatSignature/);
  assert.match(guides, /previewLayoutScale/);
  assert.match(guides, /unscaledPreviewPx/);
  assert.match(guides, /pp-work-clip/);
  assert.match(css, /\.pp-work-clip \{[^}]*width:\s*0;/s);
  assert.match(doc, /className="pp-accept"/);
  assert.match(doc, /Terms &amp; conditions/);
  assert.match(css, /\.pp-accept \{[^}]*break-inside:\s*avoid/s);
  assert.match(guides, /classList\.contains\("pp-accept"\)/);
  assert.match(guides, /querySelector<HTMLElement>\("\.pp-accept"\)/);
  assert.doesNotMatch(css, /52px !important/);
  assert.doesNotMatch(css, /64px !important/);
  const snap = rev.slice(rev.indexOf("type Snapshot = {"), rev.indexOf("/** Revision numbers"));
  assert.doesNotMatch(snap, /phone|address|email|client/);
});

function cssBlock(css: string, at: number): string {
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(at, i + 1);
    }
  }
  return "";
}

test("a narrow screen scales the letter preview and print rules stay letter size", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
  const screenAt = css.indexOf("@media screen and (max-width: calc(8.5in + 2rem))");
  const printAt = css.indexOf("@media print {");
  assert.ok(screenAt > 0 && printAt > screenAt);
  const screen = cssBlock(css, screenAt);
  const print = cssBlock(css, printAt);
  assert.match(css, /\.pp-sheet \{[^}]*width:\s*8\.5in;[^}]*height:\s*11in;/s);
  assert.match(screen, /\.proposal-toolbar \{[^}]*position:\s*sticky;/s);
  assert.match(screen, /--pp-fit:\s*min\(1,\s*tan\(atan2\(100cqi,\s*8\.5in\)\)\)/);
  assert.match(screen, /transform:\s*scale\(var\(--pp-fit\)\)/);
  assert.match(screen, /transform-origin:\s*top left/);
  assert.doesNotMatch(screen, /overflow-x:\s*auto|overflow:\s*auto|overflow-y:\s*auto/);
  assert.doesNotMatch(print, /--pp-fit|tan\(atan2|position:\s*sticky/);
  assert.match(print, /@page \{\s*size:\s*letter;\s*margin:\s*0;\s*\}/);
  assert.match(print, /\.pp-sheet \{[^}]*overflow:\s*hidden;/s);
  assert.match(print, /\.proposal-page \{[^}]*max-width:\s*none;/s);
});

function office(partial: Partial<ProposalOfficePick> & Pick<ProposalOfficePick, "id" | "name">): ProposalOfficePick {
  return {
    showOnEstimate: false,
    active: true,
    sortOrder: partial.id,
    ...partial,
  };
}

test("the main office leads, checked offices follow, and five is the cap", () => {
  assert.equal(PROPOSAL_HEADER_OFFICE_CAP, 5);
  const warren = office({
    id: 1,
    name: "Warren",
    address1: "100 Example Way, Suite 200",
    city: "Springfield",
    region: "IL",
    postalCode: "62701",
    country: "USA",
    phone: "555-0100",
    showOnEstimate: false,
    sortOrder: 0,
    isMain: true,
  });
  const checked = [2, 3, 4, 5, 6, 7].map((id) =>
    office({
      id,
      name: `Branch ${id}`,
      address1: `${id} Main`,
      city: "Lexington",
      phone: `555-010${id}`,
      showOnEstimate: true,
      sortOrder: id,
    }),
  );
  const lone = proposalHeaderOffices([warren], 1);
  assert.deepEqual(lone.map((row) => row.id), [1]);
  assert.deepEqual(lone[0]?.lines, ["100 Example Way, Suite 200", "Springfield IL 62701", "555-0100"]);
  const alsoChecked = proposalHeaderOffices([{ ...warren, showOnEstimate: true }], 1);
  assert.deepEqual(alsoChecked.map((row) => row.id), [1]);
  const shown = proposalHeaderOffices([warren, ...checked.slice(0, 2), office({ id: 9, name: "Quiet", showOnEstimate: false })], 1);
  assert.deepEqual(shown.map((row) => row.id), [1, 2, 3]);
  assert.equal(shown[0]?.name, "Warren");
  assert.deepEqual(shown[0]?.lines, ["100 Example Way, Suite 200", "Springfield IL 62701", "555-0100"]);
  assert.deepEqual(proposalOfficeLines(warren), ["100 Example Way, Suite 200", "Springfield IL 62701", "555-0100"]);
  const capped = proposalHeaderOffices([warren, ...checked], 1);
  assert.equal(capped.length, 5);
  assert.deepEqual(capped.map((row) => row.id), [1, 2, 3, 4, 5]);
  const noOffice = proposalHeaderOffices(checked, null);
  assert.equal(noOffice.length, 5);
  assert.deepEqual(noOffice.map((row) => row.id), [2, 3, 4, 5, 6]);
  const archived = proposalHeaderOffices(
    [warren, office({ id: 8, name: "Closed", showOnEstimate: true, active: false, sortOrder: 1 })],
    1,
  );
  assert.deepEqual(archived.map((row) => row.id), [1]);
  const archivedWithLive = proposalHeaderOffices(
    [
      { ...warren, active: false, isMain: false },
      office({ id: 8, name: "Closed", showOnEstimate: true, active: false, sortOrder: 1 }),
      checked[0]!,
    ],
    1,
  );
  assert.deepEqual(archivedWithLive.map((row) => row.id), [2, 1]);
});

test("a flagged main office stays first and other offices keep their order", () => {
  const warren = office({
    id: 1,
    name: "Warren",
    isMain: true,
    sortOrder: 5,
    showOnEstimate: false,
    address1: "100 Example Way, Suite 200",
    city: "Springfield",
    region: "IL",
    postalCode: "62701",
  });
  const louisville = office({ id: 2, name: "Louisville", showOnEstimate: true, sortOrder: 1, address1: "400 Sample Road" });
  const lexington = office({ id: 3, name: "Lexington", showOnEstimate: true, sortOrder: 2 });
  const shown = proposalHeaderOffices([louisville, warren, lexington], 2);
  assert.deepEqual(shown.map((row) => row.id), [1, 2, 3]);
  const unflagged = proposalHeaderOffices(
    [
      office({ id: 1, name: "Warren", sortOrder: 0, showOnEstimate: false }),
      office({ id: 2, name: "Louisville", sortOrder: 1, showOnEstimate: true }),
      office({ id: 3, name: "Lexington", sortOrder: 2, showOnEstimate: true }),
    ],
    2,
  );
  assert.deepEqual(unflagged.map((row) => row.id), [1, 2, 3]);
  const branchOnly = proposalHeaderOffices(
    [
      office({ id: 1, name: "Warren", isMain: true, sortOrder: 0 }),
      office({ id: 2, name: "Louisville", sortOrder: 1 }),
    ],
    2,
  );
  assert.deepEqual(branchOnly.map((row) => row.id), [1]);
  const many = [2, 3, 4, 5, 6, 7].map((id) => office({ id, name: `B${id}`, showOnEstimate: true, sortOrder: id }));
  const lateMain = office({ id: 10, name: "Main", isMain: true, sortOrder: 99, showOnEstimate: false });
  const capped = proposalHeaderOffices([lateMain, ...many], 2);
  assert.equal(capped.length, 5);
  assert.equal(capped[0]?.id, 10);
  assert.deepEqual(capped.slice(1).map((row) => row.id), [2, 3, 4, 5]);
});

test("header offices come from the shop's current rows and skip another shop", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  await db.exec(`
    create table office_locations (
      id int primary key,
      shop_id text not null,
      name text not null,
      address_line1 text not null default '',
      address_line2 text not null default '',
      city text not null default '',
      region text not null default '',
      postal_code text not null default '',
      country text not null default '',
      phone text not null default '',
      active boolean not null default true,
      sort_order int not null default 0,
      show_on_estimate boolean not null default false
    );
    create table field_jobs (
      id serial primary key,
      shop_id text,
      number text,
      source_ref text not null default '',
      source_project_id int,
      office_id int
    );
    insert into office_locations (id, shop_id, name, address_line1, city, phone, sort_order, show_on_estimate) values
      (1, 'harbor', 'Warren', '100 Example Way, Suite 200', 'Springfield', '555-0100', 0, false),
      (2, 'harbor', 'Lexington', '10 Main', 'Lexington', '555-0199', 1, true),
      (3, 'harbor', 'Spare', '3 Side', 'Louisville', '555-0133', 2, true),
      (4, 'lex', 'Denver', '9 Peak', 'Denver', '555-0144', 0, false),
      (5, 'lex', 'Boulder', '2 Hill', 'Boulder', '555-0155', 1, true);
    insert into field_jobs (shop_id, number, source_project_id, office_id) values
      ('harbor', '2026-00128', 28, 1),
      ('lex', '2026-00128', 28, 4);
  `);
  const harbor = await loadProposalHeaderOffices(q, "harbor", 28, "2026-00128");
  assert.deepEqual(harbor.map((row) => row.name), ["Warren", "Lexington", "Spare"]);
  const lex = await loadProposalHeaderOffices(q, "lex", 28, "2026-00128");
  assert.deepEqual(lex.map((row) => row.name), ["Denver", "Boulder"]);
  const checkedOnly = await loadProposalHeaderOffices(q, "harbor", 99, "missing");
  assert.deepEqual(checkedOnly.map((row) => row.name), ["Warren", "Lexington", "Spare"]);
  const nobody = await loadProposalHeaderOffices(q, "nobody", 1, "x");
  assert.deepEqual(nobody, []);
  await db.exec(`alter table office_locations add column is_main boolean not null default false`);
  await db.exec(`update office_locations set is_main = true where id = 3`);
  const flagged = await loadProposalHeaderOffices(q, "harbor", 28, "2026-00128");
  assert.deepEqual(flagged.map((row) => row.name), ["Spare", "Warren", "Lexington"]);
  await db.close();
});

test("revision snapshots are not rewritten when the header reads current offices", () => {
  const rev = readFileSync(join(import.meta.dirname, "revisions.ts"), "utf8");
  const built = rev.slice(rev.indexOf("function snapshotOf"), rev.indexOf("export const listRevisions"));
  assert.doesNotMatch(built, /headerOffices|show_on_estimate|office_locations/);
  const company = readFileSync(join(import.meta.dirname, "proposal-company.ts"), "utf8");
  assert.match(company, /authMiddleware/);
  assert.match(company, /loadProposalHeaderOffices/);
  assert.doesNotMatch(company, /estimate_revisions/);
  const print = readFileSync(join(import.meta.dirname, "..", "routes", "print.$ref.tsx"), "utf8");
  assert.match(print, /headerOffices=\{companyQ\.data\?\.headerOffices/);
  assert.match(print, /getProposalCompany\(\{ data: \{ ref \} \}\)/);
  const doc = readFileSync(join(import.meta.dirname, "..", "components", "proposal-doc.tsx"), "utf8");
  assert.match(doc, /data-testid="proposal-header-offices"/);
  assert.match(doc, /data-testid="proposal-header-badge"/);
  assert.match(doc, /pp-brand-offices/);
  assert.match(doc, /offices\.length > 0 \? \(/);
  assert.match(doc, /: identity\.lines\.length > 0 \?/);
  const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
  assert.match(css, /\.pp-letterhead \{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(css, /\.pp-offices \{[^}]*min-width:\s*0/s);
  assert.match(css, /\.pp-offices \{[^}]*flex-wrap:\s*wrap/s);
  assert.match(css, /\.pp-brand-offices \{[^}]*flex-wrap:\s*wrap/s);
  assert.match(css, /\.pp-office \{[^}]*width:\s*max-content/s);
  assert.match(css, /\.pp-docmark \{[^}]*flex:\s*0 0 auto/s);
});

test("accreditation marks have no frame in the preview or the print css", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
  const screen = css.slice(css.indexOf("img.proposal-accred-logo {"), css.indexOf("}", css.indexOf("img.proposal-accred-logo {")));
  assert.match(screen, /border:\s*0/);
  assert.match(screen, /outline:\s*0/);
  assert.match(screen, /box-shadow:\s*none/);
  assert.match(screen, /background:\s*transparent/);
  assert.match(screen, /padding:\s*0/);
  const print = css.slice(css.indexOf("@media print {"));
  assert.match(print, /img\.proposal-accred-logo \{[^}]*border:\s*0 !important/s);
  assert.match(print, /img\.proposal-accred-logo \{[^}]*outline:\s*0 !important/s);
  assert.match(print, /img\.proposal-accred-logo \{[^}]*box-shadow:\s*none !important/s);
  assert.match(print, /img\.proposal-accred-logo \{[^}]*background:\s*transparent !important/s);
  assert.match(print, /img\.proposal-accred-logo \{[^}]*padding:\s*0 !important/s);
  const doc = readFileSync(join(import.meta.dirname, "..", "components", "proposal-doc.tsx"), "utf8");
  assert.match(doc, /border: 0/);
  assert.match(doc, /background: "transparent"/);
  assert.match(doc, /boxShadow: "none"/);
});
