import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Tree } from "@/components/ui/tree";
import { MutationStatus } from "@/components/save/save-status";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { isModuleNotFound } from "@/lib/module-gate";
import { deliveryWord, eventGroup } from "@/lib/manufacturing/notify-core";
import {
  acceptMfgHandoffFile,
  listMfgEventsFile,
  markMfgReadFile,
  readMfgBellFile,
  readMfgNotifySettingsFile,
  saveMfgBrowserFile,
  saveMfgNotifySettingsFile,
} from "@/lib/manufacturing/notify-api";
import { buildFolderTree } from "@/lib/ui/tree";
import { cn } from "@/lib/cn";

type BellData = { unread: number; browser: boolean; items: BellItem[] };
type BellItem = {
  id: number;
  kind: string;
  title: string;
  detail: string;
  href: string;
  mark: string;
  tone: string;
  read: boolean;
  createdAt: string;
};

export function useMfgNotices() {
  return useQuery({
    queryKey: ["mfg-bell"],
    queryFn: () => readMfgBellFile(),
    refetchInterval: 30_000,
    retry: false,
  });
}

function bellData(data: unknown): BellData | null {
  if (!data || typeof data !== "object" || isModuleNotFound(data) || !("items" in data)) return null;
  return data as BellData;
}

/** Shows an opted-in browser notice once per unread item. Call from one always-mounted shell. */
export function useMfgBrowserNotices() {
  const q = useMfgNotices();
  useEffect(() => {
    const data = bellData(q.data);
    if (!data?.browser || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const key = "mfg-browser-shown";
    const shown = new Set((sessionStorage.getItem(key) || "").split(",").filter(Boolean));
    let n = 0;
    for (const item of data.items) {
      if (item.read || shown.has(String(item.id)) || n >= 3) continue;
      shown.add(String(item.id));
      n += 1;
      new Notification(`${item.mark} ${item.tone}`, { body: item.title });
    }
    if (n) sessionStorage.setItem(key, [...shown].slice(-80).join(","));
  }, [q.data]);
}

export function MfgBellButton() {
  const q = useMfgNotices();
  const data = bellData(q.data);
  const [open, setOpen] = useState(false);
  if (!data) return null;
  const unread = data.unread;
  return (
    <div className="relative">
      <button
        type="button"
        data-testid="mfg-bell"
        aria-expanded={open}
        aria-label={unread > 0 ? `${unread} manufacturing notices` : "Manufacturing notices"}
        className="inline-flex h-8 items-center gap-1 rounded-sm px-1.5 hover:bg-raised"
        onClick={() => setOpen((value) => !value)}
      >
        <Bell className="size-4" aria-hidden />
        <span className="text-xs">{unread > 0 ? unread : "Notices"}</span>
      </button>
      {open ? (
        <div className="absolute right-0 z-40 mt-1 w-80 rounded-sm border border-border bg-surface p-2 shadow-lg" data-testid="mfg-bell-list">
          <MfgBellItems items={data.items} />
        </div>
      ) : null}
    </div>
  );
}

export function MfgBellItems({ items }: { items: BellItem[] }) {
  const qc = useQueryClient();
  if (!items.length) return <p className="px-2 py-1 text-sm text-muted">No manufacturing notices</p>;
  return (
    <ul className="flex flex-col gap-1" data-testid="mfg-bell-items">
      {items.slice(0, 8).map((item) => (
        <li key={item.id}>
          <a
            href={item.href}
            className="flex items-start gap-2 rounded-sm px-2 py-1 text-sm hover:bg-raised"
            data-testid={item.kind === "stock.ready_for_wo" ? "mfg-ready-notice" : undefined}
            onClick={() => {
              if (!item.read) void markMfgReadFile({ data: { id: item.id } }).then(() => qc.invalidateQueries({ queryKey: ["mfg-bell"] }));
            }}
          >
            <span className="w-14 shrink-0 text-xs font-medium" aria-hidden>{item.mark} {item.tone}</span>
            <span className="min-w-0">
              <span className="block truncate">{item.title}</span>
              {item.read ? <span className="text-xs text-muted">Read</span> : <span className="text-xs">New</span>}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

type SettingsRow = {
  kind: string;
  label: string;
  on: boolean;
  email: boolean;
  emailAllowed: boolean;
  mark: string;
  tone: string;
};

export function MfgNotifySettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["mfg-notify-settings"], queryFn: () => readMfgNotifySettingsFile(), retry: false });
  const [tab, setTab] = useState("orders");
  const save = useMutation({
    mutationFn: (rows: SettingsRow[]) => saveMfgNotifySettingsFile({ data: { rows: rows.map((row) => ({ kind: row.kind, on: row.on, email: row.email })) } }),
    onSuccess: (next) => {
      if (!isModuleNotFound(next)) qc.setQueryData(["mfg-notify-settings"], next);
    },
  });
  const browser = useMutation({
    mutationFn: (on: boolean) => saveMfgBrowserFile({ data: { on } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mfg-notify-settings"] }),
  });
  if (q.isLoading) return <p className="mt-4 text-sm text-muted">Loading</p>;
  if (!q.data || isModuleNotFound(q.data)) return <p className="mt-4 text-sm text-muted">Not found</p>;
  const view = q.data;
  const groups = [
    ["orders", "Work orders"],
    ["kit", "Kit"],
    ["handoff", "Handoffs"],
    ["routing", "Routing"],
    ["quality", "Quality"],
    ["labels", "Labels"],
  ] as const;
  const shown = groups.some((group) => group[0] === tab) ? tab : "orders";
  const rows = view.rows.filter((row) => eventGroup(row.kind).id === shown);

  function patch(kind: string, next: Partial<SettingsRow>) {
    const rowsNext = view.rows.map((row) => (row.kind === kind ? { ...row, ...next } : row));
    qc.setQueryData(["mfg-notify-settings"], { ...view, rows: rowsNext });
    save.mutate(rowsNext);
  }

  return (
    <section className="mt-8 max-w-3xl rounded-xl border border-border bg-surface p-4" data-help="mfg-notify-settings" data-testid="mfg-notify-settings">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold tracking-tight">Notifications</h2>
        <MutationStatus pending={save.isPending || browser.isPending} error={save.isError || browser.isError} success={save.isSuccess || browser.isSuccess} onRetry={() => save.mutate(view.rows)} />
      </div>
      <p className="mt-1 text-sm text-muted">The bell is always on for an event you keep. Email is only for an approval, a hold, or a late item. Browser notices stay off until you allow them.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={view.browserOptIn}
            onChange={(event) => {
              const on = event.target.checked;
              if (on && typeof Notification !== "undefined") {
                void Notification.requestPermission().then((permission) => browser.mutate(permission === "granted"));
                return;
              }
              browser.mutate(on);
            }}
          />
          Browser notifications
        </label>
        <button
          type="button"
          className="h-8 rounded-sm border border-border bg-surface px-2 text-sm"
          onClick={() => {
            if (typeof Notification === "undefined") return;
            void Notification.requestPermission().then((permission) => browser.mutate(permission === "granted"));
          }}
        >
          Allow notifications in this browser
        </button>
      </div>
      <div role="tablist" aria-label="Notice groups" className="mt-4 flex flex-wrap gap-1">
        {groups.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={shown === id}
            className={cn("h-8 rounded-sm border px-2 text-xs", shown === id ? "border-border bg-bg" : "border-transparent text-muted")}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <ul className="mt-3 flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.kind} className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex min-w-0 items-center gap-2">
              <input type="checkbox" checked={row.on} onChange={(event) => patch(row.kind, { on: event.target.checked })} />
              <span className="w-fit text-sm">{row.mark} {row.tone}</span>
              <span>{row.label}</span>
            </label>
            {row.emailAllowed ? (
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={row.email} onChange={(event) => patch(row.kind, { email: event.target.checked, on: true })} />
                Email
              </label>
            ) : (
              <span className="text-xs text-muted">Bell</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

type EventLeaf = {
  id: number;
  kind: string;
  title: string;
  detail: string;
  href: string;
  status: string;
  subjectKind: string;
  subjectId: string;
  mark: string;
  tone: string;
  label: string;
  createdAt: string;
};

export function MfgEventList({ level }: { level: "view" | "edit" | "admin" }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["mfg-events"], queryFn: () => listMfgEventsFile(), retry: false });
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [when, setWhen] = useState(false);
  useEffect(() => setWhen(true), []);
  if (q.isLoading) return <p className="text-sm text-muted">Loading</p>;
  if (!q.data || isModuleNotFound(q.data)) return <p className="text-sm text-muted">Not found</p>;
  const events = q.data.events as EventLeaf[];
  const folders = ["orders", "kit", "handoff", "routing", "quality", "labels"].map((id) => ({
    id,
    parentId: null as string | null,
    name: id === "orders" ? "Work orders" : id === "kit" ? "Kit" : id === "handoff" ? "Handoffs" : id === "routing" ? "Routing" : id === "quality" ? "Quality" : "Labels",
  }));
  const tree = buildFolderTree(folders, events, { folderId: (row) => eventGroup(row.kind).id, keepEmpty: false });
  const canEdit = level === "edit" || level === "admin";
  return (
    <div data-help="mfg-events" data-testid="mfg-event-list">
      <Tree
        label="Manufacturing events"
        testId="mfg-event-tree"
        roots={tree.roots}
        loose={tree.loose}
        leafId={(row) => String(row.id)}
        leafLabel={(row) => row.title}
        empty="No events yet."
        leafMoreTestId="mfg-event-more"
        onLeafMenu={(point: MenuPoint, row) => {
          const items: ContextMenuItem[] = [
            { id: "open", label: "Open", onSelect: () => { window.location.href = row.href; } },
          ];
          if (canEdit && row.kind === "handoff_sent") {
            items.push({
              id: "accept",
              label: "Accept handoff",
              onSelect: () => {
                void acceptMfgHandoffFile({ data: { handoffId: Number(row.subjectId) } }).then(() => qc.invalidateQueries({ queryKey: ["mfg-events"] }));
              },
            });
          }
          setMenu({ x: point.clientX, y: point.clientY, items });
        }}
        renderLeaf={(row) => (
          <>
            <span className="w-fit text-sm">{row.mark} {row.label || row.tone}</span>
            <span className="min-w-0 flex-1 truncate">{row.title}</span>
            <span className="w-fit text-xs">{deliveryWord(row.status)}</span>
            <span className="w-fit text-xs text-muted">{when ? formatDeviceDateTime(new Date(row.createdAt)) : ""}</span>
          </>
        )}
      />
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="mfg-event-menu" onClose={() => setMenu(null)} /> : null}
    </div>
  );
}
