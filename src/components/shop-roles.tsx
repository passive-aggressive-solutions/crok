import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { HelpAnchor } from "@/components/help-anchor";
import { MutationStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useAssistant } from "@/components/assistant-panel";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import {
  ACCESS_CATEGORIES,
  accessCategories,
  myAccess,
  ACCESS_LEVELS,
  ACCESS_LEVEL_HELP,
  countRolePeople,
  deleteRole,
  getRoleGrants,
  listRoles,
  saveRoleDefaults,
  setRoleGrant,
  upsertRole,
  type AccessLevel,
  type ShopRole,
} from "@/lib/access";
import {
  SCREEN_OBJECTS,
  SCREEN_STAR,
  SCREENS,
  objectKey,
  type ObjectMode,
  type RoleGrants,
} from "@/lib/screens";

const emptyDefaults = (): Record<string, AccessLevel> =>
  Object.fromEntries(ACCESS_CATEGORIES.map((m) => [m.id, "none"])) as Record<string, AccessLevel>;

export function ShopRoles({ hideTitle }: { hideTitle?: boolean }) {
  const qc = useQueryClient();
  const assistant = useAssistant();
  const { setPage } = assistant;
  const rolesQ = useQuery({ queryKey: ["shop-roles"], queryFn: () => listRoles() });
  const accessQ = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const cats = accessCategories(accessQ.data?.moduleStatus);
  const roles = rolesQ.data ?? [];
  const [newLabel, setNewLabel] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, AccessLevel>>(emptyDefaults());
  const [savedDefaults, setSavedDefaults] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const grantsQ = useQuery({
    queryKey: ["role-grants", editing],
    queryFn: () => getRoleGrants({ data: { role: editing! } }),
    enabled: Boolean(editing),
  });
  const peopleQ = useQuery({
    queryKey: ["role-people", editing],
    queryFn: () => countRolePeople({ data: { slug: editing! } }),
    enabled: Boolean(editing),
  });
  const grants: RoleGrants = grantsQ.data ?? { screens: {}, objects: {} };
  const current = roles.find((r) => r.slug === editing);
  const locked = editing === "owner" || editing === "developer";
  const defaultsDirty = JSON.stringify(draft) !== savedDefaults;
  const onRole = Number(peopleQ.data ?? 0);

  useEffect(() => {
    if (locked) setPage({ next: "people" });
    else if (!editing) setPage({ next: "role" });
    else if (defaultsDirty) setPage({ next: "save" });
    else setPage({ next: "people" });
  }, [setPage, editing, defaultsDirty, locked]);

  const create = useMutation({
    mutationFn: (label: string) => upsertRole({ data: { label, defaults: emptyDefaults() } }),
    onSuccess: (rows, label) => {
      qc.setQueryData(["shop-roles"], rows);
      setNewLabel("");
      const made = rows.find((r) => r.label === label && !r.isSystem) ?? rows[rows.length - 1];
      if (made) openRole(made);
    },
  });
  const remove = useMutation({
    mutationFn: (slug: string) => deleteRole({ data: { slug } }),
    onSuccess: (rows) => {
      qc.setQueryData(["shop-roles"], rows);
      if (editing && !rows.some((r) => r.slug === editing)) setEditing(null);
    },
  });
  const save = useMutation({
    mutationFn: (p: { slug: string; defaults: Record<string, AccessLevel>; apply: boolean }) =>
      saveRoleDefaults({ data: p }),
    onSuccess: (res, vars) => {
      qc.setQueryData(["shop-roles"], res.roles);
      qc.setQueryData(["employees"], res.employees);
      setSavedDefaults(JSON.stringify(vars.defaults));
      setNote(
        vars.apply
          ? `Saved. Applied to ${res.applied} ${res.applied === 1 ? "person" : "people"} on this role.`
          : "Saved. Assign or re-pick this role on People to push it.",
      );
    },
  });
  const grant = useMutation({
    mutationFn: (p: { role: string; screenNo: number; objectId: string; mode: "show" | "mask" | "off" }) =>
      setRoleGrant({ data: p }),
    onSuccess: (next, vars) => qc.setQueryData(["role-grants", vars.role], next),
  });

  function openRole(role: ShopRole) {
    const next = { ...emptyDefaults(), ...role.defaults };
    setEditing(role.slug);
    setDraft(next);
    setSavedDefaults(JSON.stringify(next));
    setNote(null);
    setShowAdvanced(false);
  }

  function screenOn(no: number) {
    return grants.screens[no] !== false;
  }

  function objMode(no: number, id: string): ObjectMode {
    return grants.objects[objectKey(no, id)] ?? "show";
  }

  return (
    <div>
      {hideTitle ? null : (
        <h2 className="font-display text-xl font-semibold tracking-tight">Roles</h2>
      )}
      <p className={hideTitle ? "max-w-2xl text-sm text-muted" : "mt-1 max-w-2xl text-sm text-muted"}>
        A role is the default for every live module. Pick Estimator, Engineer, or make one. Hidden modules stay
        off the rail. Only launched modules appear here.
      </p>

      <form
        className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!newLabel.trim()) return;
          create.mutate(newLabel.trim());
        }}
      >
        <HelpAnchor help="roles-new">
          <div className="min-w-[12rem] flex-1">
            <Label htmlFor="role-label">New role</Label>
            <Input
              id="role-label"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Engineer, PM, warehouse…"
            />
          </div>
        </HelpAnchor>
        <Button type="submit" disabled={create.isPending || !newLabel.trim()}>
          {create.isPending ? "Saving…" : "Create role"}
        </Button>
      </form>
      {create.error ? (
        <p className="mt-2 text-sm text-danger">
          {create.error instanceof Error ? create.error.message : "Could not save role"}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-1.5">
        {roles.map((r) => (
          <button
            key={r.slug}
            type="button"
            onClick={() => openRole(r)}
            className={`rounded-full border px-2.5 py-1 text-xs ${
              editing === r.slug
                ? "border-primary bg-primary/15 text-fg"
                : "border-border text-muted hover:text-fg"
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {editing && current ? (
        <div className="mt-4 flex max-h-[calc(100dvh-var(--app-header,6rem)-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-surface">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <p className="text-sm font-medium">{current.label}</p>
          {locked ? (
            <p className="text-sm text-muted">This seat sees every launched module. Nothing to set.</p>
          ) : (
            <>
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted" data-help="roles-tabs">Live modules</p>
              <p className="text-sm text-muted">
                These defaults copy onto an employee when you assign this role. Unlaunched modules stay hidden
                until they go live.
              </p>
              <ul className="space-y-3">
                {cats.map((m) => (
                  <li key={m.id} className="rounded-sm border border-border bg-bg p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium">{m.label}</p>
                      <p className="text-xs text-muted">
                        {ACCESS_LEVEL_HELP[draft[m.id] ?? "none"]}
                      </p>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {ACCESS_LEVELS.map((a) => {
                        const on = (draft[m.id] ?? "none") === a;
                        return (
                          <button
                            key={a}
                            type="button"
                            onClick={() => setDraft((d) => ({ ...d, [m.id]: a }))}
                            className={`rounded-full border px-2.5 py-1 text-xs capitalize ${
                              on ? "border-primary bg-primary/15 text-fg" : "border-border text-muted hover:text-fg"
                            }`}
                          >
                            {a}
                          </button>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>

              {note ? <p className="text-sm text-muted">{note}</p> : null}
              {remove.error ? (
                <p className="text-sm text-danger">
                  {remove.error instanceof Error ? remove.error.message : "Could not delete"}
                </p>
              ) : null}

              <button
                type="button"
                className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? "Hide number masking" : "Advanced: obscure COST / VENDOR / profit numbers"}
              </button>

              {showAdvanced ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[40rem] border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted">
                        <th className="px-2 py-2 font-mono">#</th>
                        <th className="px-2 py-2">Screen</th>
                        <th className="px-2 py-2">Open</th>
                        {SCREEN_OBJECTS.map((o) => (
                          <th key={o.id} className="px-2 py-2">
                            {o.id}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {SCREENS.filter((s) => s.stage === "live").map((s) => (
                        <tr key={s.no} className="border-b border-border">
                          <td className="px-2 py-1.5 font-mono text-xs text-muted">{s.no}</td>
                          <td className="px-2 py-1.5">{s.label}</td>
                          <td className="px-2 py-1.5">
                            <Select
                              className="h-8 text-xs"
                              value={screenOn(s.no) ? "on" : "off"}
                              onChange={(e) =>
                                grant.mutate({
                                  role: editing,
                                  screenNo: s.no,
                                  objectId: SCREEN_STAR,
                                  mode: e.target.value === "on" ? "show" : "off",
                                })
                              }
                            >
                              <option value="on">On</option>
                              <option value="off">Off</option>
                            </Select>
                          </td>
                          {SCREEN_OBJECTS.map((o) => {
                            const applies = s.objects.includes(o.id);
                            if (!applies) {
                              return (
                                <td key={o.id} className="px-2 py-1.5 text-xs text-muted">
                                  —
                                </td>
                              );
                            }
                            return (
                              <td key={o.id} className="px-2 py-1.5">
                                <Select
                                  className="h-8 text-xs"
                                  value={objMode(s.no, o.id)}
                                  onChange={(e) =>
                                    grant.mutate({
                                      role: editing,
                                      screenNo: s.no,
                                      objectId: o.id,
                                      mode: e.target.value as ObjectMode,
                                    })
                                  }
                                >
                                  <option value="show">Show</option>
                                  <option value="mask">Obscure</option>
                                </Select>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <MutationStatus pending={grant.isPending} success={grant.isSuccess} error={grant.isError} />
                    {grant.error ? (
                      <p className="text-sm text-danger">
                        {grant.error instanceof Error ? grant.error.message : "Could not save grant"}
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </>
          )}
          </div>
          {locked ? null : (
            <StickySaveBar
              edge="bottom"
              className="px-4"
              help="roles-save"
              dirty={defaultsDirty}
              pending={save.isPending}
              saveLabel="Save defaults"
              error={save.error instanceof Error ? save.error.message : save.error ? "Could not save" : null}
              onSave={() => {
                if (editing) save.mutate({ slug: editing, defaults: draft, apply: false });
              }}
              onDiscard={() => {
                try {
                  setDraft(JSON.parse(savedDefaults) as Record<string, AccessLevel>);
                } catch {
                  /* keep the draft */
                }
                setNote(null);
              }}
              extra={
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={save.isPending || onRole === 0 || !editing}
                    onClick={() => {
                      if (editing) save.mutate({ slug: editing, defaults: draft, apply: true });
                    }}
                  >
                    Apply to {onRole} {onRole === 1 ? "person" : "people"}
                  </Button>
                  {!current.isSystem ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => remove.mutate(editing)} disabled={remove.isPending}>
                      Delete role
                    </Button>
                  ) : null}
                </>
              }
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
