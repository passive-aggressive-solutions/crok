import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { LAB_GPU_NOTICE } from "./lab-gpu-core.ts";
import { PATCH_NOTICE_TEXT } from "./patch-notice-core.ts";
import {
  NOTICE_ROTATE_MS,
  SHELL_NOTICE_POLL_MS,
  TIMESHEET_NOTICE_TEXT,
  inTimesheetHours,
  noticeMode,
  shellNoticeItems,
  stepNoticeIndex,
  timeEnteredOn,
  visibleNoticeIndexes,
} from "./shell-notices.ts";

const root = join(import.meta.dirname, "..", "..");
const require = createRequire(import.meta.url);

type FlipProps = {
  items: { id: string; text: string; tone: { border: string; background: string }; actions?: ReactElement }[];
  index: number;
  reducedMotion: boolean;
  onPause: (paused: boolean) => void;
};

describe("shell notices", () => {
  it("limits the timesheet line to weekday afternoons on the device clock", () => {
    assert.equal(TIMESHEET_NOTICE_TEXT, "Please submit your time");
    assert.equal(inTimesheetHours(new Date(2026, 10, 16, 15, 0)), true);
    assert.equal(inTimesheetHours(new Date(2026, 10, 16, 17, 59)), true);
    assert.equal(inTimesheetHours(new Date(2026, 10, 16, 14, 59)), false);
    assert.equal(inTimesheetHours(new Date(2026, 10, 16, 18, 0)), false);
    assert.equal(inTimesheetHours(new Date(2026, 10, 15, 16, 0)), false);
    const src = readFileSync(new URL("./shell-notices.ts", import.meta.url), "utf8");
    const start = src.indexOf("export function inTimesheetHours");
    const next = src.indexOf("export function", start + 20);
    assert.doesNotMatch(src.slice(start, next), /timeZone/);
  });

  it("shows the patch line at any hour and flips only when more than one line is up", () => {
    const patchOnly = shellNoticeItems({ timesheetOn: false, patchOn: true, banners: [] });
    assert.deepEqual(patchOnly.map((item) => item.text), [PATCH_NOTICE_TEXT]);
    assert.equal(noticeMode(patchOnly.length, false), "static");
    assert.deepEqual(visibleNoticeIndexes(1, 4, false), [0]);
    const both = shellNoticeItems({
      timesheetOn: true,
      patchOn: true,
      banners: [{ id: 4, message: "Picnic Friday", severity: "info" }],
    });
    assert.deepEqual(both.map((item) => item.id), ["patch", "timesheet", "banner-4"]);
    assert.equal(noticeMode(both.length, false), "flip");
    assert.deepEqual(visibleNoticeIndexes(both.length, 0, false), [0]);
    assert.deepEqual(visibleNoticeIndexes(both.length, 1, false), [1]);
    assert.deepEqual(visibleNoticeIndexes(both.length, 3, false), [0]);
    assert.equal(noticeMode(both.length, true), "stack");
    assert.deepEqual(visibleNoticeIndexes(both.length, 1, true), [0, 1, 2]);
    assert.equal(stepNoticeIndex(1, both.length, true), 1);
    assert.equal(stepNoticeIndex(1, both.length, false), 2);
    assert.equal(stepNoticeIndex(0, 1, false), 0);
    assert.equal(NOTICE_ROTATE_MS, 5_000);
    assert.equal(SHELL_NOTICE_POLL_MS, 60_000);
    const duplicate = shellNoticeItems({
      timesheetOn: true,
      patchOn: false,
      banners: [{ id: 8, message: TIMESHEET_NOTICE_TEXT, severity: "warning" }],
    });
    assert.equal(duplicate.filter((item) => item.text === TIMESHEET_NOTICE_TEXT).length, 1);
    const lab = shellNoticeItems({
      timesheetOn: true,
      patchOn: false,
      labGpuOn: true,
      banners: [],
    });
    assert.deepEqual(lab.map((item) => item.id), ["lab-gpu", "timesheet"]);
    assert.equal(lab[0]?.text, LAB_GPU_NOTICE);
    assert.equal(noticeMode(lab.length, false), "flip");
    const bar = readFileSync(join(root, "src/components/banner-bar.tsx"), "utf8");
    assert.match(bar, /labGpuOn/);
    assert.match(bar, /item.kind === "lab"/);
  });

  it("answers whether time was entered for the device day", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    try {
      await db.exec(`create table time_segments (id serial primary key, user_id text not null, work_date date not null)`);
      await db.exec(`insert into time_segments (user_id, work_date) values ('ada', '2026-11-16')`);
      const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
      assert.equal(await timeEnteredOn(q, "ada", "2026-11-16"), true);
      assert.equal(await timeEnteredOn(q, "ada", "2026-11-17"), false);
      assert.equal(await timeEnteredOn(q, "ada", "monday"), null);
    } finally {
      await db.close();
    }
  });
});

