import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "./db.ts";
import { installFileScan } from "./file-scan.ts";
import { installVolumeHost, memoryVolumeHost } from "./module-volume.ts";
import { sha256Hex } from "./module-volume-core.ts";
import { emptyGrants, canOpenScreen, screenByNo } from "./screens.ts";
import { STARTER_SOFTWARE } from "./software-catalog.ts";
import {
  MANAGE_REFUSED,
  SOFTWARE_MAX_BYTES,
  SOFTWARE_TOO_BIG,
  assertSoftwareSize,
  canManageSoftware,
  canSeeSoftwareItem,
  softwareOnTab,
} from "./software-core.ts";
import {
  CHECKSUM_MISMATCH,
  CHECKSUM_UNAVAILABLE,
  FETCH_REFUSED,
  checksumStatus,
  planOfficialDownload,
} from "./software-fetch.ts";
import {
  acceptSoftwareBytes,
  beginSoftwareUpload,
  downloadOfficialRelease,
  listSoftwareDownloads,
  loadSoftwareDesk,
  openSoftwareDownload,
  receiveSoftwareChunk,
  saveSoftwareItem,
} from "./software-store.ts";

const root = join(import.meta.dirname, "..", "..");
const shop = "shop-a";
const owner = { role: "owner", isOwner: true };
const admin = { role: "admin", isOwner: false };
const estimator = { role: "estimator", isOwner: false };
const viewer = { role: "viewer", isOwner: false };

function memorySql(db: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return sql;
}

