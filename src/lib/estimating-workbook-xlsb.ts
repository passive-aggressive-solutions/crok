/**
 * .xlsb to .xlsx via LibreOffice, hardened the same way as the offline profiler.
 * Macros stay off, external links are not updated, and each run gets a fresh
 * profile under a private 0700 directory (RAM when /dev/shm can be used).
 * The shop's file name is never passed to LibreOffice.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LO_XCU = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Filter/Import/VBA"><prop oor:name="Load" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Filter/Import/VBA"><prop oor:name="Executable" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Filter/Import/VBA"><prop oor:name="Save" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>1</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="UseDocumentSystemFileLocking" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="UseLocking" oor:op="fuse"><value>false</value></prop></item>
</oor:items>
`;

export function findSoffice(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = (env.CROK_SOFFICE || "").trim();
  if (override) return existsSync(override) ? override : null;
  for (const path of ["/usr/bin/soffice", "/usr/lib/libreoffice/program/soffice", "/opt/libreoffice/program/soffice"]) {
    if (existsSync(path)) return path;
  }
  return null;
}

/** Argv for one conversion. The input basename is always workbook.xlsb. */
export function libreOfficeArgs(soffice: string, profileDir: string, outDir: string, inputPath: string): string[] {
  return [
    soffice,
    `-env:UserInstallation=file://${profileDir}`,
    "--headless",
    "--invisible",
    "--norestore",
    "--nolockcheck",
    "--nodefault",
    "--nologo",
    "--convert-to",
    "xlsx:Calc MS Excel 2007 XML",
    "--outdir",
    outDir,
    inputPath,
  ];
}

/** Proxies are dropped so this conversion does not inherit a network path. */
export function conversionEnv(home: string, tmp: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    PATH: base.PATH || "/usr/bin:/bin",
    HOME: home,
    TMPDIR: tmp,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    SAL_USE_VCLPLUGIN: "svp",
  };
}

export function privateTempBase(): string {
  const probe = join("/dev/shm", `.crok-est-probe-${process.pid}`);
  try {
    mkdirSync(probe, { recursive: true, mode: 0o700 });
    rmSync(probe, { recursive: true, force: true });
    return "/dev/shm";
  } catch {
    return tmpdir();
  }
}

function wipeFile(path: string) {
  try {
    const size = statSync(path).size;
    const fd = openSync(path, constants.O_WRONLY);
    const zeros = Buffer.alloc(64 * 1024);
    let left = size;
    while (left > 0) {
      const n = Math.min(zeros.length, left);
      writeSync(fd, zeros, 0, n);
      left -= n;
    }
    closeSync(fd);
  } catch {
    /* already gone */
  }
  rmSync(path, { force: true });
}

export async function convertXlsbToXlsx(bytes: Uint8Array, timeoutMs = 120_000): Promise<Uint8Array | null> {
  const soffice = findSoffice();
  if (!soffice) return null;
  const root = join(privateTempBase(), `crok-est-${process.pid}-${randomBytes(6).toString("hex")}`);
  const indir = join(root, "in");
  const outdir = join(root, "out");
  const prof = join(root, "profile");
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  const input = join(indir, "workbook.xlsb");
  const out = join(outdir, "workbook.xlsx");
  try {
    for (const dir of [indir, outdir, join(prof, "user"), home, tmp]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(prof, "user", "registrymodifications.xcu"), LO_XCU, { mode: 0o600 });
    writeFileSync(input, bytes, { mode: 0o600 });
    const argv = libreOfficeArgs(soffice, prof, outdir, input);
    const child = spawn(argv[0], argv.slice(1), { env: conversionEnv(home, tmp), stdio: "ignore" });
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(false);
      }, timeoutMs);
      child.on("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on("close", (status) => {
        clearTimeout(timer);
        resolve(status === 0);
      });
    });
    wipeFile(input);
    if (!ok || !existsSync(out)) return null;
    const data = readFileSync(out);
    wipeFile(out);
    return data.byteLength > 0 ? data : null;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
