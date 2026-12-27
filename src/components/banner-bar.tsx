import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NoticeFlip, type NoticeFlipItem } from "@/components/notice-flip";
import { useClientNow } from "@/components/use-client-now";
import { getBannerStrip, muteNotice } from "@/lib/banners";
import type { Severity } from "@/lib/banners-core";
import { localCalendarDay } from "@/lib/clock-time";
import { BANNER_DISMISS_KEY, readDismissed, rememberDismiss } from "@/lib/notice-time";
import {
  NOTICE_ROTATE_MS,
  SHELL_NOTICE_POLL_MS,
  fetchShellNotices,
  inTimesheetHours,
  shellNoticeItems,
  stepNoticeIndex,
  type ShellNotice,
} from "@/lib/shell-notices";

const TONE: Record<Severity, { border: string; background: string; label: string }> = {
  info: { border: "var(--color-info)", background: "color-mix(in srgb, var(--color-info) 18%, var(--color-bg))", label: "Info" },
  warning: { border: "var(--color-warn)", background: "color-mix(in srgb, var(--color-warn) 24%, var(--color-bg))", label: "Warning" },
  critical: { border: "var(--color-danger)", background: "color-mix(in srgb, var(--color-danger) 22%, var(--color-bg))", label: "Critical" },
};

const TIMESHEET_HIDE_KEY = "crok-timesheet-notice-hide";

/** Notices under the header. A patch notice cannot be dismissed. Scheduled banners can. */
export function BannerBar() {
  const qc = useQueryClient();
  const now = useClientNow(SHELL_NOTICE_POLL_MS);
  const day = now ? localCalendarDay(now) : "";
  const notices = useQuery({
    queryKey: ["shell-notices", day],
    queryFn: () => fetchShellNotices(day),
    enabled: Boolean(day),
    refetchInterval: SHELL_NOTICE_POLL_MS,
    refetchIntervalInBackground: true,
    staleTime: 15_000,
  });
  const q = useQuery({
    queryKey: ["banner-strip"],
    queryFn: () => getBannerStrip(),
    refetchInterval: SHELL_NOTICE_POLL_MS,
  });
  const [hidden, setHidden] = useState<number[]>([]);
  const [hideTimesheet, setHideTimesheet] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [paused, setPaused] = useState(false);
  const [index, setIndex] = useState(0);
  const seen = useRef<Set<number> | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  useEffect(() => {
    try {
      setHidden(readDismissed(sessionStorage.getItem(BANNER_DISMISS_KEY)));
      setHideTimesheet(sessionStorage.getItem(TIMESHEET_HIDE_KEY) === "1");
    } catch {
      setHidden([]);
    }
  }, []);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  useEffect(() => {
    if (!q.data) return;
    const ids = q.data.map((banner) => banner.id);
    if (seen.current == null) {
      seen.current = new Set(ids);
      return;
    }
    const added = ids.filter((id) => !seen.current?.has(id));
    for (const id of ids) seen.current.add(id);
    if (added.length) setFresh(new Set(added));
  }, [q.data]);
  const mute = useMutation({
    mutationFn: (data: { kind: "sender" | "type"; key: string }) => muteNotice({ data }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["banner-strip"] });
      void qc.invalidateQueries({ queryKey: ["banner-mutes"] });
    },
  });
  const rows = (q.data ?? []).filter((banner) => !hidden.includes(banner.id));
  const timesheetOn = Boolean(now && inTimesheetHours(now) && notices.data?.timesheetEntered === false && !hideTimesheet);
  const patchOn = notices.data?.patch.on === true;
  const noticesToShow = shellNoticeItems({
    timesheetOn,
    patchOn,
    labGpuOn: notices.data?.labGpu === true,
    banners: rows.map((banner) => ({ id: banner.id, message: banner.message, severity: banner.severity })),
  });
  useEffect(() => {
    if (reduced || paused || noticesToShow.length < 2) return;
    const timer = window.setInterval(() => {
      setIndex((current) => stepNoticeIndex(current, noticesToShow.length, false));
    }, NOTICE_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [reduced, paused, noticesToShow.length]);

  function dismissBanner(id: number) {
    try {
      const next = rememberDismiss(sessionStorage.getItem(BANNER_DISMISS_KEY), id);
      sessionStorage.setItem(BANNER_DISMISS_KEY, next);
      setHidden(readDismissed(next));
    } catch {
      setHidden([...hidden, id]);
    }
  }

  function actionsFor(item: ShellNotice): ReactNode {
    if (item.kind === "patch" || item.kind === "lab") return null;
    if (item.kind === "timesheet") {
      return (
        <button
          type="button"
          className="text-xs underline"
          onClick={() => {
            try {
              sessionStorage.setItem(TIMESHEET_HIDE_KEY, "1");
            } catch {
              /* this browser keeps the line */
            }
            setHideTimesheet(true);
          }}
        >
          Dismiss
        </button>
      );
    }
    const banner = rows.find((row) => row.id === item.bannerId);
    if (!banner) return null;
    return (
      <>
        <button type="button" className="text-xs underline" onClick={() => mute.mutate({ kind: "sender", key: banner.createdBy })}>
          Mute {banner.createdName}
        </button>
        <button type="button" className="text-xs underline" onClick={() => mute.mutate({ kind: "type", key: banner.noticeType })}>
          {banner.noticeType === "timesheet" ? "Mute timesheet notices" : "Mute general notices"}
        </button>
        <button type="button" className="text-xs underline" onClick={() => dismissBanner(banner.id)}>
          Dismiss
        </button>
      </>
    );
  }

  const items: NoticeFlipItem[] = noticesToShow.map((item) => ({
    id: item.id,
    text: item.text,
    tone: TONE[item.tone] ?? TONE.info,
    label: (TONE[item.tone] ?? TONE.info).label,
    className: item.bannerId != null && fresh.has(item.bannerId) ? "crok-pulse" : "",
    actions: actionsFor(item),
  }));

  return (
    <NoticeFlip
      items={items}
      index={index}
      reducedMotion={reduced}
      onPause={setPaused}
    />
  );
}
