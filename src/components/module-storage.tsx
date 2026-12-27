import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { MutationStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Input, Label, Select } from "@/components/ui/input";
import { myAccess } from "@/lib/access";
import { getCompany } from "@/lib/company";
import { ChevronDown } from "lucide-react";
import { expectedDataset, moduleSavesFiles } from "@/lib/module-files";
import { missingFileVolumes, volumeCoverageWarning } from "../../scripts/volume-coverage-core.mjs";
import { MODULE_REGISTRY, moduleTitle, modulesByGroup } from "@/lib/modules";
import { cn } from "@/lib/cn";
import { VolumeJobs } from "@/components/volume-jobs";
import { VolumeSnapshotsPanel } from "@/components/volume-snapshots";
import { VolumeReplicationPanel } from "@/components/volume-replication";
import { TenantQuotaPanel } from "@/components/tenant-quota";
import { getStorageTenant } from "@/lib/storage-tenant";
import { addVolume, listVolumes, setModuleVolumes, volumeEnvironment, type StorageVolume } from "@/lib/storage-volumes";
import { VolumeRecords } from "@/components/volume-retire";
import { withoutRetired } from "@/lib/storage-volume-retire-core";
import { datasetFitsInstall, environmentLine, prefixDoctorMessage, readVolumeEnvironment, type VolumeEnvironment } from "@/lib/volume-environment";
import {
  VOLUME_NODES,
  VOLUME_POOLS,
  VOLUME_PURPOSES,
  defaultPool,
  defaultQuotaGb,
  formatBytes,
  needsVolumeWarning,
  poolsForNode,
  suggestedMount,
} from "@/lib/storage-volumes-core";

/** Module storage pieces for CROKPIT > Company Modules (#77). Host create/resize goes through owner-approved volume jobs (volume-jobs.tsx). */
export type SizedModule = { id: string; label: string; size: string };

export function NoVolumeBadge({ dataset }: { dataset?: string }) {
  const title = dataset
    ? `Assign ${dataset} before this module can save a file.`
    : "No disk space mapped yet.";
  return (
    <span data-testid="no-volume" title={title} className="inline-flex shrink-0 rounded-full border border-warn/50 px-1.5 text-[10px] font-medium uppercase tracking-wider text-warn">
      No volume{dataset ? ` · ${dataset}` : ""}
    </span>
  );
}

export function DatabaseOnlyMark() {
  return (
    <span data-testid="database-only" className="inline-flex shrink-0 rounded-full border border-border px-1.5 text-[10px] font-medium uppercase tracking-wider text-muted">
      Database only
    </span>
  );
}

export function volumeLine(v: StorageVolume, hosted = false) {
  if (hosted) return `${v.name} · quota ${formatBytes(v.quotaBytes)} · free ${formatBytes(v.availBytes)} · ${v.status}`;
  const pool = VOLUME_POOLS.find((p) => p.id === v.pool && p.node === v.node)?.label.split(" (")[0] ?? v.pool;
  return `${v.name} · ${v.node} ${pool} · quota ${formatBytes(v.quotaBytes)} · free ${formatBytes(v.availBytes)} · ${v.status}`;
}

/** Volumes mapped to one module, plus a compact assign control only when free volumes exist. */
export function ModuleVolumes(props: { mod: { id: string; volumeIds: number[] }; volumes: StorageVolume[]; taken: Set<number>; onChange: (ids: number[]) => void; hosted?: boolean; env?: VolumeEnvironment | null }) {
  const { mod, volumes, taken, onChange, hosted = false, env = null } = props;
  const mine = mod.volumeIds.map((id) => volumes.find((v) => v.id === id)).filter((v): v is StorageVolume => Boolean(v));
  const free = env ? withoutRetired(volumes).filter((v) => datasetFitsInstall(v.dataset, env) && !taken.has(v.id) && !mod.volumeIds.includes(v.id)) : [];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" data-testid={`module-volumes-${mod.id}`}>
      {mine.map((v) => (
        <span key={v.id} className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-bg px-1.5 py-0.5 text-[11px] leading-tight">
          <span className="truncate" title={hosted ? v.name : `${v.dataset} → ${v.mountPath}`}>{volumeLine(v, hosted)}</span>
          <button type="button" className="shrink-0 text-muted hover:text-danger" aria-label={`Remove ${v.name}`} onClick={() => onChange(mod.volumeIds.filter((id) => id !== v.id))}>×</button>
        </span>
      ))}
      {free.length > 0 ? (
        <Select
          value=""
          aria-label={mine.length ? `Add volume to ${mod.id}` : `Assign volume to ${mod.id}`}
          className="h-7 w-auto min-w-[10rem] max-w-xs shrink-0 py-0 text-[11px]"
          onChange={(e) => {
            const id = Number(e.target.value);
            if (id) onChange([...mod.volumeIds, id]);
          }}
        >
          <option value="">{mine.length ? "Add volume…" : "Assign volume…"}</option>
          {free.map((v) => (
            <option key={v.id} value={v.id}>{volumeLine(v, hosted)}</option>
          ))}
        </Select>
      ) : null}
    </div>
  );
}

