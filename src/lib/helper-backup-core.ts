/**
 * Shop backup answers for the helper. Pure: no disk, no database, no shell.
 * Status lines never include a path, a URL, a credential, or the label UTC.
 * Restore, rollback, prune, and deploy are not operations here.
 */

export const BACKUP_LABEL_RE = /^[a-z0-9-]{1,48}$/;
export const BACKUP_GAP_MS = 10 * 60 * 1000;
export const BACKUP_CONFIRM = "Take a shop backup now? This does not restore or delete anything.";
export const BACKUP_OPERATOR_ONLY = "Only an owner or admin can see shop backups.";
export const BACKUP_FORBIDDEN = "I can't change, send, or delete anything. Use the button on the screen for that.";
export const BACKUP_NONE_YET = "No backup has been recorded yet.";
export const BACKUP_STATUS_UNAVAILABLE = "Backup status is not available.";
export const BACKUP_NOT_SET_UP = "Shop backups are not set up on this host.";

/**
 * Plain-language routine from packaging/README.md, the nightly timer,
 * docs/self-host-prod.md, and docs/pipeline-metrics.md.
 * No paths, no URLs, and no command that restores or deletes.
 */
export const BACKUP_HELPER_KNOWLEDGE = [
  "Nightly backups run from the crok-backup timer at 02:30, with up to 30 minutes of delay, and they catch up after the machine was off. The nightly dump is labeled nightly.",
  "CROK_BACKUP_KEEP_MIN is how many newest dumps to keep. When it is unset, the newest 10 stay. The number is at least 1. A file that still says 7 keeps 7. CROK_BACKUP_KEEP_DAYS is the age limit. When it is unset, the age is 14 days. Empty or 0 turns the age limit off. A dump is dropped only when the newest count is already kept and the dump is older than that many days.",
  "CROK_BACKUP_KEEP_DEPLOYS is how many newest pre-update groups to keep. A pre-update dump is grouped with the helper backup whose label is pre- plus a git sha for that same sha. A short sha and the full sha are one group. When the number is unset, empty, or 0, that rule is off and those pre-update dumps follow the newest count and the age limit. Staging and production set it to 5. Nightly dumps are not part of that count. They stay on the newest count and the age limit. Pre-update dumps are not part of that newest count while the rule is on. A helper backup whose label is pre- plus a git sha stays when it is younger than 7 days or among the newest 10, whichever keeps more. The newest of those stays. CROK_BACKUP_KEEP_PRE_DAYS is that age, 7 when unset, and empty or 0 turns that age limit off. CROK_BACKUP_KEEP_PRE_MIN is that count, 10 when unset, and it is at least 1. The backup for the package that is running and the backup for the package before it stay. A verified pre-update backup and a verified helper backup both apply retention after the checksum matches.",
  "Each dump is a pg_dump custom dump with a .sha256 file beside it. That checksum is how a dump is verified. The production database host is listed as the prod database plus pgBackRest. Deploy history does not read those pgBackRest copies. It uses the dump files.",
  "Before a package update, a dump labeled pre-update is taken first. If that backup fails, nothing is changed. Staging and production are separate deploys of the same signed package. Both start after the build. Production runs only from main. Staging may be dispatched from another branch.",
  "The doctor reports how many dumps are kept, their size, and backup disk use. It warns at 70 percent and alarms at 90 percent, and an update stops at 90 percent until space is freed.",
  "An owner or admin can ask for the last backup time, the size, whether the checksum verified, how many are kept, and the disk use. Taking a backup now asks for confirmation, then leaves a request the host runs. The helper cannot restore, roll back, prune, delete backups, or deploy.",
].join(" ");

export type BackupAskKind = "forbidden" | "now" | "status" | "none";

const HOW_TO = /^(how|where|what|why|which|when|can i|do i|show me)\b/i;

/** What a helper question wants done about shop backups. A how-to stays an explanation. */
export function backupAskKind(text: string): BackupAskKind {
  const q = text.trim();
  if (!q) return "none";
  if (/\b(restore|rollback|prune|deploy)\b/i.test(q) || /\broll back\b/i.test(q) || /\bdelete\b[^.]{0,48}\bbackups?\b/i.test(q)) {
    return "forbidden";
  }
  if (
    /\b(backup status|last backup|backup disk|checksum)\b/i.test(q) ||
    /\bhow full\b/i.test(q) ||
    /\bwhen was the last backup\b/i.test(q)
  ) {
    return "status";
  }
  if (HOW_TO.test(q)) return "none";
  if (/\bbackup now\b/i.test(q) || /\b(take|run|start|make)\b[^.]{0,48}\bbackup\b/i.test(q)) return "now";
  return "none";
}

