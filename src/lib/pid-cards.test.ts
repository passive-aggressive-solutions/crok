import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  PID_CARDS,
  cardBodyId,
  cardIsOpen,
  normalizeCollapsed,
  parseCollapsedCards,
  persistCollapsedCards,
  pidCardStorageKey,
  toggleCollapsedCard,
  type PidCardId,
} from "./pid-cards.ts";

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? (data.get(key) as string) : null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

describe("company output card roll-up", () => {
  it("starts expanded for every card", () => {
    assert.deepEqual(parseCollapsedCards(null), []);
    assert.deepEqual(parseCollapsedCards(undefined), []);
    assert.deepEqual(parseCollapsedCards(""), []);
    for (const id of PID_CARDS) {
      assert.equal(cardIsOpen([], id), true, id);
      assert.equal(cardBodyId(id), `pid-card-body-${id}`);
    }
  });

  it("toggles one card and leaves the others open", () => {
    const closed = toggleCollapsedCard([], "tuning");
    assert.deepEqual(closed, ["tuning"]);
    assert.equal(cardIsOpen(closed, "tuning"), false);
    assert.equal(cardIsOpen(closed, "whatif"), true);
    assert.equal(cardIsOpen(closed, "status"), true);
    assert.deepEqual(toggleCollapsedCard(closed, "tuning"), []);
    const both = toggleCollapsedCard(toggleCollapsedCard([], "graph"), "changelog");
    assert.deepEqual(both, ["graph", "changelog"]);
  });

  it("drops unknown ids, duplicates, and junk", () => {
    assert.deepEqual(parseCollapsedCards("not json"), []);
    assert.deepEqual(parseCollapsedCards("{\"tuning\":true}"), []);
    assert.deepEqual(parseCollapsedCards("[1, null, \"tuning\"]"), ["tuning"]);
    assert.deepEqual(parseCollapsedCards("[\"nope\", \"whatif\", \"whatif\", \"status\"]"), ["status", "whatif"]);
    assert.deepEqual(normalizeCollapsed(["people-score", "people-score", "made-up"]), ["people-score"]);
  });

  it("remembers each user separately and clears the key when everything is open", () => {
    const store = memoryStore();
    const ada = "user-ada";
    const ben = "user-ben";
    assert.notEqual(pidCardStorageKey(ada), pidCardStorageKey(ben));
    assert.match(pidCardStorageKey(ada), /^crok\.pid-cockpit\.cards:user-ada$/);

    persistCollapsedCards(store, ada, ["tuning", "people-grid"]);
    persistCollapsedCards(store, ben, ["graph"]);
    assert.deepEqual(parseCollapsedCards(store.getItem(pidCardStorageKey(ada))), ["tuning", "people-grid"]);
    assert.deepEqual(parseCollapsedCards(store.getItem(pidCardStorageKey(ben))), ["graph"]);

    persistCollapsedCards(store, ada, toggleCollapsedCard(["tuning", "people-grid"], "tuning"));
    assert.deepEqual(parseCollapsedCards(store.getItem(pidCardStorageKey(ada))), ["people-grid"]);
    assert.deepEqual(parseCollapsedCards(store.getItem(pidCardStorageKey(ben))), ["graph"]);

    persistCollapsedCards(store, ben, []);
    assert.equal(store.getItem(pidCardStorageKey(ben)), null);
    assert.equal(store.data.has(pidCardStorageKey(ben)), false);
  });
});

describe("company output screen roll-up", () => {
  const ui = readFileSync(join(import.meta.dirname, "../components/pid-cockpit.tsx"), "utf8");

  it("uses a button chevron with aria-expanded on every card", () => {
    assert.match(ui, /from "lucide-react"/);
    assert.match(ui, /ChevronDown/);
    assert.match(ui, /type="button"/);
    assert.match(ui, /aria-expanded=\{open\}/);
    assert.match(ui, /aria-controls=\{cardBodyId\(id\)\}/);
    assert.match(ui, /data-testid=\{`pid-card-toggle-\$\{id\}`\}/);
    assert.match(ui, /-rotate-90/);
    for (const id of PID_CARDS) assert.match(ui, new RegExp(`id="${id}"`));
    assert.equal(ui.match(/function CardToggle/)?.length, 1);
  });

  it("packs cards to the start so a rolled-up card does not leave a gap", () => {
    assert.match(ui, /grid items-start gap-5 xl:grid-cols-\[1fr_22rem\]/);
    assert.match(ui, /grid min-w-0 content-start items-start gap-5/);
    assert.match(ui, /grid content-start items-start gap-4/);
    assert.match(ui, /grid content-start items-start gap-3/);
    assert.match(ui, /data-open=\{open \? "true" : "false"\}/);
    assert.match(ui, /\{open \? \(/);
    assert.match(ui, /open && openClassName/);
    assert.match(ui, /openClassName="flex max-h-\[calc\(100dvh-var\(--app-header,6rem\)-2rem\)\] flex-col overflow-hidden"/);
    assert.equal(ui.match(/openClassName=/g)?.length, 1);
  });

  it("remembers the choice per user and keeps the save bars", () => {
    assert.match(ui, /useCurrentUserState/);
    assert.match(ui, /pidCardStorageKey\(userId\)/);
    assert.match(ui, /readStored\(localStorage/);
    assert.match(ui, /persistCollapsedCards\(localStorage, userId, next\)/);
    assert.match(ui, /open \|\| dirty/);
    assert.match(ui, /scoreOpen \|\| scoreDirty/);
    assert.equal(ui.match(/<StickySaveBar/g)?.length, 2);
    assert.match(ui, /saveLabel="Save"/);
    assert.match(ui, /saveLabel="Save score"/);
  });

  it("covers the output tab and the people tab", () => {
    const ids: PidCardId[] = ["status", "graph", "drivers", "tuning", "whatif", "changelog", "people-note", "people-grid", "people-score"];
    assert.deepEqual([...PID_CARDS], ids);
    assert.match(ui, /Output vs target over time/);
    assert.match(ui, /What-if, next 48 hours/);
    assert.match(ui, /Drivers, biggest effect first/);
    assert.match(ui, /Change log/);
    assert.match(ui, /People scores/);
    assert.match(ui, /tab === "output" \? <OutputTab/);
    assert.match(ui, /<PeopleTab/);
  });
});