/** Record a volume: plan a new one, or adopt one that already exists. No host changes in this phase. */
export function AddVolumeForm({ modules, hosted = false, env = readVolumeEnvironment({}) }: { modules: SizedModule[]; hosted?: boolean; env?: VolumeEnvironment }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"planned" | "adopted">("planned");
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState<(typeof VOLUME_PURPOSES)[number]>("files");
  const [node, setNode] = useState<string>("node2");
  const [pool, setPool] = useState<string>("knox");
  const [dataset, setDataset] = useState("");
  const [mountPath, setMountPath] = useState("");
  const [sizeFrom, setSizeFrom] = useState("shop");
  const [quotaGb, setQuotaGb] = useState(String(defaultQuotaGb("shop")));
  const add = useMutation({
    mutationFn: () => addVolume({ data: { name, node, pool, dataset, mountPath, quotaGb: Number(quotaGb), purpose, mode } }),
    onSuccess: (next) => {
      qc.setQueryData(["storage-volumes"], next);
      setName(""); setDataset(""); setMountPath(""); setOpen(false);
    },
  });
  const pickNode = (n: string) => { setNode(n); setPool(defaultPool(n, purpose)); };
  const pickPurpose = (p: (typeof VOLUME_PURPOSES)[number]) => { setPurpose(p); setPool(defaultPool(node, p)); };
  const pickSize = (moduleId: string) => {
    setSizeFrom(moduleId);
    const size = modules.find((m) => m.id === moduleId)?.size ?? moduleId;
    setQuotaGb(String(defaultQuotaGb(size)));
  };
  const slug = name.trim().toLowerCase() || "name";
  if (!open) {
    return (
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={() => { setMode("planned"); setOpen(true); }}>Add volume</Button>
        {hosted ? null : <Button type="button" variant="secondary" onClick={() => { setMode("adopted"); setOpen(true); }}>Adopt existing</Button>}
      </div>
    );
  }
  return (
    <div className="grid gap-3 rounded-xl border border-border bg-surface px-3 py-3" data-testid="add-volume">
      <p className="text-sm font-medium">{mode === "adopted" ? "Adopt an existing volume" : "Add a volume"}</p>
      <p className="text-xs text-muted">
        {mode === "adopted"
          ? "Records a dataset that already exists on the host. Nothing on the host changes."
          : "Records the plan as 'planned'. Nothing is created on the host until you ask to create it below and the owner approves."}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="vol-name">Name</Label><Input id="vol-name" placeholder="jobs-files" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div><Label htmlFor="vol-purpose">Purpose</Label>
          <Select id="vol-purpose" value={purpose} onChange={(e) => pickPurpose(e.target.value as (typeof VOLUME_PURPOSES)[number])}>
            {VOLUME_PURPOSES.map((p) => <option key={p} value={p}>{p}</option>)}
          </Select></div>
        {hosted ? null : (<>
        <div><Label htmlFor="vol-node">Node</Label>
          <Select id="vol-node" value={node} onChange={(e) => pickNode(e.target.value)}>
            {VOLUME_NODES.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
          </Select></div>
        <div><Label htmlFor="vol-pool">Pool</Label>
          <Select id="vol-pool" value={pool} onChange={(e) => setPool(e.target.value)}>
            {poolsForNode(node).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select></div>
        <div><Label htmlFor="vol-dataset">Dataset path</Label><Input id="vol-dataset" placeholder={`${env.prefix}/${slug}`} value={dataset} onChange={(e) => setDataset(e.target.value)} /></div>
        <div><Label htmlFor="vol-mount">Mount path</Label><Input id="vol-mount" placeholder={suggestedMount(slug)} value={mountPath} onChange={(e) => setMountPath(e.target.value)} /></div>
        </>)}
        <div><Label htmlFor="vol-size">Quota from module size</Label>
          <Select id="vol-size" value={sizeFrom} onChange={(e) => pickSize(e.target.value)}>
            <option value="small">Small (50 GB)</option><option value="shop">Shop (500 GB)</option><option value="catalog">Catalog (2 TB)</option>
            {modules.map((m) => <option key={m.id} value={m.id}>{m.label} ({m.size})</option>)}
          </Select></div>
        <div><Label htmlFor="vol-quota">Quota (GB)</Label><Input id="vol-quota" type="number" min={1} value={quotaGb} onChange={(e) => setQuotaGb(e.target.value)} /></div>
      </div>
      <StickySaveBar
        edge="bottom"
        dirty={name.trim().length > 0}
        pending={add.isPending}
        saveLabel={mode === "adopted" ? "Adopt volume" : "Add volume"}
        discardLabel="Cancel"
        error={add.error ? (add.error as Error).message : null}
        onSave={() => add.mutate()}
        onDiscard={() => setOpen(false)}
      />
    </div>
  );
}

const VOLUME_COLLAPSE_KEY = "crok.company-modules.volumes-collapsed";
const VOLUME_TAB_KEY = "crok.company-modules.volumes-tab";

const VOLUME_TABS = [
  {
    id: "list",
    label: "Volumes",
    help: "These are the disks the shop has written down. Retire only hides a row. It does not erase files.",
  },
  {
    id: "adopt",
    label: "Adopt / Add",
    help: "Add a plan for a new disk, or write down a disk that is already there. Nothing is created until an owner approves it.",
  },
  {
    id: "assign",
    label: "Assign to module",
    help: "Each part of CROK that stores files needs one of these disks. A part that only keeps rows in the database has nothing to assign.",
  },
  {
    id: "snapshots",
    label: "Snapshots",
    help: "A snapshot is a saved picture of a disk. Restore makes a new copy beside it. The disk you use every day is not rolled back.",
  },
  {
    id: "replicate",
    label: "Replicate / Move",
    help: "Nightly copy sends a Nashville snapshot to Atlanta. Move points the volume at another parent and leaves the old dataset for Admin.",
  },
] as const;
type VolumeTab = (typeof VOLUME_TABS)[number]["id"];

function asVolumeTab(raw: string | null): VolumeTab {
  return VOLUME_TABS.some((t) => t.id === raw) ? (raw as VolumeTab) : "list";
}

/** Per-user roll-up prefs for Module volumes (same pattern as Company Modules groups). */
function useCollapsedSections(storageKey: string, defaults: string[] = []) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(defaults));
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
  return { toggle, isOpen: (id: string) => !collapsed.has(id) };
}

