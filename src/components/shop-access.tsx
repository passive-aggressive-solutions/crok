import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { dialogHost, paneFrameFromElement, viewportBox } from "@/lib/ui/pane-frame";
import { HelpAnchor } from "@/components/help-anchor";
import { MajorStepUp } from "@/components/major-step-up";
import { MeritMarks } from "@/components/merit-badge";
import { PeopleImport } from "@/components/people-import";
import { issueEmployeeInvite } from "@/lib/auth/invite";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { SupervisorPicker } from "@/components/supervisor-picker";
import { MutationStatus, SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { listSupervisors, setManagerFlag } from "@/lib/approvals";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import type { Employee } from "@/lib/access";
import { listDeveloperFlags, setDeveloperFlag } from "@/lib/user-flags";
import { developerDialogBox } from "@/lib/user-flags-core";
import { DEACTIVATE_CONFIRM, employeeNameSave, inviteEmployeeId, inviteSentText } from "@/lib/people-roster";
import { listShopMerit, type EarnedBadge } from "@/lib/merit";
import {
  DEFAULT_ROSTER_PREFS,
  ROSTER_SEARCH_MS,
  groupMemberships,
  membershipCount,
  membershipLine,
  parseRosterPrefs,
  reconcilePendingInvites,
  rosterCountText,
  rosterFind,
  rosterPrefsDirty,
  rosterSignIn,
  rosterSlashFocus,
  rosterStorageKey,
  serializeRosterPrefs,
  type RosterFindPerson,
  type RosterPrefs,
} from "@/lib/roster-find";
import {
  accessCategories,
  applyRoleDefaults,
  listEmployees,
  listRoles,
  myAccess,
  setEmployeeActive,
  moveEmployeeFiles,
  upsertEmployee,
} from "@/lib/access";

type PersonTab = "profile" | "access" | "signin";

/** Same tracks on the header and every row. The badge and the count are fixed, so they cannot move Membership, Status, or Manager. */
const ROSTER_COLUMNS =
  "sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_4.75rem_minmax(0,0.9fr)_11rem_2.5rem]";

const PERSON_TABS: { id: PersonTab; label: string }[] = [
  { id: "profile", label: "Profile" },
  { id: "access", label: "Access" },
  { id: "signin", label: "Sign-in" },
];

export function ShopAccess({ hideTitle }: { hideTitle?: boolean }) {
  const qc = useQueryClient();
  const { user } = useCurrentUserState();
  const userId = user?.id ?? "";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("estimator");
  const [prefs, setPrefs] = useState<RosterPrefs>(DEFAULT_ROSTER_PREFS);
  const [appliedQuery, setAppliedQuery] = useState("");
  const [pending, setPending] = useState<number[]>([]);
  const [prefsReady, setPrefsReady] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [tab, setTab] = useState<PersonTab>("profile");
  const searchRef = useRef<HTMLInputElement>(null);
  const loadedFor = useRef("");
  const peopleQ = useQuery({
    queryKey: ["employees"],
    queryFn: () => listEmployees(),
  });
  const meritQ = useQuery({
    queryKey: ["shop-merit"],
    queryFn: () => listShopMerit(),
  });
  const meritByUser = new Map<string, EarnedBadge[]>();
  for (const row of meritQ.data ?? []) meritByUser.set(row.userId, row.badges);
  const rolesQ = useQuery({
    queryKey: ["shop-roles"],
    queryFn: () => listRoles(),
  });
  const accessQ = useQuery({
    queryKey: ["my-access"],
    queryFn: () => myAccess(),
    staleTime: 30_000,
  });
  const supervisorsQ = useQuery({
    queryKey: ["supervisors"],
    queryFn: () => listSupervisors(),
    staleTime: 30_000,
  });
  const people = peopleQ.data ?? [];
  const roles = rolesQ.data ?? [];
  const canEdit = Boolean(accessQ.data?.isOwner || accessQ.data?.isDeveloper);
  const canSetManager = Boolean(
    canEdit || accessQ.data?.role === "admin" || accessQ.data?.role === "owner",
  );
  const flagsQ = useQuery({
    queryKey: ["developer-flags"],
    queryFn: () => listDeveloperFlags(),
  });
  const canSetDeveloper = flagsQ.data?.canEdit === true;
  const developerOn = new Map((flagsQ.data?.flags ?? []).map((row) => [row.userId, row.enabled]));
  const developerCount = (flagsQ.data?.flags ?? []).filter((row) => row.enabled).length;
  const cats = accessCategories(accessQ.data?.moduleStatus);
  const roleOptions = roles.filter((r) => r.slug !== "owner" && r.slug !== "developer");
  const managerKnown = supervisorsQ.data?.ready === true;
  const managerOf = new Map<number, number | null>();
  if (managerKnown) {
    for (const row of supervisorsQ.data?.rows ?? [])
      managerOf.set(Number(row.employeeId), row.supervisorEmployeeId);
  }

  useEffect(() => {
    if (!userId || loadedFor.current === userId) return;
    loadedFor.current = userId;
    const stored = parseRosterPrefs(window.localStorage.getItem(rosterStorageKey(userId)));
    setPrefs(stored.prefs);
    setAppliedQuery(stored.prefs.query);
    setPending(stored.pending);
    setPrefsReady(true);
  }, [userId]);

  useEffect(() => {
    if (!prefsReady || !userId || loadedFor.current !== userId) return;
    window.localStorage.setItem(rosterStorageKey(userId), serializeRosterPrefs(prefs, pending));
  }, [prefsReady, userId, prefs, pending]);

  useEffect(() => {
    const id = window.setTimeout(() => setAppliedQuery(prefs.query), ROSTER_SEARCH_MS);
    return () => window.clearTimeout(id);
  }, [prefs.query]);

  useEffect(() => {
    if (!peopleQ.data) return;
    setPending((ids) => reconcilePendingInvites(ids, peopleQ.data ?? []));
  }, [peopleQ.data]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        !rosterSlashFocus({
          key: event.key,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          targetTag: target?.tagName,
          editable: target?.isContentEditable,
          dialogOpen: openId != null,
        })
      ) {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId]);

  const listed = rosterFind(
    people.map((emp) => ({
      emp,
      id: emp.id,
      name: emp.name,
      email: emp.email,
      role: emp.role,
      active: emp.active,
      isManager: emp.isManager,
      developer: emp.userId ? developerOn.get(emp.userId) === true : false,
      userId: emp.userId,
      invitePending: pending.includes(emp.id),
      managerId: managerKnown ? (managerOf.get(emp.id) ?? null) : null,
      managerKnown,
      access: emp.access,
    })),
    { ...prefs, query: appliedQuery, developer: canSetDeveloper ? prefs.developer : "any" },
    roleLabel,
  );

  const add = useMutation({
    mutationFn: () => upsertEmployee({ data: { name, email, role } }),
    onSuccess: (rows) => {
      qc.setQueryData(["employees"], rows);
      setName("");
      setEmail("");
    },
  });
  const setRoleMut = useMutation({
    mutationFn: (p: { employeeId: number; role: string }) => applyRoleDefaults({ data: p }),
    onSuccess: (rows) => qc.setQueryData(["employees"], rows),
  });
  const setActive = useMutation({
    mutationFn: (p: { id: number; active: boolean }) => setEmployeeActive({ data: p }),
    onSuccess: (rows) => qc.setQueryData(["employees"], rows),
  });
  const [filesNote, setFilesNote] = useState<Record<number, string>>({});
  const moveFiles = useMutation({
    mutationFn: (id: number) => moveEmployeeFiles({ data: { id } }),
    onSuccess: (r, id) => setFilesNote((cur) => ({ ...cur, [id]: r.message })),
    onError: (err, id) =>
      setFilesNote((cur) => ({
        ...cur,
        [id]: err instanceof Error ? err.message : "Could not move the files.",
      })),
  });

  function roleLabel(slug: string) {
    return roles.find((r) => r.slug === slug)?.label ?? slug;
  }

  function patch(partial: Partial<RosterPrefs>) {
    setPrefs((cur) => ({ ...cur, ...partial }));
  }

  function openPerson(id: number) {
    setTab("profile");
    setOpenId(id);
  }

  const open = people.find((emp) => emp.id === openId) ?? null;
  const managerChoices = people
    .filter((emp) => emp.isManager)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name));
  if (
    typeof prefs.manager === "number" &&
    !managerChoices.some((emp) => emp.id === prefs.manager)
  ) {
    const extra = people.find((emp) => emp.id === prefs.manager);
    if (extra) managerChoices.push(extra);
  }
  const roleChoices = roles.slice();
  if (prefs.role && !roleChoices.some((item) => item.slug === prefs.role)) {
    roleChoices.push({ slug: prefs.role, label: prefs.role, isSystem: false, defaults: {} });
  }

  return (
    <div>
      {hideTitle ? null : (
        <h2 className="font-display text-xl font-semibold tracking-tight">People</h2>
      )}
      <p
        className={hideTitle ? "max-w-2xl text-sm text-muted" : "mt-1 max-w-2xl text-sm text-muted"}
      >
        Click a person to edit. Inactive closes the door. Drag an Outlook To/Cc list to add many.
      </p>
      <form
        className="mt-4 grid grid-cols-1 items-end gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-12"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canEdit || !name.trim() || !email.trim()) return;
          add.mutate();
        }}
      >
        <HelpAnchor help="people-add">
          <div className="sm:col-span-4">
            <Label htmlFor="e-name">Employee</Label>
            <Input
              id="e-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={!canEdit}
              required
            />
          </div>
        </HelpAnchor>
        <div className="sm:col-span-5">
          <Label htmlFor="e-email">Email (sign-in)</Label>
          <Input
            id="e-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={!canEdit}
            placeholder="user@theshop.com"
          />
        </div>
        <div className="sm:col-span-3">
          <Label htmlFor="e-role">Membership</Label>
          <Select
            id="e-role"
            value={role}
            disabled={!canEdit}
            onChange={(e) => setRole(e.target.value)}
          >
            {roleOptions.map((r) => (
              <option key={r.slug} value={r.slug}>
                {r.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex items-end sm:col-span-12">
          <Button type="submit" disabled={!canEdit || add.isPending}>
            Add employee
          </Button>
        </div>
      </form>
      {add.error ? (
        <p className="mt-2 text-sm text-danger">
          {add.error instanceof Error ? add.error.message : "Could not add"}
        </p>
      ) : null}

      <PeopleImport
        canEdit={Boolean(accessQ.data?.isOwner || accessQ.data?.role === "owner" || accessQ.data?.role === "admin")}
      />

      <div className="mt-4 flex flex-wrap items-end gap-2" data-testid="roster-find">
        <label className="block w-56 max-w-full">
          <span className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-muted">
            Find
          </span>
          <Input
            id="roster-search"
            ref={searchRef}
            data-testid="roster-search"
            value={prefs.query}
            autoComplete="off"
            placeholder="Name or email"
            aria-keyshortcuts="/"
            className="h-9"
            onChange={(e) => patch({ query: e.target.value })}
          />
        </label>
        <RosterFilter
          label="Membership"
          testId="roster-role"
          value={prefs.role}
          onChange={(value) => patch({ role: value })}
        >
          <option value="">Any</option>
          {roleChoices.map((item) => (
            <option key={item.slug} value={item.slug}>
              {item.label}
            </option>
          ))}
        </RosterFilter>
        <RosterFilter
          label="Status"
          testId="roster-status"
          value={prefs.status}
          onChange={(value) => patch({ status: value as RosterPrefs["status"] })}
        >
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="all">All</option>
        </RosterFilter>
        <RosterFilter
          label="Manager"
          testId="roster-manager"
          value={
            prefs.manager === "any"
              ? "any"
              : prefs.manager === "none"
                ? "none"
                : String(prefs.manager)
          }
          onChange={(value) =>
            patch({ manager: value === "any" ? "any" : value === "none" ? "none" : Number(value) })
          }
        >
          <option value="any">Any</option>
          <option value="none">Owner / admin</option>
          {managerChoices.map((emp) => (
            <option key={emp.id} value={emp.id}>
              {emp.name}
            </option>
          ))}
        </RosterFilter>
        <RosterFilter
          label="Is manager"
          testId="roster-is-manager"
          value={prefs.isManager}
          onChange={(value) => patch({ isManager: value as RosterPrefs["isManager"] })}
        >
          <option value="any">Any</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </RosterFilter>
        <RosterFilter
          label="Sign-in"
          testId="roster-signin"
          value={prefs.signIn}
          onChange={(value) => patch({ signIn: value as RosterPrefs["signIn"] })}
        >
          <option value="any">Any</option>
          <option value="login">Has login</option>
          <option value="none">No sign-in</option>
          <option value="pending">Invite pending</option>
        </RosterFilter>
        {canSetDeveloper ? (
          <RosterFilter
            label="Developer"
            testId="roster-developer"
            value={prefs.developer}
            onChange={(value) => patch({ developer: value === "on" ? "on" : "any" })}
          >
            <option value="any">Any</option>
            <option value="on">On</option>
          </RosterFilter>
        ) : null}
        <RosterFilter
          label="Module"
          testId="roster-module"
          value={prefs.moduleId}
          onChange={(value) => patch({ moduleId: value, moduleMin: prefs.moduleMin || "edit" })}
        >
          <option value="">Any access</option>
          {cats.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.label}
            </option>
          ))}
        </RosterFilter>
        {prefs.moduleId ? (
          <RosterFilter
            label="Level"
            testId="roster-module-level"
            value={prefs.moduleMin}
            onChange={(value) => patch({ moduleMin: value as RosterPrefs["moduleMin"] })}
          >
            <option value="view">view+</option>
            <option value="edit">edit+</option>
            <option value="admin">admin</option>
          </RosterFilter>
        ) : null}
        <RosterFilter
          label="Sort"
          testId="roster-sort"
          value={prefs.sort}
          onChange={(value) => patch({ sort: value as RosterPrefs["sort"] })}
        >
          <option value="name">Name</option>
          <option value="role">Membership</option>
          <option value="status">Status</option>
        </RosterFilter>
        <div className="flex h-9 items-center gap-2">
          <p className="text-sm text-muted" data-testid="roster-count">
            {peopleQ.isPending ? "Loading…" : rosterCountText(listed.length, people.length)}
          </p>
          <button
            type="button"
            data-testid="roster-clear"
            className="text-sm text-muted underline-offset-2 hover:text-fg hover:underline disabled:opacity-40"
            disabled={!rosterPrefsDirty(prefs)}
            onClick={() => {
              setPrefs(DEFAULT_ROSTER_PREFS);
              setAppliedQuery("");
            }}
          >
            Clear filters
          </button>
        </div>
      </div>

      <div
        className="mt-3 min-w-0 rounded-xl border border-border"
        data-help="people-list"
        data-testid="roster-list"
      >
        <div
          className={`hidden border-b border-border bg-raised px-3 py-1.5 text-[10px] font-medium uppercase tracking-wide text-muted sm:grid sm:items-center sm:gap-2 ${ROSTER_COLUMNS}`}
          aria-hidden="true"
        >
          <span>Employee</span>
          <span>Membership</span>
          <span>Status</span>
          <span title="Approves their requests. Only someone marked Is manager. Blank: owners and admins.">
            Manager
          </span>
          <span className="sr-only">Flags</span>
          <span className="sr-only">Modules</span>
        </div>
        {peopleQ.isPending ? <p className="px-3 py-4 text-sm text-muted">Loading…</p> : null}
        {peopleQ.isError ? (
          <p className="px-3 py-4 text-sm text-danger">
            {peopleQ.error instanceof Error ? peopleQ.error.message : "Could not load people"}
          </p>
        ) : null}
        {!peopleQ.isPending && listed.length === 0 ? (
          <p className="px-3 py-4 text-sm text-muted">
            {people.length === 0 ? "No one on this roster yet." : "No one matches these filters."}
          </p>
        ) : null}
        <ul>
          {listed.map((row, index) => (
            <RosterRow
              key={row.id}
              emp={row.emp}
              index={index}
              role={roleLabel(row.role)}
              manager={managerText(row.emp, managerKnown, managerOf.get(row.id) ?? null, people)}
              developer={row.developer}
              signIn={rosterSignIn(row)}
              modules={membershipCount(row.access, cats)}
              modulesTitle={membershipLine(row.access, cats)}
              onOpen={openPerson}
            />
          ))}
        </ul>
      </div>
      {setActive.error ? (
        <p className="mt-2 text-sm text-danger">
          {setActive.error instanceof Error ? setActive.error.message : "Could not update"}
        </p>
      ) : null}
      {open ? (
        <PersonDialog
          emp={open}
          people={people}
          tab={tab}
          onTab={setTab}
          canEdit={canEdit}
          canSetManager={canSetManager}
          canSetDeveloper={canSetDeveloper}
          developer={open.userId ? developerOn.get(open.userId) === true : false}
          viewerIsOwner={flagsQ.data?.viewerIsOwner === true}
          selfId={flagsQ.data?.selfUserId ?? ""}
          developerCount={developerCount}
          roleOptions={roleOptions}
          roleLabel={roleLabel}
          cats={cats}
          badges={open.userId ? (meritByUser.get(open.userId) ?? []) : []}
          filesNote={filesNote[open.id] ?? ""}
          movePending={moveFiles.isPending}
          invitePending={pending.includes(open.id)}
          flagsPending={flagsQ.isPending}
          index={listed.findIndex((row) => row.id === open.id)}
          total={listed.length}
          onClose={() => setOpenId(null)}
          onStep={(delta) => {
            const index = listed.findIndex((row) => row.id === open.id);
            const next = listed[index + delta];
            if (next) setOpenId(next.id);
          }}
          onRole={(role) => setRoleMut.mutate({ employeeId: open.id, role })}
          onActive={(active) => setActive.mutate({ id: open.id, active })}
          onMove={() => moveFiles.mutate(open.id)}
          onInviteSent={(id) => setPending((ids) => (ids.includes(id) ? ids : [...ids, id]))}
        />
      ) : null}
    </div>
  );
}

