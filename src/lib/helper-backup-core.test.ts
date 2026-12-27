import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chunkVisible, plannedTools, retrieveKnowledge, type KnowledgeChunk } from "./helper-brain-core.ts";
import {
  BACKUP_GAP_MS,
  BACKUP_HELPER_KNOWLEDGE,
  BACKUP_LABEL_RE,
  backupAskKind,
  backupDiskTone,
  backupResultSentence,
  BACKUP_FORBIDDEN,
  answerBackupAsk,
  backupStatusLines,
  decideBackupRequest,
  manualBackupLabel,
  parseHostBackupResult,
  parseHostBackupStatus,
  shortUserSlug,
  type BackupSpool,
} from "./helper-backup-core.ts";
import { WRITE_REFUSAL } from "./helper-brain-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function memory(init?: { pending?: number; last?: number | null; status?: string; result?: string; noted?: string }) {
  const state = {
    pending: init?.pending ?? 0,
    last: init?.last ?? null,
    status: init?.status ?? "",
    result: init?.result ?? "",
    noted: init?.noted ?? "",
    labels: [] as string[],
    reads: 0,
  };
  const io: BackupSpool = {
    async pending() {
      state.reads += 1;
      return state.pending;
    },
    async lastRequestMs() {
      return state.last;
    },
    async writeRequest(label, nowMs) {
      if (!BACKUP_LABEL_RE.test(label)) throw new Error("bad label");
      state.labels.push(label);
      state.pending += 1;
      state.last = nowMs;
    },
    async readStatus() {
      state.reads += 1;
      return state.status;
    },
    async readResult() {
      return state.result;
    },
    async readNoted() {
      return state.noted;
    },
    async writeNoted(value) {
      state.noted = value;
    },
  };
  return { state, io };
}

test("backup knowledge is the documented routine and stays free of paths", () => {
  const body = BACKUP_HELPER_KNOWLEDGE;
  assert.match(body, /02:30/);
  assert.match(body, /30 minutes/);
  assert.match(body, /CROK_BACKUP_KEEP_MIN/);
  assert.match(body, /newest 10/);
  assert.match(body, /still says 7/);
  assert.match(body, /CROK_BACKUP_KEEP_DAYS/);
  assert.match(body, /14 days/);
  assert.match(body, /CROK_BACKUP_KEEP_DEPLOYS/);
  assert.match(body, /set it to 5/);
  assert.match(body, /Nightly dumps are not part of that count/);
  assert.match(body, /pgBackRest/);
  assert.match(body, /\.sha256/);
  assert.match(body, /pre-update/);
  assert.match(body, /70 percent/);
  assert.match(body, /90 percent/);
  assert.equal(BACKUP_FORBIDDEN, WRITE_REFUSAL);
  assert.match(body, /cannot restore/);
  assert.doesNotMatch(body, /\/var\/|\/etc\/|\/opt\/|postgres(?:ql)?:\/\/|\bpassword\b|\bsudo\b|\bUTC\b/i);
  const chunk: KnowledgeChunk = {
    source: "doc",
    sourceKey: "backup-routine",
    title: "Backups",
    body,
    screenId: "",
    audience: "owner",
  };
  assert.equal(chunkVisible(chunk, { openScreens: new Set(), owner: false }), false);
  assert.equal(chunkVisible(chunk, { openScreens: new Set(), owner: true }), true);
  const hits = retrieveKnowledge("when does the nightly backup run", [chunk], null);
  assert.equal(hits[0]?.sourceKey, "backup-routine");
  assert.match(read("src/lib/helper-brain.ts"), /BACKUP_HELPER_KNOWLEDGE/);
  assert.match(read("src/lib/helper-brain.ts"), /sourceKey: "backup-routine"/);
});

