/**
 * Shop backup status and a confirmed "take a backup now" request.
 * The app writes a marker. It does not start the backup itself.
 * The host path unit runs the labeled backup for that marker.
 */
import { mkdir, open, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { canManageAi, type AiViewer } from "@/lib/ai-chat-core";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { formatDeviceDateTime } from "@/lib/clock-time";
import {
  BACKUP_NONE_YET,
  BACKUP_OPERATOR_ONLY,
  answerBackupAsk,
  scrubBackupLine,
  type BackupSpool,
} from "@/lib/helper-backup-core";

export const BACKUP_SPOOL_DIR = "/var/lib/crok/backup-requests";
export const BACKUP_STATUS_FILE = "/var/lib/crok/backup-status.json";

export function hostBackupSpool(
  spoolDir = BACKUP_SPOOL_DIR,
  statusFile = BACKUP_STATUS_FILE,
): BackupSpool {
  const gate = join(spoolDir, "gate");
  const noted = join(spoolDir, "noted");
  const result = join(spoolDir, "result.json");
  return {
    async pending() {
      try {
        const names = await readdir(spoolDir);
        return names.filter((name) => name.endsWith(".request")).length;
      } catch {
        return 0;
      }
    },
    async lastRequestMs() {
      try {
        const raw = await readFile(gate, "utf8");
        const n = Number(raw.trim());
        return Number.isFinite(n) ? n : null;
      } catch {
        return null;
      }
    },
    async writeRequest(label, nowMs) {
      await mkdir(spoolDir, { recursive: true, mode: 0o750 });
      const dest = join(spoolDir, `${label}.request`);
      const handle = await open(dest, "wx", 0o640);
      await handle.writeFile(`${label}\n`);
      await handle.close();
      await writeFile(gate, `${nowMs}\n`, { mode: 0o640 });
    },
    async readStatus() {
      try {
        return await readFile(statusFile, "utf8");
      } catch {
        return "";
      }
    },
    async readResult() {
      try {
        return await readFile(result, "utf8");
      } catch {
        return "";
      }
    },
    async readNoted() {
      try {
        return (await readFile(noted, "utf8")).trim();
      } catch {
        return "";
      }
    },
    async writeNoted(value) {
      await mkdir(spoolDir, { recursive: true, mode: 0o750 });
      const tmp = join(spoolDir, ".noted.tmp");
      await writeFile(tmp, `${value}\n`, { mode: 0o640 });
      await rename(tmp, noted);
    },
  };
}

function formatWhen(d: Date): string {
  return scrubBackupLine(formatDeviceDateTime(d));
}

/** Fills the host spool and the device clock. Role is checked by the caller first. */
export function runBackupAsk(opts: {
  text: string;
  confirm: boolean;
  operator: boolean;
  userSlug: string;
  note?: (sentence: string) => Promise<void>;
}) {
  return answerBackupAsk({ ...opts, io: hostBackupSpool(), formatWhen });
}

async function operatorFor(userId: string): Promise<boolean> {
  const me = await shopAccessFor(userId);
  await shopIdFor(userId);
  const viewer: Pick<AiViewer, "role" | "isOwner" | "isDeveloper"> = {
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
  };
  return canManageAi(viewer);
}

export const getHelperBackupStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const operator = await operatorFor(context.userId);
    if (!operator) throw new Error(BACKUP_OPERATOR_ONLY);
    const answer = await runBackupAsk({
      text: "backup status",
      confirm: false,
      operator: true,
      userSlug: context.userId,
      note: (sentence) => noteChange(context.userId, "backup", sentence),
    });
    return { text: answer?.text ?? BACKUP_NONE_YET };
  });

export const requestHelperBackup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ confirm: z.literal(true) }).parse(input))
  .handler(async ({ context }) => {
    const operator = await operatorFor(context.userId);
    if (!operator) throw new Error(BACKUP_OPERATOR_ONLY);
    const answer = await runBackupAsk({
      text: "take a backup now",
      confirm: true,
      operator: true,
      userSlug: context.userId,
      note: (sentence) => noteChange(context.userId, "backup", sentence),
    });
    if (!answer || answer.type === "confirm") throw new Error(BACKUP_OPERATOR_ONLY);
    if (answer.type === "refused") throw new Error(answer.text);
    return { text: answer.text };
  });
