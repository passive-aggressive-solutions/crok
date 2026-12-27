import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { HelpAnchor } from "@/components/help-anchor";
import { MutationStatus } from "@/components/save/save-status";
import { cn } from "@/lib/cn";
import { listModuleBuilds } from "@/lib/cockpit-build";
import { getModuleStatuses, setModuleStatus } from "@/lib/company";
import { myAccess } from "@/lib/access";
import {
  MODULE_STATUS_LABEL,
  moduleTitle,
  modulesByGroup,
  statusChoices,
  statusDefaultLabel,
  type ModuleStatus,
} from "@/lib/modules";

const BADGE: Record<ModuleStatus, string> = {
  live: "border-ok/40 text-ok",
  beta: "border-warn/50 text-warn",
  in_progress: "border-primary/40 text-primary",
  planned: "border-border text-muted",
  hidden: "border-border text-subtle",
};

const COLLAPSE_KEY = "crok.company-modules.collapsed";

/** Per-user roll-up prefs (read after mount so SSR and first paint agree). */
function useCollapsedSections(storageKey: string) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const ids = JSON.parse(raw) as unknown;
      if (Array.isArray(ids) && ids.every((x) => typeof x === "string")) {
        setCollapsed(new Set(ids));
      }
    } catch {
      /* ignore */
    }
  }, [storageKey]);
  const toggle = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(storageKey, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  return { collapsed, toggle, isOpen: (id: string) => !collapsed.has(id) };
}

export function StatusBadge({ status }: { status: ModuleStatus }) {
  return (
    <span
      data-testid="module-status"
      data-status={status}
      className={cn(
        "inline-flex shrink-0 rounded-full border px-1.5 text-[10px] font-medium uppercase tracking-wider",
        BADGE[status],
      )}
    >
      {MODULE_STATUS_LABEL[status]}
    </span>
  );
}

function Tag({ children }: { children: string }) {
  return (
    <span className="inline-flex shrink-0 rounded-full border border-border px-1.5 text-[10px] text-muted">{children}</span>
  );
}

/**
 * CROKPIT > Company Modules: every module and feature in CROK, its status, where it lives, and
 * the owner's status override (stored in company_module.status). Live and Beta open for people
 * with access; Planned, Hidden and In progress stay developer-only.
 */