export function shortUserSlug(raw: string): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
  return slug || "user";
}

/** Label the host job may run. Digits come from the device clock. No zone name. */
export function manualBackupLabel(userSlug: string, now: Date): string {
  const slug = shortUserSlug(userSlug);
  const p = (n: number) => String(n).padStart(2, "0");
  const label = `manual-${slug}-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  if (!BACKUP_LABEL_RE.test(label)) return `manual-user-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return label;
}

export function backupLabelOk(label: string): boolean {
  return BACKUP_LABEL_RE.test(label);
}

export type BackupDiskTone = "ok" | "warn" | "alarm";

/** Same cutoffs as crok doctor: 70 warns, 90 alarms. */
export function backupDiskTone(pct: number): BackupDiskTone {
  if (pct >= 90) return "alarm";
  if (pct >= 70) return "warn";
  return "ok";
}

export function humanBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = n;
  let i = 0;
  while (i < units.length - 1 && value >= 1024) {
    value /= 1024;
    i += 1;
  }
  if (i === 0) return `${Math.round(value)} B`;
  const shown = value.toFixed(1);
  return `${shown} ${units[i]}`;
}

const WHEN_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export type HostBackupStatus = {
  lastAt: string | null;
  sizeBytes: number | null;
  checksumOk: boolean | null;
  kept: number | null;
  diskPct: number | null;
};

function whole(value: unknown, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) return null;
  return value;
}

/** Host status file. A path, URL, or secret-looking string makes the file unusable. */
export function parseHostBackupStatus(raw: string): HostBackupStatus | "empty" | "unavailable" {
  const text = raw.trim();
  if (!text) return "empty";
  if (/[\\/]/.test(text) || /postgres(?:ql)?:\/\//i.test(text) || /\b(password|secret|token)\b/i.test(text)) return "unavailable";
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return "unavailable";
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return "unavailable";
  const row = data as Record<string, unknown>;
  const last = typeof row.lastAt === "string" && WHEN_RE.test(row.lastAt) ? row.lastAt : null;
  if (row.lastAt != null && last == null) return "unavailable";
  const checksum = typeof row.checksumOk === "boolean" ? row.checksumOk : null;
  if (row.checksumOk != null && checksum == null) return "unavailable";
  return {
    lastAt: last,
    sizeBytes: whole(row.sizeBytes, Number.MAX_SAFE_INTEGER),
    checksumOk: checksum,
    kept: whole(row.kept, 1_000_000),
    diskPct: whole(row.diskPct, 100),
  };
}

export type HostBackupResult = { label: string; state: "ok" | "failed"; at: string };

export function parseHostBackupResult(raw: string): HostBackupResult | null {
  const text = raw.trim();
  if (!text || /[\\/]/.test(text) || /\b(password|secret|token)\b/i.test(text)) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  if (typeof row.label !== "string" || !BACKUP_LABEL_RE.test(row.label)) return null;
  if (row.state !== "ok" && row.state !== "failed") return null;
  if (typeof row.at !== "string" || !WHEN_RE.test(row.at)) return null;
  return { label: row.label, state: row.state, at: row.at };
}

export function scrubBackupLine(line: string): string {
  return line.replace(/\bUTC\b/g, "").replace(/[ \t]{2,}/g, " ").trim();
}

export function backupStatusLines(status: HostBackupStatus, formatWhen: (d: Date) => string): string[] {
  const when = status.lastAt ? scrubBackupLine(formatWhen(new Date(status.lastAt))) : "";
  const lines = [
    when ? `Last backup: ${when}.` : "Last backup: not recorded.",
    status.sizeBytes == null ? "Size: not recorded." : `Size: ${humanBytes(status.sizeBytes)}.`,
    status.checksumOk == null ? "Checksum verified: not recorded." : `Checksum verified: ${status.checksumOk ? "yes" : "no"}.`,
    status.kept == null ? "Kept: not recorded." : `Kept: ${status.kept}.`,
    status.diskPct == null
      ? "Backup disk: not recorded."
      : `Backup disk: ${status.diskPct}% (${backupDiskTone(status.diskPct)}).`,
  ];
  return lines.map(scrubBackupLine);
}

export type BackupRequestDecision =
  | { ok: false; confirm: true; message: string }
  | { ok: false; confirm?: false; message: string }
  | { ok: true; label: string; message: string; sentence: string };

export function decideBackupRequest(opts: {
  operator: boolean;
  confirm: boolean;
  userSlug: string;
  now: Date;
  pending: number;
  lastRequestMs: number | null;
}): BackupRequestDecision {
  if (!opts.operator) return { ok: false, message: BACKUP_OPERATOR_ONLY };
  if (!opts.confirm) return { ok: false, confirm: true, message: BACKUP_CONFIRM };
  if (opts.pending > 0) return { ok: false, message: "A backup is already waiting." };
  if (opts.lastRequestMs != null && opts.now.getTime() - opts.lastRequestMs < BACKUP_GAP_MS) {
    return { ok: false, message: "A backup was requested a few minutes ago. Wait until 10 minutes have passed." };
  }
  const label = manualBackupLabel(opts.userSlug, opts.now);
  if (!backupLabelOk(label)) return { ok: false, message: "That backup label is not valid." };
  return {
    ok: true,
    label,
    message: "A backup was requested. It will show here when it finishes.",
    sentence: `{who} asked for a shop backup ${label}.`,
  };
}

export function backupResultSentence(result: HostBackupResult): string {
  const end = result.state === "ok" ? "finished" : "did not finish";
  return `{who} shop backup ${result.label} ${end}.`;
}

export type BackupSpool = {
  pending(): Promise<number>;
  lastRequestMs(): Promise<number | null>;
  writeRequest(label: string, nowMs: number): Promise<void>;
  readStatus(): Promise<string>;
  readResult(): Promise<string>;
  readNoted(): Promise<string>;
  writeNoted(value: string): Promise<void>;
};

function plainDeviceWhen(d: Date): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const hour24 = d.getHours();
  const hour = hour24 % 12 || 12;
  const minute = String(d.getMinutes()).padStart(2, "0");
  const suffix = hour24 < 12 ? "AM" : "PM";
  return scrubBackupLine(`${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}, ${hour}:${minute} ${suffix}`);
}

