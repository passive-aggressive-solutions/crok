/**
 * Infrastructure add-on for Diagnostics (optional module "infrastructure"): cluster, storage
 * hosts, compute (GPU / EdgeKit), power (UPS), rack map and the rack fault board. Loaded lazily by
 * /diagnostics only when the module is visible. May use core pieces; core never imports this.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { PowerOneLine } from "@/components/power-one-line";
import type { ClusterGuest, ClusterNode, StoragePool } from "@/lib/cluster-model";
import { cn } from "@/lib/cn";
import type { Diagnostics } from "@/lib/diagnostics";
import { getInfrastructure, type Infrastructure } from "@/lib/infrastructure";
import { GuestMembershipCard } from "@/components/guest-membership-card";
import { isStale, usageLevel, usagePct } from "@/lib/storage-usage-core";
import { formatBytes as formatVolBytes } from "@/lib/storage-volumes-core";
import { TelemetryCharts } from "@/components/telemetry-chart";
import { formatTempC, getTempUnit, type TempUnit } from "@/lib/user-prefs";
import { faultBoard } from "@/lib/faults";
import { SentinelBoard } from "@/components/sentinel-board";
import { ModalixReceipts } from "@/components/modalix-receipts";
import { ShopMfa } from "@/components/shop-mfa";
import { SystemMap } from "@/components/system-map";
import { formatDeviceStamp, gpuCardNote, sinceBootWatts } from "@/lib/telemetry-core";
import { accelQueueText, poolMemberLabel, quorumCopy } from "@/lib/diag-display-core";
import { RACK } from "@/lib/rack";
import { PHONE_TAPS } from "@/lib/tap";
import { FaultBoard, Meter, pingText, tbLabel, toneClass } from "@/components/diag-ui";
import {
  advanceBarScale,
  barFillPct,
  barScaleLabel,
  SCALE_STEP_DOWN_POLLS,
  type BarScaleState,
} from "@/lib/bar-scale-core";
import { DependencyPanel, useDiagnosticsTone } from "@/components/dependency-diagnostics";
import { ConfigurationCard, DatabaseTab, IngestFaultBanner, SystemTab } from "@/components/diagnostics-core";
import { AlertsTab } from "@/components/alerts-tab";

type Full = Diagnostics & { cluster: Infrastructure };

const TABS = [
  { id: "database", label: "Database" },
  { id: "system", label: "System" },
  { id: "configuration", label: "Configuration" },
  { id: "dependencies", label: "Dependencies" },
  { id: "alerts", label: "Alerts" },
  { id: "cluster", label: "Cluster" },
  { id: "storage", label: "Storage" },
  { id: "compute", label: "Compute" },
  { id: "power", label: "Power" },
  { id: "map", label: "Map" },
  { id: "users", label: "Authenticated Users" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function toneFor(status: ClusterNode["status"]): "ok" | "warn" | "fault" | undefined {
  if (status === "online") return "ok";
  if (status === "unknown") return undefined;
  if (status === "standby" || status === "pending") return "warn";
  return "fault";
}

function ClusterTab({ d, pollId }: { d: Full; pollId: number }) {
  const { nodes, guests, quorum, live } = d.cluster;
  const groups = [...new Set([...nodes.map((n) => n.id), ...guests.map((g) => g.node)])];
  const nodeName = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] [&>*]:min-w-0">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="rounded-xl border border-border bg-surface p-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
            Cluster {d.cluster.name} · Quorum
          </p>
          <p className="mt-1 font-display text-3xl font-semibold tabular-nums">
            {quorum.confirmed ? quorum.votes : "—"}
            <span className="text-lg text-muted">/{quorum.expected}</span>
          </p>
          <p className={cn("mt-1 text-xs font-medium", quorum.confirmed && quorum.quorate ? "text-ok" : "text-warn")}>
            {quorumCopy(quorum).headline}
          </p>
          <p className="mt-1 text-xs text-muted">{quorumCopy(quorum).detail}</p>
          <p className="mt-2 font-mono text-[11px] text-subtle">
            {quorum.voters}
            {quorum.source === "proxmox" ? " · live from Proxmox" : quorum.source === "rack-ping" ? " · rack pings" : ""}
          </p>
          <p className="mt-1 font-mono text-[11px] text-subtle">
            app {live.hostname} · load {live.load[0].toFixed(2)} · up {uptimeText(live.uptimeSec)}
          </p>
        </div>
        {nodes.map((n) => (
          <NodeCard key={n.id} node={n} />
        ))}
      </div>
      <section className="rounded-xl border border-border bg-surface p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
            Guests · live from Proxmox
          </p>
          {guests.length ? (
            <p className="font-mono text-[11px] text-subtle">
              {guests.filter((g) => g.status === "running").length} running · {guests.length} total
            </p>
          ) : null}
        </div>
        {d.cluster.membership?.notice ? (
          <p
            data-testid="guest-membership-notice"
            className={cn("mt-2 text-xs", d.cluster.membership.state === "verified" ? "text-muted" : "text-warn")}
          >
            {d.cluster.membership.notice}
          </p>
        ) : null}
        {d.cluster.guestSource !== "proxmox" ? (
          <p className="mt-3 text-xs text-muted">
            The guest list comes from the Proxmox API. It is not available right now
            {quorum.source === "proxmox" ? "." : " (see the quorum card)."}
          </p>
        ) : guests.length === 0 ? (
          <p className="mt-3 text-xs text-muted">
            {d.cluster.membership?.state === "verified" ? "No CROK member guests are listed yet." : d.cluster.membership ? "No guests are listed." : "Proxmox reports no guests."}
          </p>
        ) : (
          groups.map((id) => {
            const list = guests.filter((g) => g.node === id);
            if (!list.length) return null;
            return (
              <div key={id}>
                <p className="mt-4 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
                  {nodeName(id)} · {id} · {list.length} guest{list.length === 1 ? "" : "s"}
                </p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                  {list.map((g) => (
                    <GuestCard key={g.id} guest={g} pollId={pollId} />
                  ))}
                </div>
              </div>
            );
          })
        )}

        {d.cluster.membership?.owner ? <GuestMembershipCard /> : null}
      </section>
    </div>
  );
}

function StorageTab({ d }: { d: Full }) {
  const vols = d.cluster.volumes ?? [];
  const anyReported = d.cluster.storage.some((p) => p.reported);
  const unreported = d.cluster.storage.filter((p) => !p.reported).map((p) => p.name);
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] [&>*]:min-w-0">
      {!anyReported ? (
        <div className="rounded-xl border border-border bg-surface p-4 text-xs text-muted lg:col-span-2">
          Pool sizes are not reported yet. The read-only storage agent (crok-storage-report) on node1 and node2
          posts them every 5 minutes once it is installed
          {d.cluster.storageAgentToken ? "." : " and STORAGE_AGENT_TOKEN is set on the site."}
        </div>
      ) : null}
      {anyReported && unreported.length ? (
        <div className="rounded-xl border border-border bg-surface p-4 text-xs text-muted lg:col-span-2">
          Not reported yet: {unreported.join(", ")}. The read-only storage agent (crok-storage-report) posts pool
          sizes every 5 minutes from each host it is installed on.
        </div>
      ) : null}
      {d.cluster.storage.map((p) => (
        <PoolCard key={p.id} pool={p} />
      ))}
      <div className="rounded-xl border border-border bg-surface p-4 lg:col-span-2">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Module volumes</p>
        {vols.length === 0 ? (
          <p className="mt-2 text-xs text-muted">No volumes yet. Add them in CROKPIT &gt; Company Modules.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {vols.map((v) => {
              const level = usageLevel(v.usedBytes, v.quotaBytes);
              const stale = v.measuredAt ? isStale(v.measuredAt) : false;
              return (
                <li key={v.id} className="py-2">
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate">
                      <span className="font-semibold">{v.name}</span>
                      <span className="ml-2 font-mono text-[11px] text-muted">{v.node} · {v.dataset}</span>
                    </span>
                    <span className={cn("shrink-0 tabular-nums text-xs", level === "full" ? "text-danger" : level === "warn" ? "text-warn" : "text-muted")}>
                      {v.usedBytes == null ? "not reported yet" : `${formatVolBytes(v.usedBytes)} / ${formatVolBytes(v.quotaBytes)}`}
                      {stale ? " · stale" : ""}
                    </span>
                  </div>
                  <span className="mt-1 block h-2 overflow-hidden rounded-sm bg-raised">
                    <span
                      className={cn("block h-full", level === "full" ? "bg-danger" : level === "warn" ? "bg-warn" : "bg-primary/80")}
                      style={{ width: `${usagePct(v.usedBytes, v.quotaBytes)}%` }}
                    />
                  </span>
                  <p className="mt-1 text-[11px] text-subtle">
                    {v.moduleId ? `Module: ${v.moduleId}` : "Not mapped to a module"} · {v.purpose} · {v.status}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="rounded-xl border border-border bg-surface p-4 lg:col-span-2">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Web host disk</p>
        <p className="mt-2 font-display text-2xl font-semibold tabular-nums">
          {d.cluster.live.diskUsedGb.toFixed(1)}
          <span className="text-base text-muted"> / {d.cluster.live.diskTotalGb.toFixed(1)} GB</span>
        </p>
        <Meter
          pct={
            d.cluster.live.diskTotalGb
              ? (d.cluster.live.diskUsedGb / d.cluster.live.diskTotalGb) * 100
              : 0
          }
        />
        <p className="mt-2 text-xs text-muted">
          This is the disk on the app container that serves the page, not a shop pool. Tank and
          Knox are the Nashville pools above.
        </p>
      </div>
    </div>
  );
}

function PowerTab({ d }: { d: Full }) {
  const ups = d.cluster.pings.find((p) => p.id === "ups");
  return <PowerOneLine u={d.cluster.ups} ping={pingText(ups?.ms, ups?.ok, Boolean(ups))} />;
}

function ComputeTab({ d }: { d: Full }) {
  const devices = d.cluster.accelerators ?? [];
  const edgekit = devices.find((x) => x.id === "edgekit");
  const gpu = devices.find((x) => x.id === "gpu");
  const edgekitPing = d.cluster.pings.find((p) => p.id === "edgekit");
  const palettePing = d.cluster.pings.find((p) => p.id === "palette");
  const hostPing = d.cluster.pings.find((p) => p.id === "node1");
  return (
    <div className="flex flex-col gap-3 pb-6">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] [&>*]:min-w-0">
      <AccelCard
        title="Tennessee · EdgeKit Modalix"
        role={`DevKit · ${RACK.edgekit}`}
        live={Boolean(edgekit?.live)}
        age={edgekit?.ageSec ?? null}
        note={edgekit?.note || "Waiting on Sentinel from the DevKit."}
        queue={edgekit?.queue ?? 0}
        queueLabel="Heartbeat"
        stats={edgekit?.stats}
        kind="edgekit"
        ping={`Tennessee ${pingText(edgekitPing?.ms, edgekitPing?.ok, Boolean(edgekitPing))} · Palette ${pingText(palettePing?.ms, palettePing?.ok, Boolean(palettePing))}`}
      />
      <AccelCard
        title="Atlanta · 24GB GPU"
        role="Digest · always on"
        live={Boolean(gpu?.live)}
        age={gpu?.ageSec ?? null}
        note={gpu?.note || "Awaiting first heartbeat from Atlanta."}
        seenAt={gpu?.seenAt}
        queue={gpu?.queue ?? 0}
        queueLabel="Bids and receipts"
        stats={gpu?.stats}
        kind="gpu"
        ping={`Atlanta ${pingText(hostPing?.ms, hostPing?.ok, Boolean(hostPing))}`}
      />
      </div>
      <SentinelBoard stats={edgekit?.stats} />
      <ModalixReceipts />
      <div className="rounded-xl border border-border bg-surface p-4">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
          Ingest path
        </p>
        <p className="mt-2 text-sm">
          Devices post on the LAN to{" "}
          <span className="font-mono text-xs">{RACK.crokLan}</span>. The same payload is
          copied to this desk. Cloudflare is not on either hop.
        </p>
        <ul className="mt-3 grid gap-1 font-mono text-xs text-muted sm:grid-cols-3">
          <li>4090 → /api/gpu</li>
          <li>Modalix Sentinel → /api/ingest</li>
          <li>Vertiv → /api/ups</li>
        </ul>
      </div>
    </div>
  );
}

function AccelCard({
  title,
  role,
  live,
  age,
  note,
  seenAt,
  queue,
  queueLabel,
  stats,
  kind,
  ping,
}: {
  title: string;
  role: string;
  live: boolean;
  age: number | null;
  note: string;
  seenAt?: string | null;
  queue: number;
  queueLabel: string;
  stats?: Record<string, string | number>;
  kind: "gpu" | "edgekit";
  ping?: string;
}) {
  const util = Number(stats?.utilPct ?? 0);
  const usedMb = Number(stats?.memUsedMb ?? 0);
  const totalMb = Number(stats?.memTotalMb ?? 0);
  const temp = Number(stats?.tempC ?? 0);
  const unitQ = useQuery({ queryKey: ["temp-unit"], queryFn: () => getTempUnit(), staleTime: 60_000 });
  const unit: TempUnit = unitQ.data ?? "F";
  const watts = Number(stats?.powerW ?? 0);
  const avgW = Number(stats?.powerAvgW ?? 0);
  const peakW = Number(stats?.powerPeakW ?? 0);
  const bootLine = sinceBootWatts(avgW, peakW);
  const seenLabel = useDeviceStamp(kind === "gpu" && !live ? seenAt : null);
  const shownNote = kind === "gpu" ? gpuCardNote({ live, note, seenAt, seenLabel }) : note;
  const sensors = Number(stats?.metricCount || stats?.sensorCount || 0);
  const name = typeof stats?.name === "string" ? stats.name : "";
  const driver = typeof stats?.driver === "string" ? stats.driver : "";
  const hostname = typeof stats?.hostname === "string" ? stats.hostname : "";
  const profile = typeof stats?.powerProfile === "string" ? stats.powerProfile : "";
  const hasVram = kind === "gpu" && totalMb > 0;
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-display text-lg font-semibold">{title}</p>
          <p className="text-xs text-muted">
            {name ? `${role} · ${name}` : hostname ? `${role} · ${hostname}` : role}
          </p>
          {ping ? <p className="mt-0.5 font-mono text-[11px] text-fg">{ping}</p> : null}
        </div>
        <span
          className={cn(
            "text-[10px] font-semibold uppercase tracking-wide",
            live ? "text-ok" : kind === "edgekit" ? "text-danger" : "text-warn",
          )}
        >
          {live ? `live ${age ?? 0}s` : kind === "edgekit" ? (age != null ? `stale ${age}s` : "no heartbeat") : "no pulse"}
        </span>
      </div>
      <div className="mt-3 space-y-2">
        <div>
          <div className="flex justify-between font-mono text-[11px] text-muted">
            <span>Util</span>
            <span>{live ? `${Math.round(util)}%` : "—"}</span>
          </div>
          <Meter pct={live ? util : 0} />
        </div>
        {hasVram ? (
          <div>
            <div className="flex justify-between font-mono text-[11px] text-muted">
              <span>VRAM</span>
              <span>
                {(usedMb / 1024).toFixed(1)} / {(totalMb / 1024).toFixed(0)} GB
              </span>
            </div>
            <Meter pct={totalMb ? (usedMb / totalMb) * 100 : 0} />
          </div>
        ) : null}
        <p className="font-mono text-[11px] text-subtle">
          {live && temp ? formatTempC(temp, unit) : ""}
          {live && driver ? ` · driver ${driver}` : ""}
          {live && sensors ? ` · ${sensors} sensors` : ""}
          {live && profile ? ` · ${profile}` : ""}
        </p>
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div>
          <p className="font-mono text-2xl font-semibold tabular-nums tracking-tight">
            {watts > 0 ? watts.toFixed(1) : "—"}
            <span className="ml-1 text-xs font-medium text-muted">W</span>
          </p>
          {bootLine ? <p className="font-mono text-[11px] text-muted">{bootLine}</p> : null}
        </div>
      </div>
      <TelemetryCharts device={kind} live={live} stats={stats} tempUnit={unit} />
      <p className="mt-3 text-sm">{shownNote}</p>
      {kind === "gpu" && live && usedMb > 8000 && util < 8 ? (
        <p className="mt-1 text-xs text-muted">
          Model is loaded. The card is between jobs, not being taken.
        </p>
      ) : null}
      {typeof stats?.procs === "string" && stats.procs ? (
        <p className="mt-1 font-mono text-[11px] text-muted">{stats.procs}</p>
      ) : null}
      {kind === "gpu" ? (
        <p className="mt-3 font-mono text-xs tabular-nums text-muted">
          {queueLabel}: {accelQueueText(live, queue)}
        </p>
      ) : null}
    </div>
  );
}

function MeasuredAt({ iso }: { iso?: string | null }) {
  const label = useDeviceStamp(iso);
  return <>{label ?? ""}</>;
}

/** Last-seen clock. Null until after mount so a server clock is never painted. */
function useDeviceStamp(iso: string | null | undefined): string | null {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    if (!iso) {
      setLabel(null);
      return;
    }
    const at = new Date(iso);
    if (!Number.isFinite(at.getTime())) {
      setLabel(null);
      return;
    }
    setLabel(formatDeviceStamp(at));
  }, [iso]);
  return label;
}