test("restore, prune, rollback, and deploy are not helper tools", () => {
  assert.equal(backupAskKind("Restore last night"), "forbidden");
  assert.equal(backupAskKind("How do I restore a backup?"), "forbidden");
  assert.equal(backupAskKind("Prune the backups"), "forbidden");
  assert.equal(backupAskKind("Roll back the update"), "forbidden");
  assert.equal(backupAskKind("Deploy the package"), "forbidden");
  assert.equal(backupAskKind("Delete the backups"), "forbidden");
  assert.deepEqual(plannedTools("Prune the backups"), []);
  assert.deepEqual(plannedTools("How do I restore a backup?"), []);
  assert.deepEqual(plannedTools("take a backup now"), []);
  assert.deepEqual(plannedTools("backup status"), ["backup_status"]);
  assert.deepEqual(plannedTools("Where is the tax setting?"), ["where_setting"]);
  assert.equal(backupAskKind("when does the nightly backup run"), "none");
  assert.equal(backupAskKind("How do I take a backup?"), "none");
});

test("labels stay in the host alphabet", () => {
  const now = new Date(2026, 10, 1, 14, 5, 9);
  assert.equal(shortUserSlug("../../Etc Passwd!"), "etcpasswd");
  assert.equal(shortUserSlug("$(rm)"), "rm");
  assert.equal(shortUserSlug("***"), "user");
  const label = manualBackupLabel("../../Etc Passwd!", now);
  assert.equal(label, "manual-etcpasswd-20261101-140509");
  assert.match(label, BACKUP_LABEL_RE);
  assert.equal(label.length <= 48, true);
  assert.equal(BACKUP_LABEL_RE.test("../etc"), false);
  assert.equal(BACKUP_LABEL_RE.test("Manual"), false);
  assert.equal(BACKUP_LABEL_RE.test("a".repeat(49)), false);
  assert.equal(label.includes("UTC"), false);
});

test("a non-owner is refused before any spool read or write", async () => {
  const box = memory();
  const notes: string[] = [];
  const status = await answerBackupAsk({
    text: "backup status",
    confirm: true,
    operator: false,
    userSlug: "ada",
    io: box.io,
    note: async (sentence) => {
      notes.push(sentence);
    },
  });
  assert.equal(status?.type, "refused");
  assert.match(status?.text ?? "", /owner or admin/);
  assert.equal(box.state.reads, 0);
  assert.deepEqual(box.state.labels, []);
  const now = await answerBackupAsk({
    text: "take a backup now",
    confirm: true,
    operator: false,
    userSlug: "ada",
    now: new Date(2026, 10, 1, 14, 0, 0),
    io: box.io,
    note: async (sentence) => {
      notes.push(sentence);
    },
  });
  assert.equal(now?.type, "refused");
  assert.deepEqual(box.state.labels, []);
  assert.deepEqual(notes, []);
  const server = read("src/lib/helper-backup.ts");
  const statusFn = server.slice(server.indexOf("export const getHelperBackupStatus"), server.indexOf("export const requestHelperBackup"));
  const requestFn = server.slice(server.indexOf("export const requestHelperBackup"));
  assert.ok(statusFn.indexOf("if (!operator)") < statusFn.indexOf("runBackupAsk"));
  assert.ok(requestFn.indexOf("if (!operator)") < requestFn.indexOf("runBackupAsk"));
  assert.match(statusFn, /authMiddleware/);
  assert.match(requestFn, /authMiddleware/);
  assert.match(requestFn, /confirm: z\.literal\(true\)/);
});