describe("notice flip", () => {
  let bundleDir = "";
  let Flip: (props: FlipProps) => ReactElement;
  const tone = { border: "#000", background: "#fff" };

  after(() => {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  });

  it("stacks for reduced motion, flips otherwise, and pauses on hover", async () => {
    const rolldownPath = require.resolve("rolldown");
    const rolldownMod = (await import(pathToFileURL(rolldownPath).href)) as {
      rolldown: (options: Record<string, unknown>) => Promise<{
        write: (options: Record<string, unknown>) => Promise<unknown>;
        close: () => Promise<void>;
      }>;
    };
    const cache = join(root, "node_modules", ".cache");
    mkdirSync(cache, { recursive: true });
    bundleDir = mkdtempSync(join(cache, "notice-flip-"));
    const bundle = await rolldownMod.rolldown({
      cwd: root,
      input: join(root, "src/components/notice-flip.tsx"),
      external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
      resolve: { alias: { "@": join(root, "src") } },
    });
    try {
      await bundle.write({ dir: bundleDir, format: "esm", entryFileNames: "notice-flip.mjs" });
    } finally {
      await bundle.close();
    }
    const loaded = (await import(pathToFileURL(join(bundleDir, "notice-flip.mjs")).href)) as {
      NoticeFlip: (props: FlipProps) => ReactElement;
    };
    Flip = loaded.NoticeFlip;
    const html = (node: ReactElement) => renderToString(node);
    const one = html(createElement(Flip, {
      items: [{ id: "patch", text: PATCH_NOTICE_TEXT, tone }],
      index: 0,
      reducedMotion: false,
      onPause: () => undefined,
    }));
    assert.match(one, /data-notice-mode="static"/);
    assert.match(one, /CROK system patch being applied/);
    assert.doesNotMatch(one, /Please submit your time/);
    const flip = html(createElement(Flip, {
      items: [
        { id: "patch", text: PATCH_NOTICE_TEXT, tone },
        { id: "timesheet", text: TIMESHEET_NOTICE_TEXT, tone, actions: createElement("button", { type: "button" }, "Dismiss") },
      ],
      index: 0,
      reducedMotion: false,
      onPause: () => undefined,
    }));
    assert.match(flip, /data-notice-mode="flip"/);
    assert.match(flip, /data-hover-pause/);
    assert.match(flip, /CROK system patch being applied/);
    assert.doesNotMatch(flip, /Please submit your time/);
    assert.doesNotMatch(flip, /Dismiss/);
    const next = html(createElement(Flip, {
      items: [
        { id: "patch", text: PATCH_NOTICE_TEXT, tone },
        { id: "timesheet", text: TIMESHEET_NOTICE_TEXT, tone, actions: createElement("button", { type: "button" }, "Dismiss") },
      ],
      index: 1,
      reducedMotion: false,
      onPause: () => undefined,
    }));
    assert.match(next, /Please submit your time/);
    assert.match(next, /Dismiss/);
    assert.doesNotMatch(next, /CROK system patch being applied/);
    const stack = html(createElement(Flip, {
      items: [
        { id: "patch", text: PATCH_NOTICE_TEXT, tone },
        { id: "timesheet", text: TIMESHEET_NOTICE_TEXT, tone },
      ],
      index: 0,
      reducedMotion: true,
      onPause: () => undefined,
    }));
    assert.match(stack, /data-notice-mode="stack"/);
    assert.match(stack, /CROK system patch being applied/);
    assert.match(stack, /Please submit your time/);
    assert.doesNotMatch(stack, /notice-flip-in/);
    const bar = readFileSync(join(root, "src/components/banner-bar.tsx"), "utf8");
    assert.match(bar, /SHELL_NOTICE_POLL_MS/);
    assert.match(bar, /NOTICE_ROTATE_MS/);
    assert.match(bar, /prefers-reduced-motion: reduce/);
    assert.match(bar, /fetchShellNotices/);
    const flipSrc = readFileSync(join(root, "src/components/notice-flip.tsx"), "utf8");
    assert.match(flipSrc, /onMouseEnter=\{\(\) => onPause\(true\)\}/);
    assert.match(flipSrc, /onMouseLeave=\{\(\) => onPause\(false\)\}/);
  });
});
