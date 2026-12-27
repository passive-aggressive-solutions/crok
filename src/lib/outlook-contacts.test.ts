import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseOutlookPeople } from "./outlook-people.ts";
import { isPersonalHeader, parseOutlookContacts, workContactOnly, workLine } from "./outlook-contacts.ts";

const HOME = "9 Home Lane";
const OTHER = "4 Other Road";
const HOME_PHONE = "555-0148";

const CSV = [
  "First Name,Last Name,Title,E-mail Address,Business Phone,Mobile Phone,Job Title,Department,Company,Business Street,Business City,Business State,Business Postal Code,Business Country/Region,Home Street,Home City,Home State,Home Postal Code,Home Country/Region,Home Phone,Other Street,Other City,Other State,Other Postal Code,Other Country",
  `Riley,Quinn,Mr,Riley@Example.test,555-0100,555-0199,Estimator,Field,Sample Electric,100 Work Plaza,Louisville,KY,40202,USA,${HOME},Shelbyville,KY,40299,USA,${HOME_PHONE},${OTHER},Shelbyville,KY,40201,USA`,
  `Jordan,Blake,,jordan@example.test,555-0110,,Lead,Office,Sample Electric,100 Homewood Plaza,Louisville,KY,40202,USA,${HOME},Shelbyville,KY,40299,USA,${HOME_PHONE},${OTHER},Shelbyville,KY,40201,USA`,
].join("\n");

const OWA = [
  "First Name,Last Name,E-mail Address,Business Phone,Job Title,Department,Company,Business Street,Business City,Business State,Business Postal Code,Business Country,Home Street,Other Street",
  `Casey,Ortiz,casey@example.test,555-0120,Buyer,Office,Sample Electric,200 Work Plaza,Louisville,KY,40202,USA,${HOME},${OTHER}`,
].join("\n");

const VCARD = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Quinn;Riley;;;",
  "FN:Riley Quinn",
  "ORG:Sample Electric;Field",
  "TITLE:Estimator",
  "EMAIL;TYPE=INTERNET:riley@example.test",
  "TEL;TYPE=WORK,VOICE:555-0100",
  "TEL;TYPE=CELL:555-0199",
  `TEL;TYPE=HOME:555-0148`,
  "ADR;TYPE=WORK:;;100 Work Plaza;Louisville;KY;40202;USA",
  `ADR;TYPE=HOME:;;${HOME};Shelbyville;KY;40299;USA`,
  `ADR;TYPE=OTHER:;;${OTHER};Shelbyville;KY;40201;USA`,
  "ADR:;;9 Untyped Road;Shelbyville;KY;40200;USA",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:2.1",
  "N:Blake;Jordan;;;",
  "FN:Jordan Blake",
  "TEL;CELL:555-0130",
  `ADR;HOME:;;${HOME};Shelbyville;KY;40299;USA`,
  "END:VCARD",
].join("\n");

const FOLDED = [
  "BEGIN:VCARD",
  "VERSION:4.0",
  "FN:Avery Chen",
  "EMAIL:avery@example.test",
  "ADR;TYPE=work:;;100 Work",
  "  Plaza;Louisville;KY;40202;USA",
  `ADR;TYPE=home:;;${HOME};Shelbyville;KY;40299;USA`,
  "END:VCARD",
].join("\n");

function absent(value: unknown) {
  const blob = JSON.stringify(value);
  assert.equal(blob.includes(HOME), false);
  assert.equal(blob.includes(OTHER), false);
  assert.equal(blob.includes(HOME_PHONE), false);
  assert.equal(blob.includes("9 Untyped Road"), false);
}