test("backup now asks, then enqueues one sanitized label, and rate-limits", async () => {
  const box = memory();
  const notes: string[] = [];
  const now = new Date(2026, 10, 1, 14, 5, 9);
  const ask = await answerBackupAsk({
    text: "take a backup now",
    confirm: false,
    operator: true,
    userSlug: "Ada Owner",
    now,
    io: box.io,
    note: async (sentence) => {
      notes.push(sentence);
    },
  });
  assert.equal(ask?.type, "confirm");
  assert.deepEqual(box.state.labels, []);
  assert.equal(notes.length, 0);
  const yes = await answerBackupAsk({
    text: "take a backup now",
    confirm: true,
    operator: true,
    userSlug: "Ada Owner",
    now,
    io: box.io,
    note: async (sentence) => {
      notes.push(sentence);
    },
  });
  assert.equal(yes?.type, "answer");
  assert.deepEqual(box.state.labels, ["manual-adaowner-20261101-140509"]);
  assert.equal(notes[0], "{who} asked for a shop backup manual-adaowner-20261101-140509.");
  assert.doesNotMatch(notes[0] ?? "", /take a backup|password|\//);
  const again = await answerBackupAsk({
    text: "take a backup now",
    confirm: true,
    operator: true,
    userSlug: "Ada Owner",
    now: new Date(now.getTime() + BACKUP_GAP_MS - 1),
    io: box.io,
    note: async (sentence) => {
      notes.push(sentence);
    },
  });
  assert.match(again?.text ?? "", /already waiting|10 minutes/);
  assert.equal(box.state.labels.length, 1);
  const laterBox = memory({ pending: 0, last: now.getTime() });
  const later = await answerBackupAsk({
    text: "backup now",
    confirm: true,
    operator: true,
    userSlug: "ada",
    now: new Date(now.getTime() + BACKUP_GAP_MS),
    io: laterBox.io,
  });
  assert.equal(later?.type, "answer");
  assert.equal(laterBox.state.labels.length, 1);
  const busy = memory({ pending: 1, last: now.getTime() - BACKUP_GAP_MS });
  const held = await answerBackupAsk({
    text: "take a backup now",
    confirm: true,
    operator: true,
    userSlug: "ada",
    now,
    io: busy.io,
  });
  assert.match(held?.text ?? "", /already waiting/);
  assert.deepEqual(busy.state.labels, []);
});

test("status lines use device time and hide paths, with warn at 70 and alarm at 90", async () => {
  assert.equal(backupDiskTone(69), "ok");
  assert.equal(backupDiskTone(70), "warn");
  assert.equal(backupDiskTone(89), "warn");
  assert.equal(backupDiskTone(90), "alarm");
  const raw = '{"lastAt":"2026-11-01T06:30:00Z","sizeBytes":3281149,"checksumOk":true,"kept":8,"diskPct":70}';
  const parsed = parseHostBackupStatus(raw);
  assert.notEqual(parsed, "empty");
  assert.notEqual(parsed, "unavailable");
  if (parsed === "empty" || parsed === "unavailable") return;
  const lines = backupStatusLines(parsed, () => "Nov 1, 2026, 2:30 AM UTC");
  const text = lines.join(" ");
  assert.match(text, /Last backup: Nov 1, 2026, 2:30 AM\./);
  assert.equal(text.includes("UTC"), false);
  assert.match(text, /Size: 3\.1 MiB\./);
  assert.match(text, /Checksum verified: yes\./);
  assert.match(text, /Kept: 8\./);
  assert.match(text, /Backup disk: 70% \(warn\)\./);
  assert.doesNotMatch(text, /\/|postgres|password|secret/i);
  const alarm = backupStatusLines({ ...parsed, diskPct: 90, checksumOk: false }, () => "Nov 1, 2026, 2:30 AM");
  assert.match(alarm.join(" "), /90% \(alarm\)/);
  assert.match(alarm.join(" "), /Checksum verified: no\./);
  assert.equal(parseHostBackupStatus('{"lastAt":"/var/lib/crok/backups"}'), "unavailable");
  assert.equal(parseHostBackupStatus('{"note":"postgresql://crok:secret@db/crok"}'), "unavailable");
  const poisoned = memory({ status: '{"lastAt":"/var/lib/crok/backups/nightly.dump"}' });
  const hidden = await answerBackupAsk({
    text: "backup status",
    confirm: false,
    operator: true,
    userSlug: "ada",
    io: poisoned.io,
  });
  assert.equal(hidden?.text.includes("/var"), false);
  assert.match(hidden?.text ?? "", /not available/);
  const empty = memory();
  const none = await answerBackupAsk({
    text: "when was the last backup",
    confirm: false,
    operator: true,
    userSlug: "ada",
    io: empty.io,
  });
  assert.match(none?.text ?? "", /No backup has been recorded/);
});

test("a finished request is recorded once, without the question or a path", async () => {
  const result = '{"label":"manual-ada-20261101-140509","state":"ok","at":"2026-11-01T18:05:09Z"}';
  assert.deepEqual(parseHostBackupResult(result), {
    label: "manual-ada-20261101-140509",
    state: "ok",
    at: "2026-11-01T18:05:09Z",
  });
  assert.equal(parseHostBackupResult('{"label":"../etc","state":"ok","at":"2026-11-01T18:05:09Z"}'), null);
  assert.equal(
    backupResultSentence({ label: "manual-ada-20261101-140509", state: "failed", at: "2026-11-01T18:05:09Z" }),
    "{who} shop backup manual-ada-20261101-140509 did not finish.",
  );
  const box = memory({
    status: '{"lastAt":"2026-11-01T06:30:00Z","sizeBytes":10,"checksumOk":true,"kept":1,"diskPct":10}',
    result,
  });
  const notes: string[] = [];
  await answerBackupAsk({
    text: "backup status please include /etc/crok/backup.url",
    confirm: false,
    operator: true,
    userSlug: "ada",
    io: box.io,
    note: async (sentence) => {
      notes.push(sentence);
    },
  });
  await answerBackupAsk({
    text: "backup status",
    confirm: false,
    operator: true,
    userSlug: "ada",
    io: box.io,
    note: async (sentence) => {
      notes.push(sentence);
    },
  });
  assert.deepEqual(notes, ["{who} shop backup manual-ada-20261101-140509 finished."]);
  assert.doesNotMatch(notes[0] ?? "", /backup\.url|please include/);
});

test("the host job and the app have no restore or prune path", () => {
  const script = read("packaging/lib/backup-request.sh");
  const crokLines = script.split("\n").map((line) => line.trim()).filter((line) => line.includes("crok backup"));
  assert.deepEqual(crokLines, ['if /opt/crok/bin/crok backup --label "$base"; then']);
  assert.doesNotMatch(script, /\b(restore|prune|sudo|deploy)\b/i);
  const app = read("src/lib/helper-backup.ts");
  assert.doesNotMatch(app, /\bsudo\b|child_process|execFile|spawn\(|crok backup|backup\.sh/);
  const ask = read("src/lib/helper-brain.ts");
  const body = ask.slice(ask.indexOf("export async function streamHelperAsk"));
  assert.ok(body.indexOf("isWriteRequest") < body.indexOf("runBackupAsk"));
  assert.ok(body.indexOf("runBackupAsk") < body.indexOf("ai_reserve_request"));
  assert.match(body, /sourceId: backup\.sourceId/);
  assert.doesNotMatch(body.slice(body.indexOf("runBackupAsk"), body.indexOf("ai_reserve_request")), /sourceId: text|question: text/);
  const unit = read("packaging/systemd/crok-backup-request.service");
  const pathUnit = read("packaging/systemd/crok-backup-request.path");
  assert.match(unit, /^ExecStart=\/opt\/crok\/lib\/backup-request\.sh$/m);
  assert.doesNotMatch(unit, /User=crok|sudo|restore|prune/);
  assert.match(pathUnit, /^PathExistsGlob=\/var\/lib\/crok\/backup-requests\/\*\.request$/m);
  assert.match(pathUnit, /^Unit=crok-backup-request\.service$/m);
  assert.match(read("packaging/debian/postinst"), /backup-requests/);
  assert.match(read("packaging/debian/postinst"), /crok-backup-request\.path/);
  assert.match(read("packaging/debian/prerm"), /crok-backup-request\.path/);
  assert.match(read("packaging/build-deb.sh"), /backup-request\.sh/);
  assert.match(read("packaging/README.md"), /crok-backup-request\.path/);
  const ui = read("src/components/crok-helper.tsx");
  assert.match(ui, /data-testid="crok-backup-yes"/);
  assert.match(ui, /confirm: "shop-backup"/);
  assert.equal(answerShape(), "marker");
});

function answerShape(): string {
  const decision = decideBackupRequest({
    operator: true,
    confirm: true,
    userSlug: "ada",
    now: new Date(2026, 10, 1, 1, 2, 3),
    pending: 0,
    lastRequestMs: null,
  });
  assert.equal(decision.ok, true);
  if (!decision.ok) return "no";
  assert.match(decision.label, BACKUP_LABEL_RE);
  assert.equal("restore" in decision, false);
  return "marker";
}
