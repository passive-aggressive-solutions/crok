/**
 * Plaintext is scanned before a Sandbox drop is sealed.
 * A ticket is single-use and bound to the person, the SHA-256, and the size.
 * The temp file is gone after a clean scan, an infected file, and a scan error.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { FILE_INFECTED, FileScanError, installFileScan, SCANNER_UNAVAILABLE } from "./file-scan.ts";
import { KNOX_DROP_MAX, SEAL_STAGE, formatScanDuration, scanElapsedLabel } from "./knox-scan-progress.ts";
import { runKnoxDrop, type DropFile } from "./knox-drop-run.ts";
import {
  KNOX_CHUNK_MAX,
  KNOX_SCAN_REFUSED,
  KNOX_SCAN_TTL_MS,
  commitScannedKnoxDrop,
  consumeKnoxScanTicket,
  knoxPlainRoots,
  knoxScanTicketCount,
  peekKnoxScanTicket,
  resetKnoxScanForTests,
  scanPlainFile,
  writeKnoxScanChunk,
  type KnoxScanChunk,
} from "./knox-scan.ts";

const root = join(import.meta.dirname, "..", "..");

function chunk(over: Partial<KnoxScanChunk> = {}): KnoxScanChunk {
  const bytes = over.bytes ?? Buffer.from("hello");
  return {
    userId: "ada",
    id: "scanid0001",
    offset: 0,
    total: bytes.length,
    bytes,
    done: true,
    now: 1_000,
    ...over,
  };
}

async function leftovers(): Promise<string[]> {
  const out: string[] = [];
  for (const dir of knoxPlainRoots()) {
    if (!existsSync(dir)) continue;
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith("crok-knox-plain-")) out.push(join(dir, name));
    }
  }
  return out;
}

function fileOf(bytes: Uint8Array): DropFile {
  return {
    size: bytes.length,
    slice(start, end) {
      const copy = new Uint8Array(bytes.subarray(start, end));
      return { arrayBuffer: async () => copy.buffer };
    },
  };
}

describe("knox scan tickets", { concurrency: 1 }, () => {
  before(async () => {
    await resetKnoxScanForTests();
    installFileScan(null);
  });
  after(async () => {
    await resetKnoxScanForTests();
    installFileScan(null);
  });

  it("rejects a missing ticket, the wrong person, the wrong size, the wrong hash, a reused ticket, and an expired ticket", async () => {
    installFileScan(async () => "clean");
    const body = Buffer.from("panel-schedule");
    const out = await writeKnoxScanChunk(chunk({ bytes: body, id: "ticket0001" }), scanPlainFile);
    assert.equal(out.sha256, createHash("sha256").update(body).digest("hex"));
    const ticket = out.ticket || "";
    assert.equal(ticket.length, 64);
    const base = { ticket, sha256: out.sha256 || "", size: body.length, now: 1_000 };
    assert.throws(() => consumeKnoxScanTicket({ ...base, ticket: "ab".repeat(32), userId: "ada" }), new RegExp(KNOX_SCAN_REFUSED));
    assert.throws(() => consumeKnoxScanTicket({ ...base, userId: "bea" }), new RegExp(KNOX_SCAN_REFUSED));
    assert.throws(() => consumeKnoxScanTicket({ ...base, userId: "ada", size: body.length + 1 }), new RegExp(KNOX_SCAN_REFUSED));
    assert.throws(() => consumeKnoxScanTicket({ ...base, userId: "ada", sha256: "a".repeat(64) }), new RegExp(KNOX_SCAN_REFUSED));
    assert.throws(() => consumeKnoxScanTicket({ ...base, userId: "ada", now: 1_000 + KNOX_SCAN_TTL_MS }), new RegExp(KNOX_SCAN_REFUSED));
    peekKnoxScanTicket({ ...base, userId: "ada" });
    consumeKnoxScanTicket({ ...base, userId: "ada" });
    assert.throws(() => peekKnoxScanTicket({ ...base, userId: "ada" }), new RegExp(KNOX_SCAN_REFUSED));
    assert.throws(() => consumeKnoxScanTicket({ ...base, userId: "ada" }), new RegExp(KNOX_SCAN_REFUSED));
    assert.equal(knoxScanTicketCount(), 1);
  });

  it("a failed check does not use up the real person's ticket", async () => {
    await resetKnoxScanForTests();
    installFileScan(async () => "clean");
    const out = await writeKnoxScanChunk(chunk({ bytes: Buffer.from("kept"), id: "ticket0002" }), scanPlainFile);
    const base = { ticket: out.ticket || "", sha256: out.sha256 || "", size: 4, now: 1_000 };
    assert.throws(() => consumeKnoxScanTicket({ ...base, userId: "bea" }));
    assert.throws(() => consumeKnoxScanTicket({ ...base, userId: "ada", size: 5 }));
    consumeKnoxScanTicket({ ...base, userId: "ada" });
  });

  it("deletes the host object when the ticket is refused or the row cannot be written", async () => {
    const refused: string[] = [];
    await assert.rejects(
      () =>
        commitScannedKnoxDrop({
          accept: () => {
            throw new Error(KNOX_SCAN_REFUSED);
          },
          removeObject: async () => {
            refused.push("remove");
          },
          record: async () => {
            refused.push("record");
          },
        }),
      new RegExp(KNOX_SCAN_REFUSED),
    );
    assert.deepEqual(refused, ["remove"]);
    const recorded: string[] = [];
    await assert.rejects(
      () =>
        commitScannedKnoxDrop({
          accept: () => undefined,
          removeObject: async () => {
            recorded.push("remove");
          },
          record: async () => {
            throw new Error("row failed");
          },
        }),
      /row failed/,
    );
    assert.deepEqual(recorded, ["remove"]);
    const kept: string[] = [];
    await commitScannedKnoxDrop({
      accept: () => {
        kept.push("accept");
      },
      removeObject: async () => {
        kept.push("remove");
      },
      record: async () => {
        kept.push("record");
      },
    });
    assert.deepEqual(kept, ["accept", "record"]);
  });
});

describe("knox plaintext scan", { concurrency: 1 }, () => {
  before(async () => {
    await resetKnoxScanForTests();
    installFileScan(null);
  });
  after(async () => {
    await resetKnoxScanForTests();
    installFileScan(null);
  });

  it("scans the plaintext, then deletes the temp file", async () => {
    await resetKnoxScanForTests();
    const before = await leftovers();
    const marker = "PLAINTEXT-MARKER-panel";
    let seen = "";
    let during = "";
    let mode = 0;
    installFileScan(async (bytes) => {
      seen = Buffer.from(bytes).toString();
      return "clean";
    });
    const logs: unknown[][] = [];
    const orig = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args);
    };
    try {
      const out = await writeKnoxScanChunk(
        chunk({ bytes: Buffer.from(marker), id: "plain00001" }),
        async (filePath, size) => {
          during = filePath;
          const info = await stat(filePath);
          mode = info.mode;
          assert.equal(size, marker.length);
          assert.equal(await readFile(filePath, "utf8"), marker);
          assert.equal(filePath.endsWith("/plain"), true);
          assert.match(filePath.split("/").at(-2) || "", /^crok-knox-plain-[a-f0-9]{32}$/);
          assert.equal(filePath.includes(marker), false);
          await scanPlainFile(filePath, size);
        },
      );
      assert.equal(seen, marker);
      assert.equal(out.sha256, createHash("sha256").update(marker).digest("hex"));
      assert.equal(existsSync(during), false);
      assert.equal(mode & 0o077, 0);
      assert.deepEqual(logs, []);
      assert.deepEqual(await leftovers(), before);
    } finally {
      console.log = orig;
      installFileScan(null);
    }
  });

  it("an infected file and a scan error leave no ticket and no plaintext", async () => {
    await resetKnoxScanForTests();
    const before = await leftovers();
    installFileScan(async (bytes) => {
      assert.equal(Buffer.from(bytes).toString(), "bad-file");
      return "infected";
    });
    await assert.rejects(
      () => writeKnoxScanChunk(chunk({ bytes: Buffer.from("bad-file"), id: "infect001" }), scanPlainFile),
      (err: unknown) => err instanceof FileScanError && err.kind === "infected" && err.message === FILE_INFECTED,
    );
    installFileScan(async () => "unavailable");
    await assert.rejects(
      () => writeKnoxScanChunk(chunk({ bytes: Buffer.from("later"), id: "down00001" }), scanPlainFile),
      (err: unknown) => err instanceof FileScanError && err.kind === "unavailable" && err.message === SCANNER_UNAVAILABLE,
    );
    assert.equal(knoxScanTicketCount(), 0);
    assert.deepEqual(await leftovers(), before);
    const src = readFileSync(join(import.meta.dirname, "knox-scan.ts"), "utf8");
    assert.doesNotMatch(src, /console\.(log|info|debug|warn|error)/);
    assert.doesNotMatch(src, /getSql|insert into/);
    const handler = readFileSync(join(import.meta.dirname, "knox-drop.ts"), "utf8");
    const scanFn = handler.slice(handler.indexOf("export const scanKnoxPlain"), handler.indexOf("export const putKnoxDrop"));
    assert.equal(scanFn.includes("filename"), false);
    assert.match(scanFn, /scanPlainFile\(/);
  });

  it("assembles chunks, refuses a gap, and drops an abandoned spool", async () => {
    await resetKnoxScanForTests();
    installFileScan(async () => "clean");
    await writeKnoxScanChunk(chunk({ bytes: Buffer.from("ab"), total: 4, done: false, id: "parts00001" }), scanPlainFile);
    const out = await writeKnoxScanChunk(
      chunk({ bytes: Buffer.from("cd"), total: 4, offset: 2, done: true, id: "parts00001" }),
      scanPlainFile,
    );
    assert.equal(out.sha256, createHash("sha256").update("abcd").digest("hex"));
    await writeKnoxScanChunk(chunk({ bytes: Buffer.from("zz"), total: 4, done: false, id: "gap000001" }), scanPlainFile);
    await assert.rejects(
      () => writeKnoxScanChunk(chunk({ bytes: Buffer.from("yy"), total: 4, offset: 0, done: true, id: "gap000001" }), scanPlainFile),
      /out of order/,
    );
    assert.deepEqual(await leftovers(), []);
    await writeKnoxScanChunk(chunk({ bytes: Buffer.from("old"), total: 6, done: false, id: "old0000001", now: 10 }), scanPlainFile);
    await writeKnoxScanChunk(chunk({ bytes: Buffer.from("n"), id: "new0000001", userId: "bea", now: 10 + KNOX_SCAN_TTL_MS }), scanPlainFile);
    await assert.rejects(
      () => writeKnoxScanChunk(chunk({ bytes: Buffer.from("more"), total: 6, offset: 3, done: true, id: "old0000001", now: 10 + KNOX_SCAN_TTL_MS }), scanPlainFile),
      /out of order/,
    );
    await resetKnoxScanForTests();
    await writeKnoxScanChunk(chunk({ bytes: Buffer.from("one"), total: 6, done: false, id: "first00001" }), scanPlainFile);
    await writeKnoxScanChunk(chunk({ bytes: Buffer.from("two"), total: 3, done: true, id: "second0001" }), scanPlainFile);
    await assert.rejects(
      () => writeKnoxScanChunk(chunk({ bytes: Buffer.from("xxx"), total: 6, offset: 3, done: true, id: "first00001" }), scanPlainFile),
      /out of order/,
    );
    await assert.rejects(
      () => writeKnoxScanChunk(chunk({ bytes: Buffer.alloc(1), total: KNOX_DROP_MAX + 1, id: "huge000001" }), scanPlainFile),
      /500 MB max/,
    );
    await assert.rejects(
      () => writeKnoxScanChunk(chunk({ bytes: Buffer.alloc(KNOX_CHUNK_MAX + 1), id: "wide000001" }), scanPlainFile),
      /Chunk is too large/,
    );
    assert.deepEqual(await leftovers(), []);
  });
});

describe("sandbox drop meter and layout", () => {
  it("scans, then seals, then uploads, then says how long the scan took", async () => {
    const labels: string[] = [];
    const calls: string[] = [];
    const file = fileOf(Buffer.from("hello"));
    const out = await runKnoxDrop({
      file,
      password: "password1",
          confirm: "password1",
      about: "Panel schedule",
      days: 7,
      chunkSize: 2,
      onMeter: (meter) => labels.push(meter.label),
      scanChunk: async (data) => {
        calls.push(`scan:${data.offset}:${data.done}`);
        if (!data.done) return { ok: true };
        return { ok: true, ticket: "a".repeat(64), sha256: "b".repeat(64), scanMs: 4200 };
      },
      seal: async () => {
        calls.push("seal");
        return new Uint8Array([9, 8, 7, 6]);
      },
      putChunk: async (data) => {
        calls.push(`put:${data.total}:${data.ticket.slice(0, 4)}`);
        assert.equal(data.sha256, "b".repeat(64));
        assert.equal(data.total, file.size);
        return { ok: true };
      },
      finish: async (data) => {
        calls.push("finish");
        assert.equal(data.ticket, "a".repeat(64));
        assert.equal(data.total, file.size);
        return { ok: true };
      },
    });
    assert.deepEqual(calls, ["scan:0:false", "scan:2:false", "scan:4:true", "seal", "put:5:aaaa", "finish"]);
    const stages = labels.map((label) => {
      if (label.startsWith(scanElapsedLabel(0).split(" · ")[0])) return "scan";
      if (label === SEAL_STAGE) return "seal";
      if (label.startsWith("Uploading")) return "upload";
      if (label.startsWith("Done")) return "done";
      return label;
    });
    const order = stages.filter((stage, i) => stage !== stages[i - 1]);
    assert.deepEqual(order, ["scan", "seal", "upload", "done"]);
    assert.equal(labels.at(-1), `Done · ${formatScanDuration(4200)}`);
    assert.equal(out.size, 5);
    assert.equal(out.about, "Panel schedule");
  });

  it("an infected scan does not seal or upload", async () => {
    const labels: string[] = [];
    let sealed = false;
    let uploaded = false;
    const message = `${FILE_INFECTED} Nothing was sealed or uploaded.`;
    await assert.rejects(
      () =>
        runKnoxDrop({
          file: fileOf(Buffer.from("bad")),
          password: "password1",
          confirm: "password1",
          about: "Panel",
          days: 7,
          onMeter: (meter) => labels.push(meter.label),
          scanChunk: async () => {
            throw new Error(message);
          },
          seal: async () => {
            sealed = true;
            return new Uint8Array([1]);
          },
          putChunk: async () => {
            uploaded = true;
            return { ok: true };
          },
          finish: async () => {
            uploaded = true;
            return { ok: true };
          },
        }),
      new RegExp(FILE_INFECTED),
    );
    assert.equal(sealed, false);
    assert.equal(uploaded, false);
    assert.equal(labels.some((label) => label.startsWith("Scanning for viruses")), true);
    assert.equal(labels.some((label) => label === "Sealing" || label.startsWith("Uploading") || label.startsWith("Done")), false);
  });

  it("refuses a mismatched drop password before the scan", async () => {
    let called = false;
    await assert.rejects(
      () =>
        runKnoxDrop({
          file: fileOf(Buffer.from("x")),
          password: "password1",
          confirm: "password2",
          about: "Panel schedule",
          days: 7,
          onMeter: () => undefined,
          scanChunk: async () => {
            called = true;
            return { ok: true };
          },
          seal: async () => new Uint8Array([1]),
          putChunk: async () => ({ ok: true }),
          finish: async () => ({ ok: true }),
        }),
      /Passwords don't match/,
    );
    assert.equal(called, false);
  });

  it("refuses an oversized file before the scan", async () => {
    let called = false;
    await assert.rejects(
      () =>
        runKnoxDrop({
          file: { size: KNOX_DROP_MAX + 1, slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }) },
          password: "password1",
          confirm: "password1",
          about: "Too big",
          days: 7,
          onMeter: () => undefined,
          scanChunk: async () => {
            called = true;
            return { ok: true };
          },
          seal: async () => new Uint8Array([1]),
          putChunk: async () => ({ ok: true }),
          finish: async () => ({ ok: true }),
        }),
      /500 MB max/,
    );
    assert.equal(called, false);
  });

  it("the drop tab is a compact card: file, password, and keep-for, then the description, then Drop", () => {
    const card = readFileSync(join(root, "src/components/drop-card.tsx"), "utf8");
    const form = card.slice(card.indexOf("<form"), card.indexOf("</form>"));
    assert.ok(card.indexOf("{meter ?") < card.indexOf("<form"));
    assert.match(card, /overflow-hidden/);
    assert.match(card, /role="tablist"/);
    assert.match(card, /aria-label="Sandbox"/);
    assert.match(card, /aria-selected/);
    assert.match(form, /sm:grid-cols-\[minmax\(0,1\.4fr\)_minmax\(10rem,12rem\)_7\.5rem\]/);
    assert.match(form, /h-fit/);
    assert.match(form, /max-w-3xl/);
    assert.doesNotMatch(form, /flex-1/);
    assert.doesNotMatch(form, /lg:grid-cols-\[1fr_16rem_10rem_8rem_auto\]/);
    assert.doesNotMatch(form, /items-end/);
    assert.match(form, /<PasswordConfirm/);
    assert.match(card, /passwordMismatch\(password, confirm\)/);
    assert.ok(card.indexOf("passwordMismatch(password, confirm)") < card.indexOf("drop.mutate()"));
    assert.ok(form.indexOf('htmlFor="drop-file"') < form.indexOf('id="drop-pass"'));
    assert.ok(form.indexOf('id="drop-pass"') < form.indexOf('htmlFor="drop-days"'));
    assert.ok(form.indexOf('htmlFor="drop-days"') < form.indexOf('htmlFor="drop-about"'));
    assert.ok(form.indexOf('id="drop-about"') < form.indexOf('data-help="drop-submit"'));
    assert.match(form, /<Textarea/);
    assert.match(form, /maxLength=\{80\}/);
    assert.match(form, /rows=\{4\}/);
    assert.match(form, /data-help="drop-file"/);
    assert.match(form, /data-help="drop-pass"/);
    assert.match(form, /data-help="drop-days"/);
    assert.match(form, /data-help="drop-desc"/);
    assert.match(form, /data-help="drop-submit"/);
    assert.match(card, /data-help="drop-list"/);
  });
});