describe("Outlook contact parser", () => {
  it("drops home and other columns from a desktop CSV before anything else sees them", () => {
    const parsed = parseOutlookContacts(CSV);
    assert.equal(parsed.source, "outlook_csv");
    absent(parsed);
    const riley = parsed.people[0];
    assert.equal(riley?.name, "Riley Quinn");
    assert.equal(riley?.email, "riley@example.test");
    assert.equal(riley?.phone, "555-0100, 555-0199");
    assert.equal(riley?.title, "Estimator");
    assert.equal(riley?.department, "Field");
    assert.equal(riley?.company, "Sample Electric");
    assert.equal(riley?.street, "100 Work Plaza");
    assert.equal(riley?.city, "Louisville");
    assert.equal(riley?.state, "KY");
    assert.equal(riley?.postal, "40202");
    assert.equal(riley?.country, "USA");
    assert.equal(workLine(riley!), "100 Work Plaza, Louisville, KY, 40202, USA");
    const jordan = parsed.people[1];
    assert.equal(jordan?.street, "100 Homewood Plaza");
    assert.equal(parsed.people.length, 2);
  });

  it("maps an Outlook on the web header row the same way", () => {
    const parsed = parseOutlookContacts(OWA);
    absent(parsed);
    assert.equal(parsed.people[0]?.name, "Casey Ortiz");
    assert.equal(parsed.people[0]?.street, "200 Work Plaza");
    assert.equal(parsed.people[0]?.country, "USA");
    assert.equal(parsed.people[0]?.title, "Buyer");
  });

  it("drops home, other, and untyped vCard addresses", () => {
    const parsed = parseOutlookContacts(VCARD);
    absent(parsed);
    assert.equal(parsed.source, "vcard");
    assert.equal(parsed.people[0]?.name, "Riley Quinn");
    assert.equal(parsed.people[0]?.street, "100 Work Plaza");
    assert.equal(parsed.people[0]?.phone, "555-0100, 555-0199");
    assert.equal(parsed.people[0]?.department, "Field");
    assert.equal(parsed.people[0]?.company, "Sample Electric");
    assert.equal(parsed.people[1]?.name, "Jordan Blake");
    assert.equal(parsed.people[1]?.street, "");
    assert.equal(parsed.people[1]?.phone, "555-0130");
  });

  it("unfolds a work address and still drops a folded home address", () => {
    const parsed = parseOutlookContacts(FOLDED);
    absent(parsed);
    assert.equal(parsed.people[0]?.street, "100 Work Plaza");
    assert.equal(parsed.people[0]?.city, "Louisville");
  });

  it("keeps a mailing-list paste as name and email", () => {
    const text = "Riley Quinn <riley@example.test>; Jordan Blake <jordan@example.test>";
    const parsed = parseOutlookContacts(text);
    const legacy = parseOutlookPeople({ text });
    assert.equal(parsed.source, "paste");
    assert.deepEqual(
      parsed.people.map((person) => ({ name: person.name, email: person.email })),
      legacy.map((person) => ({ name: person.name, email: person.email })),
    );
    assert.equal(parsed.people[0]?.street, "");
    assert.equal(parsed.people[0]?.phone, "");
  });

  it("treats a home or other header as personal and drops extra keys", () => {
    assert.equal(isPersonalHeader("Home Street"), true);
    assert.equal(isPersonalHeader("Other Postal Code"), true);
    assert.equal(isPersonalHeader("Business Street"), false);
    assert.equal(isPersonalHeader("Homewood"), false);
    const clean = workContactOnly({
      name: "Riley Quinn",
      street: "100 Work Plaza",
      ...({ homeStreet: HOME, home: HOME_PHONE } as Record<string, string>),
    });
    absent(clean);
    assert.equal(clean.street, "100 Work Plaza");
  });

  it("the import screen and the record call the address a work address", () => {
    const root = join(import.meta.dirname, "..", "..");
    const record = readFileSync(join(root, "src/components/employee-record.tsx"), "utf8");
    const screen = readFileSync(join(root, "src/components/people-import.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/outlook-people-import.ts"), "utf8");
    assert.match(record, /Work address/);
    assert.match(record, /Personal addresses are not stored/);
    assert.match(screen, /Personal addresses are not stored/);
    assert.match(screen, /MajorStepUp/);
    assert.match(screen, /people\.outlook/);
    assert.doesNotMatch(screen, /overflow-(?:auto|y-auto|x-auto)/);
    assert.match(server, /authMiddleware/);
    assert.match(server, /requireCleanUpload\(/);
    assert.match(server, /commitMajorStep\(/);
    assert.match(server, /people\.outlook-undo/);
    assert.doesNotMatch(server, /console\.(?:log|info|debug)/);
  });
});