export function ModuleVolumeMap({ tabMode = false }: { tabMode?: boolean } = {}) {
  const qc = useQueryClient();
  const access = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const vols = useQuery({ queryKey: ["storage-volumes"], queryFn: () => listVolumes() });
  const company = useQuery({ queryKey: ["company"], queryFn: () => getCompany() });
  const tenant = useQuery({ queryKey: ["storage-tenant"], queryFn: () => getStorageTenant(), staleTime: 30_000 });
  const hosted = Boolean(tenant.data?.hosted);
  const [error, setError] = useState("");
  const { toggle, isOpen } = useCollapsedSections(VOLUME_COLLAPSE_KEY, ["vol-tools", "vol-retired"]);
  const map = useMutation({
    mutationFn: (v: { id: string; volumeIds: number[] }) => setModuleVolumes({ data: { modules: [v] } }),
    onSuccess: (next) => {
      setError("");
      qc.setQueryData(["storage-volumes"], next);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save volumes"),
  });
  const envQ = useQuery({ queryKey: ["volume-environment"], queryFn: () => volumeEnvironment(), staleTime: 30_000 });
  // The browser does not know CROK_ENVIRONMENT. Wait for the server answer so a
  // staging install does not flash the production prefix or offer the wrong volumes.
  const env = envQ.data ?? null;
  const volumes = withoutRetired(vols.data ?? []);
  const doctor = env ? prefixDoctorMessage(env, volumes) : null;
  const coverage =
    vols.isSuccess && access.data?.isOwner && env
      ? volumeCoverageWarning(
          missingFileVolumes(
            volumes.filter((v) => datasetFitsInstall(v.dataset, env)),
            { CROK_ENVIRONMENT: env.environment },
          ),
        )
      : "";
  const idsFor = (id: string) => volumes.filter((v) => v.moduleId === id).map((v) => v.id);
  const canMap = Boolean(access.data?.isOwner || access.data?.isDeveloper || access.data?.access?.storage === "admin");
  const sizeOf = new Map((company.data?.modules ?? []).map((m) => [m.id, m.size]));
  const sized = MODULE_REGISTRY.map((m) => ({ id: m.id, label: moduleTitle(m), size: sizeOf.get(m.id) ?? "shop" }));
  const groups = modulesByGroup().filter((g) => g.mods.length > 0);
  const sectionOpen = tabMode || isOpen("volumes");
  const [volTab, setVolTab] = useState<VolumeTab>("list");
  useEffect(() => {
    try {
      setVolTab(asVolumeTab(localStorage.getItem(VOLUME_TAB_KEY)));
    } catch {
      /* ignore */
    }
  }, []);
  const pickTab = (id: VolumeTab) => {
    setVolTab(id);
    try {
      localStorage.setItem(VOLUME_TAB_KEY, id);
    } catch {
      /* ignore */
    }
  };
  const tabHelp = VOLUME_TABS.find((t) => t.id === volTab)?.help ?? "";
  const denied = <p className="text-xs text-muted">Only the owner or a Storage admin can map or add volumes.</p>;

  const notices = (
    <>
      <p className="text-[11px] leading-snug text-muted">
        Named disk space for modules that save files. A volume belongs to one module. A module that only keeps database
        rows has no assign control. A file-saving module without a volume shows the dataset an owner must assign, and a
        save is refused until that volume is adopted or ready. Adding a volume only records it.
        <span className="mt-1 block" data-testid="volume-environment">{env ? environmentLine(env) : "Checking this install…"}</span>
        {volumes.length && !volumes.some((v) => !v.moduleId) ? (
          <> All volumes are assigned. Use Adopt / Add to record another.</>
        ) : null}
      </p>
      {coverage ? (
        <p className="whitespace-pre-wrap rounded-md border border-warn/50 bg-warn/10 px-2 py-1.5 text-xs text-fg" role="status" data-testid="volume-coverage-banner">
          {coverage}
        </p>
      ) : null}
      {doctor ? (
        <p className="rounded-md border border-warn/50 bg-warn/10 px-2 py-1.5 text-xs text-fg" role="alert" data-testid="volume-prefix-doctor">
          {doctor}
        </p>
      ) : null}
    </>
  );

  const assign = canMap ? (
    <>
          {groups.map(({ group, mods }) => {
            const open = isOpen(`vol-${group.id}`);
            const fileMods = mods.filter((mod) => moduleSavesFiles(mod.id));
            const mapped = fileMods.filter((mod) => idsFor(mod.id).length > 0).length;
            return (
              <div
                key={group.id}
                data-testid="module-volume-group"
                data-group={group.id}
                className="overflow-hidden rounded-md border border-border bg-surface"
              >
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(`vol-${group.id}`)}
                  className="flex w-full items-center gap-2 bg-raised px-2 py-1 text-left hover:bg-border/50"
                >
                  <ChevronDown
                    className={cn("size-3 shrink-0 text-muted transition-transform", open ? "" : "-rotate-90")}
                    aria-hidden
                  />
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{group.title}</span>
                  <span className="ml-auto text-[10px] tabular-nums text-muted">
                    {fileMods.length ? `${mapped}/${fileMods.length} mapped` : "database"}
                  </span>
                </button>
                {open ? (
                  <ul className="divide-y divide-border">
                    {mods.map((m) => {
                      const ids = idsFor(m.id);
                      const saves = moduleSavesFiles(m.id);
                      return (
                        <li
                          key={m.id}
                          className="grid gap-x-2 gap-y-0.5 px-2 py-1 md:grid-cols-[7.5rem_minmax(0,1fr)] md:items-center"
                          data-testid="module-volume-row"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-1">
                            <span className="text-xs font-medium leading-tight">{moduleTitle(m)}</span>
                            {saves ? (
                              vols.data && needsVolumeWarning({ locked: false, volumeCount: ids.length, storesFiles: true }) ? (
                                <NoVolumeBadge dataset={expectedDataset(m.id, "knox", env?.prefix)} />
                              ) : null
                            ) : (
                              <DatabaseOnlyMark />
                            )}
                          </div>
                          {saves ? (
                            <ModuleVolumes
                              mod={{ id: m.id, volumeIds: ids }}
                              volumes={volumes}
                              taken={new Set(volumes.filter((v) => v.moduleId && v.moduleId !== m.id).map((v) => v.id))}
                              onChange={(volumeIds) => map.mutate({ id: m.id, volumeIds })}
                              hosted={hosted}
                              env={env}
                            />
                          ) : (
                            <p className="text-[11px] text-muted">Rows stay in the database.</p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            );
          })}
    </>
  ) : denied;

  const panel =
    volTab === "assign" ? (
      assign
    ) : volTab === "adopt" ? (
      canMap ? (
        <div className="grid gap-3">
          {env ? <AddVolumeForm modules={sized} hosted={hosted} env={env} /> : <p className="text-xs text-muted">Checking this install…</p>}
          <VolumeJobs
            volumes={volumes}
            isOwner={Boolean(access.data?.isOwner)}
            parentLabels={tenant.data?.parentLabels ?? []}
            hosted={hosted}
          />
        </div>
      ) : (
        denied
      )
    ) : volTab === "snapshots" ? (
      canMap ? <VolumeSnapshotsPanel /> : denied
    ) : volTab === "replicate" ? (
      canMap ? <VolumeReplicationPanel volumes={volumes} hosted={hosted} /> : denied
    ) : (
      <div className="grid gap-2">
        {notices}
        {canMap ? (
          <>
            {tenant.data ? <TenantQuotaPanel info={tenant.data} isOwner={Boolean(access.data?.isOwner)} /> : null}
            <VolumeRecords volumes={volumes} isOwner={Boolean(access.data?.isOwner)} />
          </>
        ) : (
          denied
        )}
      </div>
    );

  const tabs = (
    <div className={cn("flex min-h-0 flex-col overflow-hidden", tabMode ? "min-h-0 flex-1" : "max-h-[calc(100dvh-var(--app-header,6rem)-8rem)]")}>
      <div
        role="tablist"
        aria-label="Volumes"
        data-testid="volume-tabs"
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-border pb-px"
      >
        {VOLUME_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`volume-tab-${t.id}`}
            aria-selected={volTab === t.id}
            aria-controls="volume-tab-panel"
            data-testid={`volume-tab-${t.id}`}
            onClick={() => pickTab(t.id)}
            className={cn(
              "h-8 shrink-0 rounded-t-sm border border-b-0 px-3 text-xs font-medium",
              volTab === t.id ? "-mb-px border-border bg-surface text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="shrink-0 px-1 py-2 text-xs text-muted" data-testid="volume-tab-help">{tabHelp}</p>
      <div
        id="volume-tab-panel"
        role="tabpanel"
        aria-labelledby={`volume-tab-${volTab}`}
        className={cn(
          "min-h-0 flex-1",
          volTab === "replicate" ? "flex flex-col overflow-hidden" : "overflow-y-auto",
        )}
      >
        <div className="grid gap-2 pb-2">
          <div className="flex flex-wrap items-center gap-2">
            <MutationStatus pending={map.isPending} success={map.isSuccess} error={map.isError} />
            {error ? (
              <p className="text-sm text-danger" role="alert">
                {error}
              </p>
            ) : null}
          </div>
          {panel}
        </div>
      </div>
    </div>
  );

  if (tabMode) {
    return (
      <section className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="module-storage">
        {tabs}
      </section>
    );
  }

  return (
    <section className="mt-4 grid max-w-5xl gap-2" data-testid="module-storage">
      <div className="overflow-hidden rounded-md border border-border bg-surface">
        <h2>
          <button
            type="button"
            aria-expanded={sectionOpen}
            data-testid="module-volumes-toggle"
            onClick={() => toggle("volumes")}
            className="flex w-full items-center gap-2 border-b border-border bg-raised px-2.5 py-1.5 text-left hover:bg-border/60"
          >
            <ChevronDown
              className={cn("size-3.5 shrink-0 text-muted transition-transform", sectionOpen ? "" : "-rotate-90")}
              aria-hidden
            />
            <span className="font-display text-[11px] font-semibold uppercase tracking-[0.12em] text-fg">Module volumes</span>
            <span className="truncate text-[10px] text-muted">Disk space mapped to modules</span>
          </button>
        </h2>
        {sectionOpen ? <div className="p-2.5">{tabs}</div> : null}
      </div>
    </section>
  );
}
