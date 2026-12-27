import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AudienceFields } from "@/components/audience-fields";
import { DeviceStamp } from "@/components/device-stamp";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import type { Audience, RosterPerson } from "@/lib/audience";
import { addBanner, getBannerMutes, getBanners, unmuteNotice } from "@/lib/banners";
import type { BannerCard, Severity } from "@/lib/banners-core";
import { localInputToIso, localInputValue, localWeekStart } from "@/lib/notice-time";
import { cn } from "@/lib/cn";

const TABS = [
  ["board", "Scheduled"],
  ["new", "New"],
] as const;

type Tab = (typeof TABS)[number][0];

export function BannersDesk() {
  const [tab, setTab] = useState<Tab>("board");
  const q = useQuery({ queryKey: ["banners"], queryFn: () => getBanners() });
  const canEdit = q.data?.canEdit === true;
  const tabs = canEdit ? TABS : TABS.filter(([id]) => id !== "new");
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="banners-desk">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight">Banners</h1>
          <p className="text-xs text-muted">A notice across the top of CROK.</p>
          {q.data && !canEdit ? <p className="text-xs text-muted">View only</p> : null}
        </div>
        <div role="tablist" aria-label="Banners" data-help="banner-tabs" className="flex gap-1">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={cn(
                "h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium",
                tab === id ? "border-border bg-surface text-fg" : "border-transparent text-muted",
              )}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden">
        {q.isError ? <p className="text-sm text-danger">{q.error instanceof Error ? q.error.message : "Could not load banners."}</p> : null}
        {tab === "board" || !canEdit ? <Board banners={q.data?.banners ?? []} /> : <NewBanner roster={q.data?.roster ?? []} onCreated={() => setTab("board")} />}
      </div>
    </div>
  );
}

function Board({ banners }: { banners: BannerCard[] }) {
  return (
    <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto">
      {banners.length === 0 ? <li className="text-sm text-muted">No banners yet.</li> : null}
      {banners.map((banner) => (
        <li key={banner.id} className="rounded-sm border border-border px-3 py-2 text-sm">
          <p>{banner.message}</p>
          <p className="mt-1 text-xs text-muted">
            {banner.severity === "critical" ? "Critical" : banner.severity === "warning" ? "Warning" : "Info"}
            {" · "}
            {banner.createdName}
            {" · "}
            <DeviceStamp iso={banner.startsAt} /> – <DeviceStamp iso={banner.endsAt} />
            {banner.rule === "timesheet" ? ` · timesheet week ${banner.weekStart}` : ""}
            {banner.live ? " · showing" : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}

function NewBanner({ roster, onCreated }: { roster: RosterPerson[]; onCreated: () => void }) {
  const qc = useQueryClient();
  const [message, setMessage] = useState("");
  const [severity, setSeverity] = useState<Severity>("info");
  const [audience, setAudience] = useState<Audience>("all");
  const [role, setRole] = useState("");
  const [department, setDepartment] = useState("");
  const [people, setPeople] = useState<string[]>([]);
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [timesheet, setTimesheet] = useState(false);
  const [weekStart, setWeekStart] = useState("");
  useEffect(() => {
    const now = new Date();
    setStartsAt(localInputValue(now));
    setEndsAt(localInputValue(new Date(now.getTime() + 24 * 60 * 60 * 1000)));
    setWeekStart(localWeekStart(now));
  }, []);
  const save = useMutation({
    mutationFn: () =>
      addBanner({
        data: {
          message,
          severity,
          audience,
          role,
          department,
          people,
          startsAt: localInputToIso(startsAt) ?? startsAt,
          endsAt: localInputToIso(endsAt) ?? endsAt,
          timesheet,
          weekStart,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["banners"] });
      void qc.invalidateQueries({ queryKey: ["banner-strip"] });
      onCreated();
    },
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        <Label>
          Message
          <Textarea className="mt-1" value={message} onChange={(e) => setMessage(e.target.value)} />
        </Label>
        <Label>
          Color
          <Select
            className="mt-1 max-w-xs"
            value={severity}
            onChange={(e) => setSeverity(e.target.value as Severity)}
          >
            <option value="info">Info</option>
            <option value="warning">Warning</option>
            <option value="critical">Critical</option>
          </Select>
        </Label>
        <AudienceFields
          roster={roster}
          audience={audience}
          role={role}
          department={department}
          people={people}
          onAudience={setAudience}
          onRole={setRole}
          onDepartment={setDepartment}
          onPeople={setPeople}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <Label>
            Starts
            <Input className="mt-1" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </Label>
          <Label>
            Ends
            <Input className="mt-1" type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
          </Label>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={timesheet}
            onChange={(e) => {
              setTimesheet(e.target.checked);
              if (e.target.checked) setSeverity("critical");
            }}
          />
          <span>
            Timesheet rule. Only people who have not entered time for the week, and it clears once they do.
          </span>
        </label>
        {timesheet ? (
          <Label>
            Week starting
            <Input className="mt-1 max-w-xs" type="date" value={weekStart} onChange={(e) => setWeekStart(e.target.value)} />
          </Label>
        ) : null}
      </div>
      <div className="shrink-0 border-t border-border bg-bg py-2">
        <Button type="button" onClick={() => save.mutate()} disabled={save.isPending || !message.trim() || !startsAt || !endsAt}>
          Create banner
        </Button>
        {save.isError ? <p className="mt-1 text-sm text-danger">{save.error instanceof Error ? save.error.message : "Could not create."}</p> : null}
      </div>
    </div>
  );
}

/** Mutes on My settings. Unmute is its own verb. */
export function BannerMutes() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["banner-mutes"], queryFn: () => getBannerMutes() });
  const unmute = useMutation({
    mutationFn: (row: { kind: "sender" | "type"; key: string }) => unmuteNotice({ data: row }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["banner-mutes"] });
      void qc.invalidateQueries({ queryKey: ["banner-strip"] });
    },
  });
  const rows = q.data ?? [];
  return (
    <section className="mt-8 max-w-3xl rounded-xl border border-border bg-surface p-4" data-testid="banner-mutes">
      <h2 className="font-display text-xl font-semibold tracking-tight">Banner mutes</h2>
      <p className="mt-1 text-sm text-muted">Notices you hid from a person or a type. Unmute puts them back.</p>
      {q.isError ? <p className="mt-3 text-sm text-danger">Could not load mutes.</p> : null}
      {!q.isError && rows.length === 0 ? <p className="mt-3 text-sm text-muted">Nothing muted.</p> : null}
      <ul className="mt-3 space-y-2">
        {rows.map((row) => (
          <li key={`${row.kind}:${row.key}`} className="flex items-center justify-between gap-2 text-sm">
            <span>
              {row.kind === "sender" ? "From " : ""}
              {row.label}
            </span>
            <Button type="button" variant="secondary" size="sm" onClick={() => unmute.mutate({ kind: row.kind, key: row.key })}>
              Unmute
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
