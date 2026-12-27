import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { audienceError, inAudience, type Query, type RosterPerson } from "./audience.ts";
import { activeBanners, createBanner, isMuted, listMutes, muteBanner } from "./banners-core.ts";
import { APP_MODULES, isCrokModule } from "./modules.ts";
import { headerModules, railCandidates } from "./nav-rail.ts";
import { deviceStamp, localInputToIso, readDismissed, rememberDismiss } from "./notice-time.ts";
import { createSurvey, listSurveys, submitSurvey, surveyResults } from "./surveys-core.ts";

const ada: RosterPerson = { userId: "ada", name: "Ada", role: "estimator", department: "Field" };
const bo: RosterPerson = { userId: "bo", name: "Bo", role: "admin", department: "Accounting" };

describe("audience", () => {
  it("matches everyone, a role, a department, or chosen people", () => {
    const all = { audience: "all" as const, role: "", department: "", people: [] };
    assert.equal(inAudience(ada, all), true);
    assert.equal(audienceError(all), null);
    assert.equal(inAudience(ada, { audience: "role", role: "estimator", department: "", people: [] }), true);
    assert.equal(inAudience(ada, { audience: "role", role: "admin", department: "", people: [] }), false);
    assert.equal(inAudience(ada, { audience: "department", role: "", department: "field", people: [] }), true);
    assert.equal(inAudience(bo, { audience: "department", role: "", department: "field", people: [] }), false);
    assert.equal(inAudience(ada, { audience: "people", role: "", department: "", people: ["bo"] }), false);
    assert.equal(inAudience(bo, { audience: "people", role: "", department: "", people: ["bo"] }), true);
    assert.match(audienceError({ audience: "people", role: "", department: "", people: [] }) ?? "", /person/);
    assert.match(audienceError({ audience: "role", role: " ", department: "", people: [] }) ?? "", /role/);
  });
});

describe("device time and session dismiss", () => {
  it("stamps an instant without a zone label", () => {
    const stamp = deviceStamp("2026-10-02T17:49:00.000Z");
    assert.ok(stamp.length > 0);
    assert.doesNotMatch(stamp, /UTC/i);
    const src = readFileSync(new URL("./notice-time.ts", import.meta.url), "utf8");
    const start = src.indexOf("export function deviceStamp");
    const next = src.indexOf("export function", start + 20);
    assert.doesNotMatch(src.slice(start, next), /timeZone/);
    const iso = localInputToIso("2026-03-02T09:30");
    assert.ok(iso);
    assert.doesNotMatch(iso!, /UTC/i);
    assert.equal(new Date(iso!).getHours(), 9);
  });
  it("remembers a dismissed banner for the session payload", () => {
    assert.deepEqual(readDismissed(null), []);
    assert.deepEqual(readDismissed("nope"), []);
    const next = rememberDismiss(null, 4);
    assert.deepEqual(readDismissed(next), [4]);
    assert.deepEqual(readDismissed(rememberDismiss(next, 4)), [4]);
  });
});

describe("modules menu", () => {
  it("lists Surveys and Banners for a role that has them, and keeps them off the icon rail", () => {
    const ids = APP_MODULES.filter((mod) => !isCrokModule(mod.id) && mod.id !== "chat" && mod.id !== "me" && mod.ready).map((mod) => mod.id);
    assert.ok(ids.includes("surveys"));
    assert.ok(ids.includes("banners"));
    const viewer = { isOwner: false, isDeveloper: false, access: { surveys: "edit", banners: "edit" } };
    const mods = headerModules(viewer);
    assert.ok(mods.some((mod) => mod.id === "surveys" && mod.to === "/surveys"));
    assert.ok(mods.some((mod) => mod.id === "banners" && mod.to === "/banners"));
    assert.equal(railCandidates(mods).some((mod) => mod.id === "surveys" || mod.id === "banners"), false);
    assert.equal(headerModules({ ...viewer, access: {} }).some((mod) => mod.id === "surveys"), false);
  });
});

