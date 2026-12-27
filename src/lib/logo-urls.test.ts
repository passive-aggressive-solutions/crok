import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { imageEtag, imageResponse } from "./image-response.ts";
import { accredLogoUrl, resolveEstimateAccred } from "./accreditation-core.ts";
import {
  isRemovedLetterheadPath,
  letterheadChoiceAfterRemove,
  listLetterheadLogos,
  removeLetterheadLogo,
  setLetterheadDefault,
  type LogoDb,
  type StarterLogo,
} from "./letterhead-logos-core.ts";

const dir = import.meta.dirname;
const src = (f: string) => readFileSync(join(dir, f), "utf8");
const BASE64_IMAGE = /data:image\/[a-z+]+;base64|toString\(["']base64["']\)|data:\$\{/;

describe("no reply carries base64 image data", () => {
  it("letterhead and accreditation server code never builds base64 or data: URLs", () => {
    for (const f of ["logos.ts", "accreditation.ts", "accreditation-core.ts", "print-prefs.ts"]) {
      assert.doesNotMatch(src(f), BASE64_IMAGE, f);
    }
  });
  it("list queries do not even load the bytes", () => {
    const logos = src("logos.ts");
    const list = logos.slice(logos.indexOf("async function listFor"), logos.indexOf("export const listLogos"));
    assert.doesNotMatch(list, /\bdata\b/);
    const acc = src("accreditation.ts");
    const lib = acc.slice(acc.indexOf("async function loadLibrary"), acc.indexOf("export async function loadAccredLogoBytes"));
    assert.doesNotMatch(lib, /\bdata\b/);
  });
  it("letterhead list maps uploads to the authenticated route", () => {
    assert.match(src("logos.ts"), /\/api\/letterhead-logo\?id=\$\{id\}&v=/);
  });
  it("the library list does not load image bytes", () => {
    const core = src("letterhead-logos-core.ts");
    const list = core.slice(core.indexOf("export async function listLetterheadLogos"), core.indexOf("export async function setLetterheadDefault"));
    assert.match(list, /select id, name, content_type, public_path, storage_key, is_default/);
    assert.doesNotMatch(list, /\bdata\b/);
  });
  it("a resolved estimate reply serialises to URLs only", () => {
    const lib = [1, 2, 3].map((id) => ({ id, name: `L${id}`, src: accredLogoUrl(id, `k${id}`), sortOrder: id, isDefault: true }));
    const json = JSON.stringify(resolveEstimateAccred(lib, { placement: "footer" }, { logoIds: null, placement: null }));
    assert.doesNotMatch(json, /base64/);
    assert.ok(json.length < 2000, "reply stays tiny no matter how big the images are");
  });
  it("print page and proposal use the URL from the list", () => {
    const print = readFileSync(join(dir, "..", "routes", "print.$ref.tsx"), "utf8");
    assert.match(print, /logo\?\.src/);
    assert.doesNotMatch(print, /base64/);
  });
});

describe("letterhead logos Doug can remove", () => {
  it("seeds only BSC, and every logo can be removed after a confirm", () => {
    const logos = src("logos.ts");
    const starters = logos.slice(logos.indexOf("export const STARTER_LOGOS"), logos.indexOf("] as const"));
    assert.match(starters, /bsc\.jpg/);
    assert.match(starters, /name: "BSC"/);
    for (const gone of ["compass.jpg", "volt.jpg", "gear.jpg", "bridge.jpg", "trades.jpg", "circuit.jpg", "hardhat.jpg", "ibeam.jpg", "survey.jpg", "anvil.jpg"]) {
      assert.doesNotMatch(starters, new RegExp(gone.replace(".", "\\.")));
    }
    const remove = logos.slice(logos.indexOf("export const deleteLogo"), logos.indexOf("export async function loadLogoBytes"));
    assert.match(remove, /authMiddleware/);
    assert.match(remove, /assertCanEditEstimateSetup/);
    assert.doesNotMatch(remove, /Starter logos stay/);
    assert.doesNotMatch(remove, /public_path\) throw/);
    const screen = readFileSync(join(dir, "..", "routes", "print-options.tsx"), "utf8");
    assert.match(remove, /removeLetterheadLogo\(/);
    assert.match(screen, /aria-label=\{`Remove \$\{logo\.name\}`\}/);
    assert.match(screen, /window\.confirm\(`Remove \$\{logo\.name\} from the letterhead\?`\)/);
    assert.match(screen, /letterheadChoiceAfterRemove/);
    assert.match(screen, /letterhead-marks/);
    assert.match(screen, /letterhead-mark/);
    assert.doesNotMatch(screen, /Remove upload/);
    assert.doesNotMatch(screen, /!l\.seeded/);
  });
});

const STARTERS: readonly StarterLogo[] = [{ file: "bsc.jpg", name: "BSC" }];

describe("letterhead Remove stays removed", () => {
  let q: LogoDb["query"];
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table print_logos (
        id serial primary key,
        user_id text not null,
        name text not null,
        content_type text not null default 'image/jpeg',
        public_path text,
        storage_key text,
        data bytea,
        copied_from int,
        is_default boolean not null default false,
        created_at timestamptz not null default now()
      );
      create table print_prefs (
        user_id text primary key,
        print_logo_id int
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        print_logo_id int
      );
    `);
    q = async <T,>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  });

  const db = (): LogoDb => ({ query: q });
  const names = async (shopId: string) => (await listLetterheadLogos(db(), shopId, STARTERS)).map((row) => row.name);

  async function addUpload(shopId: string, name: string, contentType: string) {
    const rows = await q<{ id: number }>(
      `insert into print_logos (user_id, name, content_type, storage_key, is_default)
       values ($1, $2, $3, $4, false) returning id`,
      [shopId, name, contentType, `upload-${name}`],
    );
    return Number(rows[0].id);
  }

  it("seeds the starter once for an empty shop", async () => {
    const first = await listLetterheadLogos(db(), "shop-new", STARTERS);
    assert.deepEqual(first.map((row) => [row.name, row.public_path, row.is_default]), [["BSC", "/logos/bsc.jpg", true]]);
    const second = await listLetterheadLogos(db(), "shop-new", STARTERS);
    assert.deepEqual(second.map((row) => row.id), first.map((row) => row.id));
  });

  it("removes a jpeg upload and a png upload, and does not duplicate the starter", async () => {
    const shop = "shop-uploads";
    await listLetterheadLogos(db(), shop, STARTERS);
    const jpeg = await addUpload(shop, "North mark", "image/jpeg");
    const png = await addUpload(shop, "South mark", "image/png");
    const sameName = await addUpload(shop, "BSC", "image/jpeg");
    assert.deepEqual(await names(shop), ["BSC", "North mark", "South mark", "BSC"]);

    const afterJpeg = await removeLetterheadLogo(db(), shop, jpeg, STARTERS);
    assert.deepEqual(afterJpeg.rows.map((row) => row.name), ["BSC", "South mark", "BSC"]);
    assert.equal(afterJpeg.name, "North mark");
    const afterPng = await removeLetterheadLogo(db(), shop, png, STARTERS);
    assert.deepEqual(afterPng.rows.map((row) => row.name), ["BSC", "BSC"]);
    const afterSameName = await removeLetterheadLogo(db(), shop, sameName, STARTERS);
    assert.deepEqual(afterSameName.rows.map((row) => row.public_path), ["/logos/bsc.jpg"]);
    assert.deepEqual(await names(shop), ["BSC"]);
    const hidden = await q<{ n: number }>(
      `select count(*)::int as n from print_logos where user_id = $1 and public_path like '/logos/removed/%'`,
      [shop],
    );
    assert.equal(Number(hidden[0].n), 0);
  });

  it("keeps a removed starter gone, moves the default, and leaves an estimate's logo id alone", async () => {
    const shop = "shop-starter";
    const seeded = (await listLetterheadLogos(db(), shop, STARTERS))[0];
    assert.equal(seeded.is_default, true);
    const older = await addUpload(shop, "North mark", "image/png");
    const newer = await addUpload(shop, "South mark", "image/jpeg");
    await q(`insert into print_prefs (user_id, print_logo_id) values ($1, $2)`, [shop, seeded.id]);
    await q(`insert into projects (user_id, number, print_logo_id) values ($1, '000010-2026', $2)`, [shop, seeded.id]);

    const removed = await removeLetterheadLogo(db(), shop, seeded.id, STARTERS);
    assert.equal(removed.name, "BSC");
    assert.deepEqual(removed.rows.map((row) => [row.name, row.is_default]), [
      ["North mark", true],
      ["South mark", false],
    ]);
    assert.equal(Number(removed.rows[0].id), older);
    assert.equal(Number(removed.rows[1].id), newer);
    assert.deepEqual(await names(shop), ["North mark", "South mark"]);

    const prefs = await q<{ print_logo_id: number | null }>(`select print_logo_id from print_prefs where user_id = $1`, [shop]);
    assert.equal(Number(prefs[0].print_logo_id), older);
    const job = await q<{ print_logo_id: number }>(`select print_logo_id from projects where user_id = $1`, [shop]);
    assert.equal(Number(job[0].print_logo_id), seeded.id);

    const hidden = await q<{ public_path: string; is_default: boolean }>(
      `select public_path, is_default from print_logos where user_id = $1 and public_path like '/logos/removed/%'`,
      [shop],
    );
    assert.deepEqual(hidden.map((row) => [row.public_path, row.is_default]), [["/logos/removed/bsc.jpg", false]]);
    assert.equal(isRemovedLetterheadPath(hidden[0].public_path), true);

    const again = await setLetterheadDefault(db(), shop, newer);
    assert.equal(again, "South mark");
    const afterDefault = await listLetterheadLogos(db(), shop, STARTERS);
    assert.deepEqual(afterDefault.map((row) => [row.name, row.is_default]), [
      ["North mark", false],
      ["South mark", true],
    ]);
    await q(`insert into print_logos (user_id, name, content_type, storage_key, is_default) values ($1, 'Cedar mark', 'image/png', 'upload-cedar', false)`, [shop]);
    assert.deepEqual(await names(shop), ["North mark", "South mark", "Cedar mark"]);
  });

  it("clears the shop default when the only logo was the starter", async () => {
    const shop = "shop-only";
    const seeded = (await listLetterheadLogos(db(), shop, STARTERS))[0];
    await q(`insert into print_prefs (user_id, print_logo_id) values ($1, $2)`, [shop, seeded.id]);
    await q(`insert into projects (user_id, number, print_logo_id) values ($1, '000011-2026', $2)`, [shop, seeded.id]);
    const removed = await removeLetterheadLogo(db(), shop, seeded.id, STARTERS);
    assert.deepEqual(removed.rows, []);
    assert.deepEqual(await names(shop), []);
    const prefs = await q<{ print_logo_id: number | null }>(`select print_logo_id from print_prefs where user_id = $1`, [shop]);
    assert.equal(prefs[0].print_logo_id, null);
    const job = await q<{ print_logo_id: number }>(`select print_logo_id from projects where user_id = $1`, [shop]);
    assert.equal(Number(job[0].print_logo_id), seeded.id);
    await assert.rejects(removeLetterheadLogo(db(), shop, seeded.id, STARTERS), /Logo not found/);
  });

  it("leaves another logo's default and shop choice alone when the starter was neither", async () => {
    const shop = "shop-other-default";
    const seeded = (await listLetterheadLogos(db(), shop, STARTERS))[0];
    const chosen = await addUpload(shop, "North mark", "image/png");
    const marked = await addUpload(shop, "South mark", "image/jpeg");
    assert.equal(await setLetterheadDefault(db(), shop, marked), "South mark");
    await q(`insert into print_prefs (user_id, print_logo_id) values ($1, $2)`, [shop, chosen]);
    const removed = await removeLetterheadLogo(db(), shop, seeded.id, STARTERS);
    assert.deepEqual(removed.rows.map((row) => [row.id, row.is_default]), [
      [chosen, false],
      [marked, true],
    ]);
    const prefs = await q<{ print_logo_id: number }>(`select print_logo_id from print_prefs where user_id = $1`, [shop]);
    assert.equal(Number(prefs[0].print_logo_id), chosen);
    const hidden = await q<{ id: number }>(
      `select id from print_logos where user_id = $1 and public_path like '/logos/removed/%'`,
      [shop],
    );
    assert.equal(await setLetterheadDefault(db(), shop, Number(hidden[0].id)), null);
    const still = await listLetterheadLogos(db(), shop, STARTERS);
    assert.deepEqual(still.map((row) => [row.id, row.is_default]), [
      [chosen, false],
      [marked, true],
    ]);
  });

  it("moves the on-screen choice the same way the shop default moves", () => {
    const logos = [
      { id: 4, isDefault: true },
      { id: 9, isDefault: false },
    ];
    assert.deepEqual(letterheadChoiceAfterRemove("7", "7", 7, logos), { current: "4", saved: "4" });
    assert.deepEqual(letterheadChoiceAfterRemove("7", "9", 7, logos), { current: "4", saved: "9" });
    assert.deepEqual(letterheadChoiceAfterRemove("9", "9", 7, logos), { current: "9", saved: "9" });
    assert.deepEqual(letterheadChoiceAfterRemove("7", "7", 7, []), { current: "", saved: "" });
    assert.equal(letterheadChoiceAfterRemove("2", "2", 2, [{ id: 8, isDefault: false }, { id: 3, isDefault: true }]).current, "3");
  });
});

describe("image route caching", () => {
  const file = { contentType: "image/png", buf: new Uint8Array([1, 2, 3]) };
  it("sends a private cache header, ETag, nosniff and a sandbox CSP", () => {
    const r = imageResponse(new Request("http://x/api/letterhead-logo?id=1"), file);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control") ?? "", /^private/);
    assert.equal(r.headers.get("etag"), imageEtag(file.buf));
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.match(r.headers.get("content-security-policy") ?? "", /sandbox/);
  });
  it("answers 304 with no body when the ETag matches", async () => {
    const r = imageResponse(new Request("http://x/", { headers: { "if-none-match": imageEtag(file.buf) } }), file);
    assert.equal(r.status, 304);
    assert.equal(await r.text(), "");
  });
  it("ETag changes when the bytes change", () => {
    assert.notEqual(imageEtag(new Uint8Array([1])), imageEtag(new Uint8Array([2])));
  });
  it("both logo routes check the signed-in session and use the shared response", () => {
    for (const f of ["accred-logo.ts", "letterhead-logo.ts"]) {
      const r = readFileSync(join(dir, "..", "routes", "api", f), "utf8");
      assert.match(r, /authorizeRoute/);
      assert.match(r, /imageResponse\(request, file\)/);
    }
  });
});