function managerText(
  emp: Employee,
  known: boolean,
  managerId: number | null,
  people: Employee[],
): string {
  if (emp.role === "owner") return "—";
  if (!known) return "…";
  if (managerId == null) return "Owner / admin";
  return people.find((person) => person.id === managerId)?.name ?? "Owner / admin";
}

function RosterFilter({
  label,
  testId,
  value,
  onChange,
  children,
}: {
  label: string;
  testId: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="block w-fit max-w-full">
      <span className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-muted">
        {label}
      </span>
      <Select
        aria-label={label}
        data-testid={testId}
        className="h-9 w-auto min-w-[7.5rem] max-w-[12rem]"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </Select>
    </label>
  );
}

function RosterRow({
  emp,
  index,
  role,
  manager,
  developer,
  signIn,
  modules,
  modulesTitle,
  onOpen,
}: {
  emp: Employee;
  index: number;
  role: string;
  manager: string;
  developer: boolean;
  signIn: "login" | "none" | "pending";
  modules: number;
  modulesTitle: string;
  onOpen: (id: number) => void;
}) {
  return (
    <li className="border-b border-border last:border-b-0">
      <button
        type="button"
        data-testid={`roster-row-${emp.id}`}
        data-roster-index={index}
        className={`grid w-full min-w-0 grid-cols-1 gap-0.5 px-3 py-2 text-left text-sm hover:bg-raised focus-visible:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary sm:items-center sm:gap-2 sm:py-1.5 ${ROSTER_COLUMNS}`}
        onClick={() => onOpen(emp.id)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const next = index + (event.key === "ArrowDown" ? 1 : -1);
          const el = document.querySelector(`[data-roster-index="${next}"]`);
          if (el instanceof HTMLButtonElement) el.focus();
        }}
      >
        <span className="min-w-0">
          <span className="block truncate font-medium">{emp.name || "—"}</span>
          <span className="block truncate text-xs text-muted">{emp.email || "—"}</span>
        </span>
        <span className="min-w-0 truncate text-muted sm:text-fg" title={role}>
          {role}
        </span>
        <span className={emp.active ? "min-w-0 truncate text-fg" : "min-w-0 truncate text-muted"}>
          {emp.active ? "Active" : "Inactive"}
        </span>
        <span className="min-w-0 truncate text-muted" title={manager}>
          {manager}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-1 sm:contents">
          <span className="flex min-w-0 flex-wrap items-center gap-1 sm:justify-end">
            {emp.isManager ? (
              <span
                className="inline-flex h-5 shrink-0 items-center rounded-full border border-border px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted"
                title="Is manager"
              >
                Manager
              </span>
            ) : null}
            {developer ? (
              <span
                className="inline-flex h-5 shrink-0 items-center rounded-full border border-border px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted"
                title="Developer flag"
              >
                Developer
              </span>
            ) : null}
            {signIn === "none" ? (
              <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-border px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted">
                No sign-in
              </span>
            ) : null}
            {signIn === "pending" ? (
              <span
                className="inline-flex h-5 shrink-0 items-center rounded-full border border-border px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted"
                title="Invite pending"
              >
                Invite
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center sm:justify-end">
            {modules > 0 ? (
              <span
                className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-border px-1.5 text-[10px] font-medium text-muted"
                title={modulesTitle}
                aria-label={`${modules} modules`}
              >
                {modules}
              </span>
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}

function PersonDialog({
  emp,
  people,
  tab,
  onTab,
  canEdit,
  canSetManager,
  canSetDeveloper,
  developer,
  viewerIsOwner,
  selfId,
  developerCount,
  roleOptions,
  roleLabel,
  cats,
  badges,
  filesNote,
  movePending,
  invitePending,
  flagsPending,
  index,
  total,
  onClose,
  onStep,
  onRole,
  onActive,
  onMove,
  onInviteSent,
}: {
  emp: Employee;
  people: Employee[];
  tab: PersonTab;
  onTab: (tab: PersonTab) => void;
  canEdit: boolean;
  canSetManager: boolean;
  canSetDeveloper: boolean;
  developer: boolean;
  viewerIsOwner: boolean;
  selfId: string;
  developerCount: number;
  roleOptions: { slug: string; label: string }[];
  roleLabel: (slug: string) => string;
  cats: { id: string; label: string }[];
  badges: EarnedBadge[];
  filesNote: string;
  movePending: boolean;
  invitePending: boolean;
  flagsPending: boolean;
  index: number;
  total: number;
  onClose: () => void;
  onStep: (delta: number) => void;
  onRole: (role: string) => void;
  onActive: (active: boolean) => void;
  onMove: () => void;
  onInviteSent: (employeeId: number) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const groups = groupMemberships(emp.access, cats);
  const viewOnly = !canEdit && !canSetManager && !canSetDeveloper;
  useEffect(() => {
    panelRef.current?.focus();
  }, [emp.id]);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (document.querySelector("[data-testid='developer-flag-dialog']")) return;
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 p-3 sm:p-6"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="person-dialog-title"
        data-testid="person-dialog"
        tabIndex={-1}
        className="mt-[4vh] flex max-h-[calc(100dvh-1.5rem)] w-full max-w-xl flex-col overflow-y-auto rounded-md border border-border bg-surface shadow-lg outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <button
            type="button"
            data-testid="person-prev"
            className="h-11 rounded-sm border border-border px-2 text-sm disabled:opacity-40"
            disabled={index <= 0}
            onClick={() => onStep(-1)}
          >
            Prev
          </button>
          <div className="min-w-0 flex-1">
            <h2 id="person-dialog-title" className="truncate text-sm font-semibold">
              {emp.name || "Person"}
            </h2>
            <p className="truncate text-xs text-muted">
              {emp.email || "No email"}
              {index >= 0 ? ` · ${index + 1} of ${total}` : ""}
            </p>
          </div>
          <button
            type="button"
            data-testid="person-next"
            className="h-11 rounded-sm border border-border px-2 text-sm disabled:opacity-40"
            disabled={index < 0 || index >= total - 1}
            onClick={() => onStep(1)}
          >
            Next
          </button>
          <button
            type="button"
            className="h-11 rounded-sm px-2 text-sm text-muted hover:text-fg"
            onClick={onClose}
          >
            Close
          </button>
        </div>
        {viewOnly ? <p className="px-3 pt-2 text-xs text-muted">View only</p> : null}
        <div role="tablist" aria-label="Person" className="flex gap-1 border-b border-border px-2">
          {PERSON_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`person-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`person-panel-${item.id}`}
              data-testid={`person-tab-${item.id}`}
              className={
                tab === item.id
                  ? "border-b-2 border-primary px-3 py-2 text-sm font-medium text-fg"
                  : "px-3 py-2 text-sm text-muted"
              }
              onClick={() => onTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div
          key={emp.id}
          role="tabpanel"
          id={`person-panel-${tab}`}
          aria-labelledby={`person-tab-${tab}`}
          className="p-3"
        >
          {tab === "profile" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2 sm:max-w-md">
                <Label htmlFor={`person-name-${emp.id}`}>Name</Label>
                <PersonName emp={emp} canEdit={canEdit} fieldId={`person-name-${emp.id}`} />
              </div>
              <div>
                <Label htmlFor={`person-role-${emp.id}`}>Membership</Label>
                {emp.role === "owner" || emp.role === "developer" ? (
                  <p className="text-sm">{roleLabel(emp.role)}</p>
                ) : (
                  <Select
                    id={`person-role-${emp.id}`}
                    value={emp.role}
                    disabled={!canEdit}
                    onChange={(e) => onRole(e.target.value)}
                  >
                    {roleOptions.map((item) => (
                      <option key={item.slug} value={item.slug}>
                        {item.label}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
              <div>
                <Label htmlFor={`person-status-${emp.id}`}>Status</Label>
                {emp.role === "owner" ? (
                  <p className="text-sm text-muted">Active</p>
                ) : (
                  <Select
                    id={`person-status-${emp.id}`}
                    value={emp.active ? "on" : "off"}
                    disabled={!canEdit}
                    onChange={(e) => {
                      if (e.target.value !== "on" && !window.confirm(DEACTIVATE_CONFIRM)) return;
                      onActive(e.target.value === "on");
                    }}
                  >
                    <option value="on">Active</option>
                    <option value="off">Inactive</option>
                  </Select>
                )}
                {emp.role !== "owner" && !emp.active && canEdit ? (
                  <div className="mt-1">
                    <button
                      type="button"
                      className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline disabled:opacity-50"
                      disabled={movePending}
                      title="Moves their My Files into yours under Transferred/. Logged."
                      onClick={() => {
                        if (
                          window.confirm(
                            `Move ${emp.name}'s My Files into your My Files (Transferred/${emp.name})?`,
                          )
                        )
                          onMove();
                      }}
                    >
                      Move My Files to owner
                    </button>
                    {filesNote ? <p className="text-xs text-muted">{filesNote}</p> : null}
                  </div>
                ) : null}
              </div>
              <div className="sm:col-span-2">
                <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">
                  Manager
                </p>
                <SupervisorPicker emp={emp} people={people} canEdit={canEdit} />
              </div>
              <div>
                <ManagerFlag emp={emp} canSet={canSetManager} />
              </div>
              <div data-testid="merit-column">
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Merit</p>
                <MeritMarks badges={badges} />
              </div>
            </div>
          ) : null}
          {tab === "access" ? (
            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">
                Developer
              </p>
              {flagsPending ? (
                <p className="text-sm text-muted">…</p>
              ) : canSetDeveloper ? (
                <DeveloperFlag
                  emp={emp}
                  enabled={developer}
                  canSet={canSetDeveloper}
                  viewerIsOwner={viewerIsOwner}
                  selfId={selfId}
                  enabledCount={developerCount}
                />
              ) : null}
              <div className="mt-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted">
                  Memberships
                </p>
                {groups.length === 0 ? (
                  <p className="mt-1 text-sm text-muted">No live modules</p>
                ) : (
                  <ul className="mt-1 space-y-2">
                    {groups.map((group) => (
                      <li
                        key={group.level}
                        className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
                      >
                        <span className="text-xs font-medium uppercase tracking-wide text-muted">
                          {group.level}
                        </span>
                        <span className="text-sm">{group.labels.join(", ")}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
          {tab === "signin" ? (
            <div>
              <p className="text-sm">{emp.email || "No email on this person."}</p>
              <p className="mt-1 text-xs text-muted">
                {emp.userId?.trim()
                  ? "Has a sign-in."
                  : invitePending
                    ? "Invite pending."
                    : "No sign-in yet."}
              </p>
              <PersonInvite emp={emp} canEdit={canEdit} onSent={onInviteSent} />
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    dialogHost() ?? document.body,
  );
}

function DeveloperFlag({
  emp,
  enabled,
  canSet,
  viewerIsOwner,
  selfId,
  enabledCount,
}: {
  emp: Employee;
  enabled: boolean;
  canSet: boolean;
  viewerIsOwner: boolean;
  selfId: string;
  enabledCount: number;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ top: 80, bottom: 116, left: 16 });
  if (!canSet) return null;
  if (!emp.userId) return <span className="text-xs text-muted">No sign-in</span>;
  return (
    <>
      <button
        type="button"
        className="h-11 rounded-sm border border-border px-3 text-sm"
        aria-label={`Developer flag for ${emp.name}`}
        data-testid={`developer-flag-${emp.id}`}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchor({ top: rect.top, bottom: rect.bottom, left: rect.left });
          setOpen(true);
        }}
      >
        {enabled ? "On" : "Off"}
      </button>
      {open && typeof document !== "undefined" ? (
        <DeveloperFlagDialog
          emp={emp}
          enabled={enabled}
          viewerIsOwner={viewerIsOwner}
          selfId={selfId}
          enabledCount={enabledCount}
          anchor={anchor}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function dialogViewport(anchor: { left: number; top: number }) {
  if (typeof window === "undefined" || typeof document === "undefined") return { width: 800, height: 700 };
  const hit = document.elementFromPoint(anchor.left, Math.max(0, anchor.top));
  const frame = paneFrameFromElement(hit, viewportBox(window.innerWidth, window.innerHeight));
  return { left: frame.left, top: frame.top, width: frame.width, height: frame.height };
}

function DeveloperFlagDialog({
  emp,
  enabled,
  viewerIsOwner,
  selfId,
  enabledCount,
  anchor,
  onClose,
}: {
  emp: Employee;
  enabled: boolean;
  viewerIsOwner: boolean;
  selfId: string;
  enabledCount: number;
  anchor: { top: number; bottom: number; left: number };
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [grant, setGrant] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [box, setBox] = useState(() => developerDialogBox(anchor, dialogViewport(anchor)));
  const turningOn = !enabled;
  const selfGrant = turningOn && emp.userId === selfId;
  const lastBlock = !turningOn && enabled && enabledCount <= 1 && !viewerIsOwner;
  useEffect(() => {
    function place() {
      setBox(developerDialogBox(anchor, dialogViewport(anchor)));
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const save = useMutation({
    mutationFn: () =>
      setDeveloperFlag({
        data: { userId: emp.userId ?? "", enabled: turningOn, grantId: grant ?? "" },
      }),
    onSuccess: (row) => {
      const noted = majorCommitNote(
        grant,
        row.proof,
        turningOn ? "Developer flag on." : "Developer flag off. Other sessions ended.",
      );
      if (!noted.ok) {
        setNote(noted.text);
        return;
      }
      void qc.invalidateQueries({ queryKey: ["developer-flags"] });
      void qc.invalidateQueries({ queryKey: ["my-access"] });
      onClose();
    },
  });
  const ready = grant !== null && !save.isPending && !selfGrant && !lastBlock;
  return createPortal(
    <div className="fixed inset-0 z-50" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="developer-flag-title"
        data-testid="developer-flag-dialog"
        className="fixed flex flex-col overflow-hidden rounded-md border border-border bg-surface p-3 shadow-lg"
        style={{ top: box.top, left: box.left, width: box.width, maxHeight: box.maxHeight }}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="developer-flag-title" className="text-sm font-semibold">
          Developer flag
        </h2>
        <p className="mt-1 text-sm">
          {turningOn
            ? `Turn the Developer flag on for ${emp.name}. This is separate from Developer Test Mode.`
            : `Turn the Developer flag off for ${emp.name}. Other sessions end now.`}
        </p>
        {selfGrant ? (
          <p className="mt-2 text-sm text-danger">
            You cannot grant the Developer flag to yourself.
          </p>
        ) : null}
        {lastBlock ? (
          <p className="mt-2 text-sm text-danger">Only an owner can turn off the last developer.</p>
        ) : null}
        {!selfGrant && !lastBlock ? (
          <div className="mt-2">
            <MajorStepUp
              action="people.developer"
              scope={emp.userId ?? ""}
              onGrant={setGrant}
              idPrefix={`developer-flag-${emp.id}`}
            />
          </div>
        ) : null}
        {note ? <p className="mt-2 text-sm text-danger">{note}</p> : null}
        {save.isError ? (
          <p className="mt-2 text-sm text-danger">
            {save.error instanceof Error ? save.error.message : "Could not save"}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" disabled={!ready} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : turningOn ? "Turn on" : "Turn off"}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function ManagerFlag({
  emp,
  canSet,
}: {
  emp: { id: number; name: string; isManager: boolean };
  canSet: boolean;
}) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (isManager: boolean) => setManagerFlag({ data: { employeeId: emp.id, isManager } }),
    onSuccess: (_res, isManager) => {
      qc.setQueryData<Employee[]>(["employees"], (rows) =>
        rows?.map((row) => (row.id === emp.id ? { ...row, isManager } : row)),
      );
    },
  });
  return (
    <div>
      <label className="flex min-h-9 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={emp.isManager}
          disabled={!canSet || save.isPending}
          aria-label={`Is manager for ${emp.name}`}
          onChange={(e) => save.mutate(e.target.checked)}
        />
        Is manager
      </label>
      <MutationStatus
        pending={save.isPending}
        error={save.isError}
        success={save.isSuccess}
        onRetry={() => save.mutate(!emp.isManager)}
      />
      {save.isError ? (
        <p className="text-xs text-danger">
          {save.error instanceof Error ? save.error.message : "Could not save"}
        </p>
      ) : null}
    </div>
  );
}

function PersonName({
  emp,
  canEdit,
  fieldId,
}: {
  emp: Employee;
  canEdit: boolean;
  fieldId: string;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(emp.name);
  useEffect(() => {
    setName(emp.name);
  }, [emp.name]);
  const save = useAutoSave({
    value: name,
    saved: emp.name,
    mode: "text",
    enabled: canEdit && name.trim().length > 0,
    onSave: async (next) => {
      const rows = await upsertEmployee({ data: employeeNameSave(emp, next) });
      qc.setQueryData(["employees"], rows);
    },
  });
  const id = fieldId;
  return (
    <div>
      <label htmlFor={id} className="sr-only">
        Name for {emp.email || "this person"}
      </label>
      <Input
        id={id}
        value={name}
        autoComplete="off"
        disabled={!canEdit}
        aria-label={`Name for ${emp.email || "this person"}`}
        data-testid={id}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => {
          if (!name.trim()) setName(emp.name);
          else save.onBlur();
        }}
      />
      {canEdit ? <SaveStatus status={save.status} onRetry={save.retry} /> : null}
      {save.error ? <p className="text-xs text-danger">{save.error}</p> : null}
    </div>
  );
}

/** Invite uses employees.id. A row with no id is not in this shop yet. */
function PersonInvite({
  emp,
  canEdit,
  onSent,
}: {
  emp: Employee;
  canEdit: boolean;
  onSent?: (employeeId: number) => void;
}) {
  if (!canEdit || !emp.email || !emp.active) return null;
  const employeeId = inviteEmployeeId(emp.id);
  if (!employeeId) return <AddAsEmployee emp={emp} />;
  return <InviteLink employeeId={employeeId} onSent={onSent} />;
}

function AddAsEmployee({ emp }: { emp: Employee }) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: () =>
      upsertEmployee({
        data: {
          name: emp.name.trim() || emp.email,
          email: emp.email,
          role: emp.role || "estimator",
        },
      }),
    onSuccess: (rows) => qc.setQueryData(["employees"], rows),
  });
  return (
    <div className="mt-1 text-xs">
      <button
        type="button"
        className="underline underline-offset-4 disabled:opacity-50"
        disabled={add.isPending}
        onClick={() => add.mutate()}
      >
        {add.isPending ? "Adding…" : "Add as employee"}
      </button>
      {add.error ? (
        <p className="text-danger">
          {add.error instanceof Error ? add.error.message : "Could not add"}
        </p>
      ) : null}
    </div>
  );
}

/**
 * C1: the only way a new person gets a password. The button sends employees.id
 * for the current shop. When the mail goes out, the row says who it went to.
 * When mail is off, the one-time link is shown so it can be copied. Sending
 * again replaces the earlier link. A failure shows the error.
 */
function InviteLink({
  employeeId,
  onSent,
}: {
  employeeId: number;
  onSent?: (employeeId: number) => void;
}) {
  const send = useMutation({
    mutationFn: () => issueEmployeeInvite({ data: { employeeId } }),
    onSuccess: () => onSent?.(employeeId),
  });
  const [copied, setCopied] = useState(false);
  const r = send.data;
  return (
    <div className="mt-1 text-xs">
      <button
        type="button"
        className="underline underline-offset-4 disabled:opacity-50"
        disabled={send.isPending}
        onClick={() => {
          setCopied(false);
          send.mutate();
        }}
      >
        {send.isPending ? "Making link…" : r ? "Send a new invite" : "Send set-password invite"}
      </button>
      {r?.emailed ? (
        <p className="mt-1 text-fg" data-testid="invite-sent">
          {inviteSentText(r.email)}
        </p>
      ) : null}
      {r && !r.emailed ? (
        <div className="mt-1 space-y-1" data-testid="invite-link">
          <p className="text-muted">Copy this link and send it to {r.email}.</p>
          <div className="flex gap-1">
            <input
              readOnly
              className="min-w-0 flex-1 rounded border border-border bg-raised px-1 py-0.5 font-mono"
              value={r.link}
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              type="button"
              className="rounded border border-border px-2"
              onClick={() =>
                navigator.clipboard
                  ?.writeText(r.link)
                  .then(() => setCopied(true))
                  .catch(() => {})
              }
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      ) : null}
      {send.error ? (
        <p className="text-danger" data-testid="invite-error">
          {send.error instanceof Error ? send.error.message : "Could not make the link"}
        </p>
      ) : null}
    </div>
  );
}
