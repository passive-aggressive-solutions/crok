import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_TUNING, DRIVERS, TUNING_BOUNDS, TUNING_KEYS, checkTuning, contribution, driverAudit, driversWith,
  processValue, simulate, stepPid, tuningAudit, verdict,
} from "./pid-core.ts";
import { authorizeRoute } from "./route-guards.ts";

const src = (f: string) => readFileSync(join(import.meta.dirname, f), "utf8");

describe("pid-core: step", () => {
  it("defaults equal the v1 constants", () => {
    assert.deepEqual(DEFAULT_TUNING, { sp: 72, kp: 1.1, ki: 0.15, kd: 0.4, iMax: 6, outMax: 100 });
    const mig = readFileSync(join(import.meta.dirname, "../../migrations/0034_pid_tuning_samples.sql"), "utf8");
    for (const v of ["default 72", "default 1.1", "default 0.15", "default 0.4", "default 6", "default 100"]) assert.ok(mig.includes(v), v);
  });

  it("P, I and D follow the textbook form on a fixed timestep", () => {
    const s1 = stepPid({ integral: 0, error: null }, 62, DEFAULT_TUNING);
    assert.equal(s1.error, 10);
    assert.equal(s1.p, 11);
    assert.equal(s1.i, 1.5);
    assert.equal(s1.d, 0, "no derivative kick on the first step");
    assert.equal(s1.output, 12.5);
    const s2 = stepPid(s1.state, 64, DEFAULT_TUNING);
    assert.equal(s2.error, 8);
    assert.equal(s2.d, -0.8);
    assert.equal(s2.state.integral, 18);
  });

  it("PV is 50 plus the plant pull and ignores people rows", () => {
    const drivers = driversWith({});
    const pull = drivers.reduce((s, d) => s + contribution(d), 0);
    assert.equal(processValue(drivers), Math.max(0, Math.min(100, 50 + pull)));
    const withPerson = [...drivers, { id: "person:1:desk", group: "A", label: "Skill", note: "", polarity: 1 as const, fixed: false, weight: 50, magnitude: 10 }];
    assert.equal(processValue(withPerson), processValue(drivers));
  });
});

describe("pid-core: anti-windup", () => {
  it("clamps the integral term to iMax", () => {
    let st = { integral: 0, error: null as number | null };
    let last;
    for (let k = 0; k < 500; k++) { last = stepPid(st, 0, DEFAULT_TUNING); st = last.state; }
    assert.ok(Math.abs(last!.i) <= DEFAULT_TUNING.iMax + 1e-9, String(last!.i));
  });

  it("holds the integral while the output is saturated the same way", () => {
    const t = { ...DEFAULT_TUNING, kp: 3, outMax: 50, iMax: 50 };
    const s = stepPid({ integral: 10, error: 40 }, 20, t);
    assert.equal(s.saturated, true);
    assert.equal(s.state.integral, 10);
    assert.equal(s.output, 50);
  });

  it("recovers fast once the error flips", () => {
    const t = { ...DEFAULT_TUNING, iMax: 6 };
    let st = { integral: 0, error: null as number | null };
    for (let k = 0; k < 200; k++) st = stepPid(st, 0, t).state;
    const back = stepPid(st, 90, t);
    assert.ok(back.output < 0, "a clamped integral cannot keep pushing past the setpoint");
  });
});

describe("pid-core: what-if", () => {
  it("is deterministic and starts from the current state", () => {
    const a = simulate({ integral: 0, error: null }, 60, 60, DEFAULT_TUNING, 24);
    const b = simulate({ integral: 0, error: null }, 60, 60, DEFAULT_TUNING, 24);
    assert.deepEqual(a, b);
    assert.equal(a.length, 24);
    assert.deepEqual(a[0], stepPid({ integral: 0, error: null }, 60, DEFAULT_TUNING));
  });

  it("more gain closes more of the gap in the model", () => {
    const lo = simulate({ integral: 0, error: null }, 60, 60, { ...DEFAULT_TUNING, kp: 0.2, ki: 0 }, 48);
    const hi = simulate({ integral: 0, error: null }, 60, 60, { ...DEFAULT_TUNING, kp: 2.5, ki: 0 }, 48);
    assert.ok(Math.abs(hi.at(-1)!.error) < Math.abs(lo.at(-1)!.error));
  });
});