describe("software library rules", () => {
  it("refuses a file over 2 GB and keeps license keys out of the schema", () => {
    assert.throws(() => assertSoftwareSize(SOFTWARE_MAX_BYTES + 1), new RegExp(SOFTWARE_TOO_BIG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotThrow(() => assertSoftwareSize(SOFTWARE_MAX_BYTES));
    const mig = readFileSync(join(root, "migrations", "0164_software_library.sql"), "utf8");
    assert.match(mig, /0164/);
    assert.doesNotMatch(mig, /license_key|activation_code|serial_key/i);
    assert.match(mig, /software_download/);
    const desk = readFileSync(join(root, "src/components/software-desk.tsx"), "utf8");
    assert.equal(desk.includes("UTC"), false);
    assert.match(desk, /formatDeviceDateTime/);
    assert.match(desk, /No file yet/);
    assert.match(desk, /License keys and activation codes are not stored here/);
    assert.equal(canOpenScreen({ isOwner: false, isDeveloper: false, access: {}, grants: emptyGrants(), role: "estimator" }, screenByNo(775)!), false);
    assert.equal(canOpenScreen({ isOwner: false, isDeveloper: false, access: { apps: "view" }, grants: emptyGrants(), role: "estimator" }, screenByNo(775)!), true);
    assert.equal(canOpenScreen({ isOwner: true, isDeveloper: false, access: {}, grants: emptyGrants(), role: "owner" }, screenByNo(775)!), true);
    assert.equal(canManageSoftware(estimator), false);
    assert.equal(canManageSoftware(admin), true);
    assert.equal(canManageSoftware(owner), true);
    assert.equal(
      canSeeSoftwareItem(estimator, { licenseKind: "licensed", roles: ["project_manager"] }),
      false,
    );
    assert.equal(canSeeSoftwareItem(estimator, { licenseKind: "open_source", roles: [] }), true);
    assert.equal(softwareOnTab({ platform: "linux", status: "current", category: "utilities", name: "Meld", vendor: "Meld", description: "" }, "windows", { q: "", category: "", archived: false }), false);
  });

  it("refuses a download host that is not on the allowlist", async () => {
    let called = 0;
    const fetchImpl: typeof fetch = async () => {
      called += 1;
      return new Response("no");
    };
    await assert.rejects(() => downloadOfficialRelease({ slug: "flameshot", url: "https://evil.example/flameshot.AppImage", fetchImpl }), new RegExp(FETCH_REFUSED));
    await assert.rejects(() => downloadOfficialRelease({ slug: "flameshot", url: "http://github.com/flameshot-org/flameshot/releases/download/v1/a.bin", fetchImpl }), new RegExp(FETCH_REFUSED));
    await assert.rejects(
      () => downloadOfficialRelease({ slug: "flameshot", url: "https://github.com/evil/flameshot/releases/download/v1/a.bin", fetchImpl }),
      new RegExp(FETCH_REFUSED),
    );
    await assert.rejects(
      () => downloadOfficialRelease({ slug: "flameshot", url: "https://objects.githubusercontent.com/flameshot.AppImage", fetchImpl }),
      new RegExp(FETCH_REFUSED),
    );
    assert.equal(called, 0);
    const planned = planOfficialDownload("flameshot", "https://github.com/flameshot-org/flameshot/releases/download/v1/Flameshot.AppImage");
    assert.equal(planned.github?.file, "Flameshot.AppImage");
    assert.equal(checksumStatus(null, "ab"), "unavailable");
    assert.equal(checksumStatus("sha256:" + "ab".repeat(32), "ab".repeat(32)), "match");
  });

  it("stores a matching publisher checksum and refuses a mismatch", async () => {
    const bytes = Buffer.from("hello-software");
    const good = sha256Hex(bytes);
    const fileUrl = "https://github.com/flameshot-org/flameshot/releases/download/v1/Flameshot.AppImage";
    const fetchImpl = (digest: string | null): typeof fetch => async (input) => {
      const url = String(input);
      if (url.includes("api.github.com")) {
        const body = digest
          ? { assets: [{ name: "Flameshot.AppImage", digest }] }
          : { assets: [{ name: "Flameshot.AppImage" }] };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith(".sha256") || url.endsWith("/SHA256SUMS")) return new Response("missing", { status: 404 });
      return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-length": String(bytes.length) } });
    };
    const missing = await downloadOfficialRelease({ slug: "flameshot", url: fileUrl, fetchImpl: fetchImpl(null) });
    assert.equal(missing.checksumNote, CHECKSUM_UNAVAILABLE);
    assert.equal(missing.bytes.toString(), "hello-software");
    const matched = await downloadOfficialRelease({ slug: "flameshot", url: fileUrl, fetchImpl: fetchImpl(`sha256:${good}`) });
    assert.match(matched.checksumNote, /matched/i);
    await assert.rejects(
      () => downloadOfficialRelease({ slug: "flameshot", url: fileUrl, fetchImpl: fetchImpl(`sha256:${"ab".repeat(32)}`) }),
      new RegExp(CHECKSUM_MISMATCH),
    );
    await assert.rejects(
      () =>
        downloadOfficialRelease({
          slug: "7zip",
          url: "https://www.7-zip.org/a/7z.exe",
          fetchImpl: async () => new Response(new Uint8Array([1]), { status: 200, headers: { "content-length": String(SOFTWARE_MAX_BYTES + 1) } }),
        }),
      new RegExp(SOFTWARE_TOO_BIG),
    );
    await assert.rejects(
      () =>
        downloadOfficialRelease({
          slug: "flameshot",
          url: fileUrl,
          fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://evil.example/payload" } }),
        }),
      new RegExp(FETCH_REFUSED),
    );
  });
});

describe("software library permissions and files", () => {
  after(() => {
    installVolumeHost(null);
    installFileScan(null);
  });

  it("hides a role-limited item, blocks a non-admin, logs a download, and refuses 2 GB before a write", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'planned', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
      create table shop_roles (
        id serial primary key, shop_id text not null, slug text not null, label text not null,
        is_system boolean not null default false, defaults text not null default '{}', unique (shop_id, slug)
      );
    `);
    const mig = readFileSync(join(root, "migrations", "0164_software_library.sql"), "utf8").replace(
      /^set local lock_timeout = '2s';\s*/m,
      "",
    );
    await db.exec(mig);
    const sql = memorySql(db);
    const host = memoryVolumeHost();
    installVolumeHost(host);
    installFileScan(async () => "clean");
    await db.exec(`
      insert into shop_roles (shop_id, slug, label, is_system) values
        ('${shop}', 'estimator', 'Estimator', true),
        ('${shop}', 'viewer', 'Viewer', true);
    `);
    const plain = await loadSoftwareDesk(sql, viewer, shop, "viewer-1");
    assert.equal(plain.canManage, false);
    assert.equal(plain.items.length, STARTER_SOFTWARE.length);
    assert.equal(plain.items.find((item) => item.slug === "flameshot")?.platform, "both");
    assert.equal(plain.items.every((item) => item.files.length === 0), true);
    assert.match(plain.volume.dataset, /software-files/);
    assert.equal(plain.volume.ready, false);
    const again = await loadSoftwareDesk(sql, viewer, shop, "viewer-1");
    assert.equal(again.items.length, STARTER_SOFTWARE.length);

    await assert.rejects(
      () => saveSoftwareItem(sql, estimator, shop, "est", { ...blank("Nope"), licenseKind: "freeware" }),
      new RegExp(MANAGE_REFUSED),
    );
    await assert.rejects(
      () => beginSoftwareUpload(sql, estimator, shop, "est", { itemId: plain.items[0]!.id, filename: "a.bin", totalBytes: 4 }),
      new RegExp(MANAGE_REFUSED),
    );
    const before = host.store.size;
    await assert.rejects(
      () => beginSoftwareUpload(sql, admin, shop, "ada", { itemId: plain.items[0]!.id, filename: "huge.bin", totalBytes: SOFTWARE_MAX_BYTES + 1 }),
      new RegExp(SOFTWARE_TOO_BIG),
    );
    assert.equal(host.store.size, before);

    const limited = await saveSoftwareItem(sql, admin, shop, "ada", {
      ...blank("Studio 5000"),
      vendor: "Rockwell",
      platform: "windows",
      category: "engineering",
      licenseKind: "licensed",
      homepageUrl: "https://www.rockwellautomation.com/",
      description: "Logix Designer for the shop PLC bench.",
      roles: ["estimator"],
    });
    const asEstimator = await loadSoftwareDesk(sql, estimator, shop, "est");
    assert.equal(asEstimator.items.some((item) => item.id === limited.id), true);
    const asViewer = await loadSoftwareDesk(sql, viewer, shop, "viewer-1");
    assert.equal(asViewer.items.some((item) => item.id === limited.id), false);
    const asOwner = await loadSoftwareDesk(sql, owner, shop, "owner-1");
    assert.equal(asOwner.items.some((item) => item.id === limited.id), true);
    assert.equal(asOwner.canSeeLog, true);
    assert.equal(asEstimator.canSeeLog, false);

    await db.exec(`update storage_volume set status = 'ready'`);
    await db.exec(`
      insert into storage_volume (name, node, pool, dataset, quota_bytes, mount_path, purpose, status, created_by)
      values ('software-files', 'node2', 'knox', 'knox/crok/software-files', 10000000000, '/srv/crok/software-files', 'files', 'ready', 'ada');
    `);
    const vol = await sql.query<{ id: number }>(`select id from storage_volume where dataset = 'knox/crok/software-files'`);
    await sql.query(`insert into company_module_volume (module_id, volume_id) values ('software', $1)`, [vol[0]!.id]);

    const flameshot = plain.items.find((item) => item.slug === "flameshot")!;
    const started = await beginSoftwareUpload(sql, admin, shop, "ada", {
      itemId: flameshot.id,
      filename: "Flameshot.AppImage",
      totalBytes: 5,
    });
    const chunk = await receiveSoftwareChunk(sql, admin, shop, "ada", {
      uploadId: started.uploadId,
      offset: 0,
      bytes: Buffer.from("hello"),
    });
    assert.equal(chunk.done, true);
    assert.equal(chunk.sha256, sha256Hex(Buffer.from("hello")));
    const withFile = await loadSoftwareDesk(sql, viewer, shop, "viewer-1");
    const stored = withFile.items.find((item) => item.id === flameshot.id)!.files[0]!;
    assert.equal(stored.filename, "Flameshot.AppImage");
    assert.equal(stored.uploadedBy, "ada");
    const downloaded = await openSoftwareDownload(sql, viewer, shop, "viewer-1", stored.id);
    assert.equal(downloaded.bytes.toString(), "hello");
    await assert.rejects(() => listSoftwareDownloads(sql, viewer, shop), /owner/);
    await assert.rejects(() => listSoftwareDownloads(sql, admin, shop), /owner/);
    const log = await listSoftwareDownloads(sql, owner, shop);
    assert.equal(log.length, 1);
    assert.equal(log[0]!.userId, "viewer-1");
    assert.equal(log[0]!.filename, "Flameshot.AppImage");
    await assert.rejects(() => openSoftwareDownload(sql, viewer, shop, "viewer-1", 99999), /Not found/);

    installFileScan(async () => "infected");
    const countBefore = await sql.query<{ n: number }>(`select count(*)::int as n from software_file`);
    await assert.rejects(
      () =>
        acceptSoftwareBytes(sql, {
          actor: admin,
          shopId: shop,
          userId: "ada",
          itemId: flameshot.id,
          filename: "bad.bin",
          bytes: Buffer.from("eicar"),
        }),
      /virus scan found a threat/,
    );
    const countAfter = await sql.query<{ n: number }>(`select count(*)::int as n from software_file`);
    assert.equal(countAfter[0]!.n, countBefore[0]!.n);
  });
});

function blank(name: string) {
  return {
    id: null,
    name,
    vendor: "",
    platform: "windows",
    version: "",
    category: "utilities",
    licenseKind: "freeware",
    licenseName: "",
    homepageUrl: "",
    description: "",
    notes: "",
    roles: [] as string[],
  };
}