export function CockpitModules({ hideChrome = false }: { hideChrome?: boolean } = {}) {
  const qc = useQueryClient();
  const statuses = useQuery({ queryKey: ["module-statuses"], queryFn: () => getModuleStatuses() });
  const access = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const builds = useQuery({ queryKey: ["cockpit-modules"], queryFn: () => listModuleBuilds() });
  const [error, setError] = useState("");
  const { toggle, isOpen } = useCollapsedSections(COLLAPSE_KEY);
  const save = useMutation({
    mutationFn: (v: { id: string; status: ModuleStatus | null }) => setModuleStatus({ data: v }),
    onSuccess: () => {
      setError("");
      void qc.invalidateQueries({ queryKey: ["module-statuses"] });
      void qc.invalidateQueries({ queryKey: ["my-access"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const rows = new Map((statuses.data?.modules ?? []).map((r) => [r.id, r]));
  const canEdit = Boolean(statuses.data?.ready && (access.data?.isOwner || access.data?.isDeveloper));
  const host = builds.data?.find((b) => b.slug === "accounting")?.host;
  const groups = modulesByGroup();

  return (
    <div className={hideChrome ? "grid gap-2" : "grid max-w-5xl gap-3"} data-testid="company-modules" data-help="modules-list">
      {hideChrome ? (
        <p className="text-[11px] leading-snug text-muted">
          Live and Beta open for people whose role grants them. Planned, In progress and Hidden stay off the rail.
          Change a status to override it for the company; Me, CROKPIT and Sandbox are always on.
        </p>
      ) : (
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Company Modules</h1>
          <p className="mt-0.5 max-w-3xl text-xs text-muted">
            Every part of CROK and where it stands. Live and Beta open for people whose role grants them. Planned, In
            progress and Hidden stay off the rail. Change a status to override it for the company; Me, CROKPIT
            and Sandbox are always on. Roll up a group when it is in the way.
          </p>
        </div>
      )}
      {statuses.data && !statuses.data.ready ? (
        <p className="text-xs text-muted">
          Status changes turn on when this change reaches production. The list below shows the built-in statuses.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <MutationStatus pending={save.isPending} success={save.isSuccess} error={Boolean(error)} />
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      {groups.map(({ group, mods }) => {
        const open = isOpen(group.id);
        return (
          <section
            key={group.id}
            data-testid="module-group"
            data-group={group.id}
            className="overflow-hidden rounded-md border border-border bg-surface"
          >
            <h2>
              <button
                type="button"
                aria-expanded={open}
                data-testid="module-group-toggle"
                onClick={() => toggle(group.id)}
                className="flex w-full items-center gap-2 border-b border-border bg-raised px-2.5 py-1.5 text-left hover:bg-border/60"
              >
                <ChevronDown
                  className={cn("size-3.5 shrink-0 text-muted transition-transform", open ? "" : "-rotate-90")}
                  aria-hidden
                />
                <span className="font-display text-[11px] font-semibold uppercase tracking-[0.12em] text-fg">
                  {group.title}
                </span>
                {group.hint ? <span className="truncate text-[10px] text-muted">{group.hint}</span> : null}
                <span className="ml-auto rounded-full border border-border-strong bg-bg px-1.5 text-[10px] font-medium tabular-nums tracking-normal text-muted">
                  {mods.length}
                </span>
              </button>
            </h2>
            {open ? (
              <ul className="divide-y divide-border">
                {mods.map((m) => {
                  const row = rows.get(m.id);
                  const status = row?.status ?? m.status;
                  return (
                    <li
                      key={m.id}
                      data-testid="company-module"
                      data-module={m.id}
                      className="grid gap-x-3 gap-y-1 px-2.5 py-1.5 md:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_9rem] md:items-center"
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <p className="text-sm font-medium leading-tight">{moduleTitle(m)}</p>
                        <StatusBadge status={status} />
                        {m.ownerOnly ? <Tag>Owners</Tag> : null}
                        {row?.overridden ? <Tag>Override</Tag> : null}
                      </div>
                      <div className="min-w-0 text-[11px] leading-snug text-muted">
                        <p className="line-clamp-2">{m.summary}</p>
                        <p className="mt-0.5 truncate">
                          {m.to ? (
                            <Link to={m.to} search={m.search as never} className="underline underline-offset-2">
                              {m.to}
                            </Link>
                          ) : (
                            "No screen yet"
                          )}
                          {m.home ? ` · in ${m.home}` : ""}
                        </p>
                      </div>
                      <div className="w-full md:w-36">
                        <select
                          aria-label={`${moduleTitle(m)} status`}
                          data-testid="module-status-select"
                          className="h-8 w-full rounded-sm border border-border bg-bg px-1.5 text-xs text-fg disabled:opacity-60"
                          value={row?.locked ? "" : row?.overridden ? status : ""}
                          disabled={row?.locked || !canEdit || save.isPending}
                          title={row?.locked ? "Always on" : undefined}
                          onChange={(e) =>
                            save.mutate({ id: m.id, status: (e.target.value || null) as ModuleStatus | null })
                          }
                        >
                          <option value="">{statusDefaultLabel(m.status, Boolean(row?.locked))}</option>
                          {row?.locked
                            ? null
                            : statusChoices(m.id, m.status).map((s) => (
                                <option key={s} value={s}>
                                  {MODULE_STATUS_LABEL[s]}
                                </option>
                              ))}
                        </select>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        );
      })}
      <HelpAnchor help="modules-hosting" className="text-xs text-muted">
        Hosting: Accounting has a container spec on record ({host || "the accounting container"}), but no host has been started. Module
        volumes are on the Volumes tab.
      </HelpAnchor>
    </div>
  );
}