describe("pid-core: tuning bounds and audit", () => {
  it("accepts defaults and rejects out-of-range or non-numbers", () => {
    assert.equal(checkTuning(DEFAULT_TUNING).ok, true);
    for (const k of TUNING_KEYS) {
      const b = TUNING_BOUNDS[k];
      assert.equal(checkTuning({ ...DEFAULT_TUNING, [k]: b.max + 1 }).ok, false, `${k} high`);
      assert.equal(checkTuning({ ...DEFAULT_TUNING, [k]: b.min - 1 }).ok, false, `${k} low`);
      assert.equal(checkTuning({ ...DEFAULT_TUNING, [k]: Number.NaN }).ok, false, `${k} NaN`);
    }
  });

  it("server schema uses the same bounds", () => {
    const pid = src("pid.ts");
    for (const k of TUNING_KEYS) assert.match(pid, new RegExp(`${k}: z\\.number\\(\\)\\.min\\(TUNING_BOUNDS\\.${k}\\.min\\)\\.max\\(TUNING_BOUNDS\\.${k}\\.max\\)`));
  });

  it("audits only the values that changed, old to new", () => {
    const rows = tuningAudit(DEFAULT_TUNING, { ...DEFAULT_TUNING, kp: 1.4, sp: 75 }, "test");
    assert.deepEqual(rows.map((r) => [r.field, r.old_value, r.new_value]), [["sp", 72, 75], ["kp", 1.1, 1.4]]);
    assert.deepEqual(tuningAudit(DEFAULT_TUNING, DEFAULT_TUNING, ""), []);
    assert.deepEqual(driverAudit("hours", 5, 6), [{ kind: "driver", field: "hours", old_value: 5, new_value: 6, note: "" }]);
    assert.deepEqual(driverAudit("hours", 6, 6), []);
  });

  it("every write path records an audit row", () => {
    const pid = src("pid.ts");
    assert.match(pid, /saveTuning[\s\S]*writeAudit\(sql, audit/);
    for (const fn of ["applyPidTuning", "revertPidTuning", "resetPidTuning"]) {
      const body = pid.slice(pid.indexOf(`export const ${fn}`), pid.indexOf("export const", pid.indexOf(`export const ${fn}`) + 10));
      assert.match(body, /saveTuning\(/, fn);
    }
    const mag = pid.slice(pid.indexOf("export const setPidMagnitude"));
    assert.match(mag, /driverAudit\(/);
    assert.match(mag, /driver\.fixed/);
  });
});

describe("pid-core: verdict", () => {
  it("names the biggest drags and a movable lever", () => {
    const drivers = driversWith({});
    const s = stepPid({ integral: 0, error: null }, processValue(drivers), DEFAULT_TUNING);
    const v = verdict(s, drivers);
    assert.equal(v.action, "add");
    assert.match(v.headline, /below the 72 target/);
    assert.ok(v.reasons.some((r) => r.startsWith("Labor shortage drags")));
    assert.ok(v.reasons.some((r) => r.startsWith("Biggest lever you can move: ")));
    assert.ok(!v.reasons.some((r) => r.includes("lever you can move: Material cost")), "fixed drivers are not levers");
    assert.equal(DRIVERS.length, 15);
  });
});

describe("pid server: read-only view and step schedule", () => {
  const pid = src("pid.ts");
  it("getPid and the view reader never write", () => {
    const view = pid.slice(pid.indexOf("export async function readPidView"), pid.indexOf("export async function runPidStep"));
    const get = pid.slice(pid.indexOf("export const getPid ="), pid.indexOf("export const getPidHistory"));
    const readers = pid.slice(0, pid.indexOf("export async function runPidStep"));
    for (const body of [view, get, readers]) assert.doesNotMatch(body, /\b(insert|update|delete|create|alter)\b/i);
    assert.match(get, /readPidView\(/);
  });

  it("the step is keyed by the hour and idempotent", () => {
    const run = pid.slice(pid.indexOf("export async function runPidStep"), pid.indexOf("async function writeAudit"));
    assert.match(run, /3_600_000/);
    assert.match(run, /on conflict \(ts\) do nothing/);
    assert.match(run, /STEP_HOURS/);
  });

  it("the systemd timer schedules the hourly step", () => {
    const timer = readFileSync(join(import.meta.dirname, "../../packaging/systemd/crok-cron-pid-step.timer"), "utf8");
    assert.match(timer, /OnCalendar=\*-\*-\* \*:00:00/);
    assert.match(timer, /crok-cron@pid-step\.service/);
  });
});

describe("/api/pid-step auth", () => {
  const route = readFileSync(join(import.meta.dirname, "../routes/api/pid-step.ts"), "utf8");
  it("uses the cron secret and an owner-only session check", () => {
    assert.match(route, /cronSecret: process\.env\.CRON_SECRET/);
    assert.match(route, /canEnterCrokpit\(/);
    assert.ok(route.indexOf("deniedResponse") < route.indexOf("runPidStep(await"));
  });

  const CRON = "s3cret-value";
  const req = (auth?: string) => new Request("https://x/api/pid-step", { headers: auth ? { authorization: auth } : {} });
  const owners = new Set(["owner"]);
  const opts = (secret: string | undefined, uid: string | null = null) => ({
    cronSecret: secret, sessionUserId: async () => uid, sessionAllowed: async (id: string) => owners.has(id),
  });
  it("401 anonymous, 401 wrong secret, 401 when no secret is set", async () => {
    assert.deepEqual(await authorizeRoute(req(), opts(CRON)), { ok: false, status: 401 });
    assert.deepEqual(await authorizeRoute(req("Bearer nope"), opts(CRON)), { ok: false, status: 401 });
    assert.deepEqual(await authorizeRoute(req(`Bearer ${CRON}`), opts(undefined)), { ok: false, status: 401 });
  });
  it("ok for the cron secret and the owner; 403 for other signed-in users", async () => {
    assert.deepEqual(await authorizeRoute(req(`Bearer ${CRON}`), opts(CRON)), { ok: true, via: "cron" });
    assert.equal((await authorizeRoute(req(), opts(CRON, "owner"))).ok, true);
    assert.deepEqual(await authorizeRoute(req(), opts(CRON, "staff")), { ok: false, status: 403 });
  });
});