function uptimeText(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return "—";
  const h = Math.floor(sec / 3600);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function gbText(gb: number | null | undefined): string {
  if (gb == null || !Number.isFinite(gb)) return "—";
  if (gb >= 1024) return `${(gb / 1024).toFixed(1)} TB`;
  return gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

function NodeCard({ node }: { node: ClusterNode }) {
  const live = node.source === "proxmox";
  return (
    <div className="rounded-xl border border-border bg-surface p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-display text-sm font-semibold">{node.name}</p>
          {node.model ? <p className="text-xs text-muted">{node.model}</p> : null}
        </div>
        <span className={cn("text-[10px] font-semibold uppercase tracking-wide", toneClass(toneFor(node.status)))}>
          {node.status === "unknown" ? "not checked" : node.status}
        </span>
      </div>
      <p className="mt-2 text-xs text-muted">{node.role} · {node.votes} vote{node.votes === 1 ? "" : "s"}</p>
      {node.ip ? <p className="mt-1 font-mono text-[11px] text-fg">{node.ip}</p> : null}
      {node.pingMs != null ? (
        <p className="mt-1 font-mono text-[11px] text-fg">ping {pingText(node.pingMs, true)}</p>
      ) : null}
      {live && node.status === "online" ? (
        <p className="mt-1 font-mono text-[11px] text-muted">
          CPU {node.cpuPct != null ? `${node.cpuPct.toFixed(1)}%` : "—"}
          {node.cores ? ` of ${node.cores} cores` : ""} · RAM {gbText(node.memUsedGb)} / {gbText(node.memTotalGb)} · up{" "}
          {uptimeText(node.uptimeSec)}
        </p>
      ) : node.memTotalGb ? (
        <p className="mt-1 font-mono text-[11px] text-muted">{gbText(node.memTotalGb)} RAM</p>
      ) : null}
      <p className="mt-1 text-xs text-subtle">{node.notes}</p>
    </div>
  );
}

/**
 * Stepped CPU bar scale for one guest (the owner, 3:05 PM ET). Advances the pure hysteresis state
 * once per poll; the poll id is react-query's dataUpdatedAt, so re-renders don't count as polls.
 */
function useSteppedBarScale(valuePct: number | null, pollId: number): BarScaleState {
  const [state, setState] = useState<BarScaleState>(() => advanceBarScale(null, valuePct ?? 0, pollId));
  const seen = useRef(pollId);
  useEffect(() => {
    if (seen.current === pollId) return;
    seen.current = pollId;
    setState((prev) => advanceBarScale(prev, valuePct ?? 0, pollId));
  }, [pollId, valuePct]);
  return state;
}

function GuestCard({ guest, pollId }: { guest: ClusterGuest; pollId: number }) {
  const running = guest.status === "running";
  const cpuScale = useSteppedBarScale(running ? guest.cpuPct : null, pollId);
  const memPct =
    guest.memUsedGb != null && guest.memTotalGb ? (guest.memUsedGb / guest.memTotalGb) * 100 : 0;
  return (
    <div className={cn("rounded-sm border border-border bg-bg p-2", guest.thisGuest && "border-border-strong")}>
      <div className="flex items-center justify-between gap-1">
        <p className="truncate text-sm font-medium" title={guest.name}>{guest.name}</p>
        <span className={cn("text-[10px] uppercase", running ? "text-ok" : guest.status === "stopped" ? "text-muted" : "text-warn")}>
          {guest.status}
        </span>
      </div>
      <p className="font-mono text-[10px] text-subtle">
        {guest.kind === "qemu" ? "VM" : "CT"} {guest.vmid}
        {guest.thisGuest ? " · this app server" : ""}
      </p>
      {running ? (
        <>
          <Meter pct={guest.cpuPct != null ? barFillPct(guest.cpuPct, cpuScale.scale) : 0} />
          <p className="mt-1 flex items-baseline justify-between gap-1 font-mono text-[10px] text-muted">
            <span className="truncate">
              CPU {guest.cpuPct != null ? `${guest.cpuPct.toFixed(1)}%` : "—"}
              {guest.cores ? ` · ${guest.cores} ${guest.cores === 1 ? "core" : "cores"}` : ""}
            </span>
            {guest.cpuPct != null ? (
              <span
                className="shrink-0 text-subtle"
                title={`CPU bar scale ${barScaleLabel(cpuScale.scale)}. Steps up at once; steps down after ${SCALE_STEP_DOWN_POLLS} low polls.`}
              >
                {barScaleLabel(cpuScale.scale)}
              </span>
            ) : null}
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-muted">
            RAM {gbText(guest.memUsedGb)} / {gbText(guest.memTotalGb)}
            {guest.memTotalGb ? ` (${Math.round(memPct)}%)` : ""}
          </p>
          {guest.diskUsedGb != null && guest.diskTotalGb ? (
            <p className="mt-0.5 font-mono text-[10px] text-muted">
              Disk {gbText(guest.diskUsedGb)} / {gbText(guest.diskTotalGb)}
            </p>
          ) : null}
          <p className="mt-0.5 font-mono text-[10px] text-subtle">up {uptimeText(guest.uptimeSec)}</p>
        </>
      ) : (
        <p className="mt-1 font-mono text-[10px] text-muted">
          {guest.cores ? `${guest.cores} ${guest.cores === 1 ? "core" : "cores"} · ` : ""}
          {gbText(guest.memTotalGb)} RAM allocated
        </p>
      )}
    </div>
  );
}

function PoolCard({ pool }: { pool: StoragePool }) {
  const pct = pool.capacityTb ? (pool.usedTb / pool.capacityTb) * 100 : 0;
  return (
    <div className={cn("rounded-xl border border-border bg-surface p-4", (pool.members?.length ?? 0) > 1 && "lg:col-span-2")}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-display text-sm font-semibold uppercase tracking-wider">{pool.name}</p>
          <p className="text-xs text-muted">{pool.media}</p>
        </div>
        <span className={cn("text-[10px] font-semibold uppercase", toneClass(toneFor(pool.status)))}>
          {!pool.reported && pool.status === "unknown" ? "not reported" : pool.status}
        </span>
      </div>
      {pool.reported ? (
        <>
          <p className="mt-3 font-display text-2xl font-semibold tabular-nums">
            {tbLabel(pool.usedTb)}
            <span className="text-base text-muted"> / {tbLabel(pool.capacityTb)}</span>
          </p>
          <Meter pct={pct} />
          <p className="mt-1 text-[11px] text-subtle">
            {pool.health ? `${pool.health} · ` : ""}
            Measured <MeasuredAt iso={pool.measuredAt} />
            {pool.stale ? " · stale, agent has not reported in 20+ minutes" : ""}
          </p>
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">Size and used: not reported yet</p>
      )}
      <p className="mt-2 text-xs text-muted">{pool.role}</p>
      <p className="mt-1 text-xs text-subtle">{pool.notes}</p>
      {pool.members?.length ? (
        <ul className="mt-3 divide-y divide-border overflow-hidden rounded-sm border border-border">
          {pool.members.map((disk) => (
            <li key={disk.name} className="flex items-center justify-between gap-3 px-2.5 py-1.5">
              <span className="min-w-0 truncate font-mono text-[11px]">{disk.name}</span>
              <span className={cn("shrink-0 text-[10px] font-semibold uppercase", poolMemberLabel(disk.state, disk.measured).live && disk.state === "online" ? "text-ok" : "text-muted")}>
                {poolMemberLabel(disk.state, disk.measured).text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default function InfrastructureDiagnostics({ core }: { core: Diagnostics | undefined }) {
  const [tab, setTab] = useState<TabId>("system");
  const q = useQuery({
    queryKey: ["infrastructure"],
    queryFn: () => getInfrastructure(),
    refetchInterval: 8000,
  });
  const d: Full | undefined = core && q.data ? { ...core, cluster: q.data } : undefined;
  const edgekit = d?.cluster.accelerators.find((a) => a.id === "edgekit");
  const gpu = d?.cluster.accelerators.find((a) => a.id === "gpu");
  const ups = d?.cluster.ups;
  const age = (sec: number | null | undefined) => (sec != null ? `online ${sec}s` : "online");
  const faults = d
    ? faultBoard({
        dbOk: d.select1,
        dbMs: d.pingMs,
        nodes: d.cluster.nodes,
        votes: d.cluster.quorum.votes,
        expected: d.cluster.quorum.expected,
        quorate: d.cluster.quorum.confirmed ? d.cluster.quorum.quorate : undefined,
        quorumConfirmed: d.cluster.quorum.confirmed,
        pings: d.cluster.pings,
        pingAgeSec: d.cluster.pingAgeSec,
        known: {
          ups: ups?.live ? { ok: true, detail: age(ups.ageSec) } : undefined,
          edgekit: {
            ok: Boolean(edgekit?.live),
            detail: edgekit?.live ? age(edgekit.ageSec) : "no heartbeat",
            ageSec: edgekit?.ageSec ?? null,
          },
          estimate: gpu?.live || edgekit?.live || ups?.live ? { ok: true, detail: "posting" } : undefined,
        },
      })
    : [];
  const bad = faults.filter((f) => !f.ok);
  const lead = bad[0];
  const dep = useDiagnosticsTone(core ? !core.select1 : null);
  useAssistantPage({ note: lead ? `${lead.label} · ${lead.detail}` : dep.tone === "red" || dep.tone === "amber" ? dep.label : "" });
  const screenRed = bad.length > 0 || dep.tone === "red";
  const screenAmber = !screenRed && dep.tone === "amber";
  const badge = !core && dep.pending ? "Checking" : screenRed ? (lead ? `Red · ${lead.label}` : dep.label) : screenAmber ? dep.label : "Green";

  return (
    <AppShell fill>
      <div className={`flex h-full min-h-0 flex-1 flex-col rounded-sm px-1 ${PHONE_TAPS}`}>
        <div className="shrink-0">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="font-display text-2xl font-semibold tracking-tight">Diagnostics</h1>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="diagnostics-badge"
                className={cn(
                  "inline-flex items-center gap-2.5 rounded-sm border px-4 py-2 text-sm font-semibold uppercase tracking-[0.18em]",
                  badge === "Checking" && "border-border text-muted",
                  badge === "Green" && "border-ok/50 bg-ok text-bg",
                  screenAmber && "border-warn/50 bg-warn/15 text-warn",
                  screenRed && "border-danger bg-danger text-bg",
                )}
              >
                <span aria-hidden>{screenRed ? "×" : screenAmber ? "!" : badge === "Checking" ? "·" : "✓"}</span>
                {badge}
              </span>
            </div>
          </div>

          {d && bad.length ? <FaultBoard faults={faults} onOpen={(t) => setTab(t as TabId)} /> : null}

          <div className="mt-3 flex gap-1 overflow-x-auto border-b border-border pb-px">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "h-9 shrink-0 rounded-t-sm px-3 text-sm font-medium",
                  tab === t.id ? "bg-raised text-fg" : "text-muted hover:text-fg",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto pb-6">
          <IngestFaultBanner />
          {tab === "users" ? (
            <ShopMfa />
          ) : tab === "configuration" ? (
            <ConfigurationCard />
          ) : tab === "alerts" ? (
            <AlertsTab />
          ) : !d ? (
            <p className="text-sm text-muted">Probing the rack…</p>
          ) : tab === "database" ? (
            <DatabaseTab />
          ) : tab === "system" ? (
            <SystemTab />
          ) : tab === "dependencies" ? (
            <DependencyPanel />
          ) : tab === "cluster" ? (
            <ClusterTab d={d} pollId={q.dataUpdatedAt} />
          ) : tab === "storage" ? (
            <StorageTab d={d} />
          ) : tab === "compute" ? (
            <ComputeTab d={d} />
          ) : tab === "power" ? (
            <PowerTab d={d} />
          ) : (
            <SystemMap />
          )}
        </div>
      </div>
    </AppShell>
  );
}
