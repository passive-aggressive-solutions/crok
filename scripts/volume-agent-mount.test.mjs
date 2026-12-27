// The volume agent must mount datasets in the host namespace, and fail a create that is not mounted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const agent = join(here, "crok-volume-agent.py");
const unit = join(here, "crok-volume-agent.service");
const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;

test("crok-volume-agent.py --self-test", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [agent, "--self-test"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /self-test ok/);
});

test("create and clone do not return success before the host mount check", () => {
  const src = readFileSync(agent, "utf8");
  const job = src.slice(src.indexOf("def do_job("), src.indexOf("\ndef run_scheduled_replicas"));
  const create = job.slice(job.indexOf('if job["kind"] == "create"'), job.indexOf('if have is None and job["kind"]'));
  assert.match(create, /confirm_host_mount\(ds\)/);
  assert.doesNotMatch(create.slice(0, create.indexOf("confirm_host_mount(ds)")), /return True/);
  const restore = job.slice(job.indexOf('if job["kind"] == "restore"'), job.indexOf('if job["kind"] in ("replicate", "move")'));
  assert.match(restore, /return confirm_host_mount\(target\)/);
  assert.match(src, /\[ZFS, "get", "-H", "-o", "value", prop, ds\]/);
  assert.match(src, /zfs_prop\(ds, "mounted"\)/);
  assert.match(src, /\[FIND_MNT, "-n", "-o", "SOURCE,FSTYPE", "-M", mp\]/);
  assert.match(src, /\[ZFS, "mount", ds\]/);
  assert.match(src, /"-F", "\/etc\/ssh\/ssh_config"/);
});

test("the volume agent unit has no private mount namespace", () => {
  const text = readFileSync(unit, "utf8");
  for (const banned of [
    "PrivateTmp", "ProtectHome", "ProtectSystem", "PrivateDevices", "PrivateMounts",
    "ProtectKernelTunables", "ProtectControlGroups", "ReadOnlyPaths", "InaccessiblePaths",
    "ProtectClock", "DeviceAllow", "DevicePolicy", "ProtectKernelModules", "ProtectKernelLogs",
    "ProtectProc", "ProcSubset", "PrivateIPC", "BindPaths", "BindReadOnlyPaths",
    "TemporaryFileSystem", "MountFlags", "ReadWritePaths", "ExecPaths", "NoExecPaths",
    "RootDirectory", "RootImage",
  ]) {
    assert.doesNotMatch(text, new RegExp(`^${banned}=`, "m"), banned);
  }
  assert.match(text, /^RestrictNamespaces=yes$/m);
  assert.match(text, /^NoNewPrivileges=yes$/m);
  assert.match(text, /^ProtectHostname=yes$/m);
  assert.match(text, /^Type=oneshot$/m);
  assert.doesNotMatch(text, /^ProtectClock=/m);
  assert.doesNotMatch(text, /^DeviceAllow=/m);
  assert.doesNotMatch(text, /^DevicePolicy=/m);
});