async function noteResult(io: BackupSpool, note?: (sentence: string) => Promise<void>) {
  if (!note) return;
  const parsed = parseHostBackupResult(await io.readResult());
  if (!parsed) return;
  const key = `${parsed.label}:${parsed.state}`;
  if ((await io.readNoted()) === key) return;
  await note(backupResultSentence(parsed));
  await io.writeNoted(key);
}

/** Owner/admin answers. io is required so a test can prove a refusal never touches the spool. */
export async function answerBackupAsk(opts: {
  text: string;
  confirm: boolean;
  operator: boolean;
  userSlug: string;
  now?: Date;
  io: BackupSpool;
  formatWhen?: (d: Date) => string;
  note?: (sentence: string) => Promise<void>;
}): Promise<null | { type: "refused" | "confirm" | "answer"; text: string; sourceId: string }> {
  const kind = backupAskKind(opts.text);
  if (kind === "none") return null;
  if (kind === "forbidden") return { type: "refused", text: BACKUP_FORBIDDEN, sourceId: "helper:backup_refused" };
  if (!opts.operator) return { type: "refused", text: BACKUP_OPERATOR_ONLY, sourceId: "helper:backup_refused" };
  const formatWhen = opts.formatWhen ?? plainDeviceWhen;
  if (kind === "status") {
    await noteResult(opts.io, opts.note);
    const parsed = parseHostBackupStatus(await opts.io.readStatus());
    if (parsed === "empty") return { type: "answer", text: BACKUP_NONE_YET, sourceId: "helper:backup_status" };
    if (parsed === "unavailable") return { type: "answer", text: BACKUP_STATUS_UNAVAILABLE, sourceId: "helper:backup_status" };
    return { type: "answer", text: backupStatusLines(parsed, formatWhen).join(" "), sourceId: "helper:backup_status" };
  }
  const now = opts.now ?? new Date();
  let pending = 0;
  let last: number | null = null;
  try {
    pending = await opts.io.pending();
    last = await opts.io.lastRequestMs();
  } catch {
    return { type: "answer", text: BACKUP_NOT_SET_UP, sourceId: "helper:backup_now" };
  }
  const decision = decideBackupRequest({
    operator: true,
    confirm: opts.confirm,
    userSlug: opts.userSlug,
    now,
    pending,
    lastRequestMs: last,
  });
  if (!decision.ok && decision.confirm) return { type: "confirm", text: decision.message, sourceId: "helper:backup_now" };
  if (!decision.ok) return { type: "answer", text: decision.message, sourceId: "helper:backup_now" };
  try {
    await opts.io.writeRequest(decision.label, now.getTime());
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as { code?: string }).code) : "";
    return {
      type: "answer",
      text: code === "EEXIST" ? "A backup is already waiting." : BACKUP_NOT_SET_UP,
      sourceId: "helper:backup_now",
    };
  }
  if (opts.note) await opts.note(decision.sentence);
  return { type: "answer", text: decision.message, sourceId: "helper:backup_now" };
}
