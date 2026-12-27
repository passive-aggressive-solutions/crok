import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { descriptionAfterNameEdit, listItemDescriptionNote, withListItemName } from "./tab-item-description.ts";

describe("description follows a Name edit", () => {
  it("updates a description that still matches the previous Name", () => {
    assert.equal(descriptionAfterNameEdit("Journeyman", "Journeyman", "Lead journeyman"), "Lead journeyman");
    let name = "Journeyman";
    let description = "Journeyman";
    const first = "Journeyman lead";
    description = descriptionAfterNameEdit(name, description, first);
    name = first;
    assert.equal(description, "Journeyman lead");
    description = descriptionAfterNameEdit(name, description, "Lead electrician");
    assert.equal(description, "Lead electrician");
  });

  it("fills an empty description from the new Name", () => {
    assert.equal(descriptionAfterNameEdit("", "", "Apprentice"), "Apprentice");
    assert.equal(descriptionAfterNameEdit("Apprentice", "", "Foreman"), "Foreman");
    assert.equal(descriptionAfterNameEdit("Apprentice", "   ", "Foreman"), "Foreman");
  });

  it("leaves a custom description untouched", () => {
    const custom = "Straight time in the field";
    assert.equal(descriptionAfterNameEdit("Journeyman", custom, "Lead journeyman"), custom);
    assert.equal(descriptionAfterNameEdit("Lead journeyman", custom, "General foreman"), custom);
    assert.equal(descriptionAfterNameEdit("Journeyman", "journeyman", "Foreman"), "journeyman");
  });

  it("keeps the rest of the item when Name changes", () => {
    const followed = withListItemName(
      { id: 4, code: "LAB-001", name: "Journeyman", description: "Journeyman", uom: "hr", unitCost: "85" },
      "Lead journeyman",
    );
    assert.deepEqual(followed, {
      id: 4,
      code: "LAB-001",
      name: "Lead journeyman",
      description: "Lead journeyman",
      uom: "hr",
      unitCost: "85",
    });
    const custom = withListItemName(
      { id: 4, name: "Journeyman", description: "Straight time in the field", uom: "hr" },
      "Foreman",
    );
    assert.equal(custom.name, "Foreman");
    assert.equal(custom.description, "Straight time in the field");
    assert.equal(custom.uom, "hr");
    assert.equal(custom.id, 4);
  });
});

describe("Lists row description", () => {
  it("shows a description that differs from the name", () => {
    assert.equal(listItemDescriptionNote("Journeyman", "Straight time in the field"), "Straight time in the field");
    assert.equal(listItemDescriptionNote("Journeyman", "  Straight time in the field  "), "Straight time in the field");
  });

  it("hides a blank description and one that repeats the name", () => {
    assert.equal(listItemDescriptionNote("Journeyman", ""), "");
    assert.equal(listItemDescriptionNote("Journeyman", "   "), "");
    assert.equal(listItemDescriptionNote("Journeyman", "Journeyman"), "");
    assert.equal(listItemDescriptionNote("Journeyman", "  Journeyman  "), "");
  });

  it("the Lists page follows Name in the form and shows a different Description in both densities", () => {
    const lists = readFileSync(join(import.meta.dirname, "../routes/lists.tsx"), "utf8");
    assert.match(lists, /withListItemName\(current, nextName\)/);
    const start = lists.indexOf("items.map((row)");
    const end = lists.indexOf("</ul>", start);
    assert.ok(start > 0 && end > start);
    const rows = lists.slice(start, end);
    assert.match(rows, /listItemDescriptionNote\(row\.name, row\.description\)/);
    assert.match(rows, /descriptionNote/);
    assert.match(rows, /density === "condensed"/);
    assert.doesNotMatch(rows, /density === "full" \?/);
    assert.doesNotMatch(lists, /\bBOSS\b/);
  });
});