describe("surveys and banners (PGLite)", () => {
  let q: Query;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table employee_access (
        employee_id int not null,
        module_id text not null,
        access text not null default 'none',
        primary key (employee_id, module_id)
      );
      create table employee_records (
        employee_id int primary key,
        department text not null default ''
      );
      create table shop_roles (
        id serial primary key,
        shop_id text not null,
        slug text not null,
        label text not null,
        is_system boolean not null default false,
        defaults text not null default '{}',
        unique (shop_id, slug)
      );
      create table time_segments (
        id serial primary key,
        user_id text not null,
        work_date date not null
      );
    `);
    await db.exec(`insert into employees (shop_id, user_id, name, role) values ('shop', 'ada', 'Ada', 'estimator'), ('shop', 'bo', 'Bo', 'admin')`);
    await db.exec(`insert into employee_records (employee_id, department) values (1, 'Field'), (2, 'Accounting')`);
    await db.exec(`insert into shop_roles (shop_id, slug, label, defaults) values ('shop', 'viewer', 'Viewer', '{}')`);
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    await db.exec(readFileSync(join(dir, "0175_surveys.sql"), "utf8"));
    await db.exec(readFileSync(join(dir, "0176_banners.sql"), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("stores a named answer with the person and an anonymous one without them", async () => {
    const named = await createSurvey(q, "shop", "bo", "Bo", {
      title: "Lunch",
      anonymous: false,
      audience: "department",
      department: "Field",
      openAt: "2026-03-01T12:00:00.000Z",
      closeAt: "2026-04-01T12:00:00.000Z",
      questions: [
        { kind: "choice", prompt: "Soup?", options: ["Yes", "No"] },
        { kind: "multi", prompt: "Sides", options: ["Bread", "Salad"] },
        { kind: "rating", prompt: "Heat", options: [] },
        { kind: "text", prompt: "Note", options: [] },
      ],
    });
    const now = new Date("2026-03-15T15:00:00.000Z");
    const hidden = await listSurveys(q, "shop", "bo", bo, now);
    assert.equal(hidden.some((item) => item.id === named.id), true);
    const adaView = (await listSurveys(q, "shop", "ada", ada, now)).find((item) => item.id === named.id);
    assert.ok(adaView);
    const ask = (prompt: string) => adaView!.questions.find((question) => question.prompt === prompt)!;
    await submitSurvey(q, "shop", "ada", ada, named.id, [
      { questionId: ask("Soup?").id, value: "Yes" },
      { questionId: ask("Sides").id, value: ["Bread", "Salad"] },
      { questionId: ask("Heat").id, value: "4" },
      { questionId: ask("Note").id, value: "More pepper" },
    ], now);
    const namedResults = await surveyResults(q, "shop", "bo", bo, named.id, now);
    assert.equal(namedResults.anonymous, false);
    assert.equal(namedResults.responses, 1);
    assert.ok(namedResults.questions[0]!.counts.find((row) => row.option === "Yes")?.names.includes("Ada"));
    const anon = await createSurvey(q, "shop", "bo", "Bo", {
      title: "Quiet",
      anonymous: true,
      audience: "all",
      openAt: "2026-03-01T12:00:00.000Z",
      closeAt: "2026-04-01T12:00:00.000Z",
      questions: [{ kind: "text", prompt: "One word", options: [] }],
    });
    const anonCard = (await listSurveys(q, "shop", "ada", ada, now)).find((item) => item.id === anon.id)!;
    await submitSurvey(q, "shop", "ada", ada, anon.id, [{ questionId: anonCard.questions[0]!.id, value: "Fine" }], now);
    const quiet = await surveyResults(q, "shop", "bo", bo, anon.id, now);
    const packed = JSON.stringify(quiet);
    assert.equal(quiet.anonymous, true);
    assert.equal(quiet.questions[0]!.texts[0]!.body, "Fine");
    assert.equal(quiet.questions[0]!.texts[0]!.name, "");
    assert.doesNotMatch(packed, /Ada/);
    assert.doesNotMatch(packed, /"ada"/);
  });

  it("shows a timesheet banner only until time is entered, and honors mutes", async () => {
    const now = new Date("2026-03-10T15:00:00.000Z");
    const made = await createBanner(q, "shop", "bo", "Bo", {
      message: "Timesheet is past the deadline",
      severity: "critical",
      audience: "all",
      startsAt: "2026-03-09T12:00:00.000Z",
      endsAt: "2026-03-20T12:00:00.000Z",
      timesheet: true,
      weekStart: "2026-03-02",
    });
    const before = await activeBanners(q, "shop", "ada", ada, now);
    assert.ok(before.some((banner) => banner.id === made.id && banner.severity === "critical"));
    await q(`insert into time_segments (user_id, work_date) values ('ada', '2026-03-03')`);
    const after = await activeBanners(q, "shop", "ada", ada, now);
    assert.equal(after.some((banner) => banner.id === made.id), false);
    const general = await createBanner(q, "shop", "bo", "Bo", {
      message: "Picnic Friday",
      severity: "info",
      audience: "all",
      startsAt: "2026-03-09T12:00:00.000Z",
      endsAt: "2026-03-20T12:00:00.000Z",
      timesheet: false,
    });
    assert.equal(isMuted({ createdBy: "bo", noticeType: "general" }, [{ kind: "sender", key: "bo" }]), true);
    await muteBanner(q, "shop", "ada", "sender", "bo");
    assert.equal((await activeBanners(q, "shop", "ada", ada, now)).some((banner) => banner.id === general.id), false);
    const mutes = await listMutes(q, "shop", "ada");
    assert.ok(mutes.some((mute) => mute.kind === "sender" && mute.label === "Bo"));
    await muteBanner(q, "shop", "bo", "type", "timesheet");
    const own = await activeBanners(q, "shop", "bo", bo, now);
    assert.equal(own.some((banner) => banner.noticeType === "timesheet"), false);
    assert.ok(own.some((banner) => banner.id === general.id));
  });

  it("grants both modules on saved role defaults", async () => {
    const rows = await q<{ defaults: string }>(`select defaults from shop_roles where slug = 'viewer'`);
    const defaults = JSON.parse(rows[0]!.defaults) as { surveys: string; banners: string };
    assert.equal(defaults.surveys, "edit");
    assert.equal(defaults.banners, "edit");
    const access = await q<{ module_id: string; access: string }>(
      `select module_id, access from employee_access where employee_id = 1 order by module_id`,
    );
    assert.deepEqual(
      access.map((row) => row.module_id),
      ["banners", "surveys"],
    );
    assert.ok(access.every((row) => row.access === "edit"));
  });
});
