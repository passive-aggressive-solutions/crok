import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { StatusDot } from "@/components/ui/status-dot";
import { getMapFlow, type MapFlow } from "@/lib/map-flow";
import { edgekitIsFault } from "@/lib/rack-fault";
import { SYSTEM_MAP } from "@/lib/system-map";

const LAN = ["node1", "node2", "node3", "ups", "edgekit", "palette", "gpu"] as const;

function node(id: string) {
  return SYSTEM_MAP.find((n) => n.id === id);
}

function pingFor(flow: MapFlow | undefined, id: string) {
  return flow?.pings.find((p) => p.id === id);
}

function Dot({ ok, pending }: { ok?: boolean; pending?: boolean }) {
  const tone = pending ? "muted" : ok === undefined ? "off" : ok ? "ok" : "danger";
  const label = pending ? "Checking" : ok === undefined ? "No ping" : ok ? "Up" : "Down";
  return <StatusDot tone={tone} label={label} className="mt-0.5" />;
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="border-b border-border pb-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-fg">
      {children}
    </h3>
  );
}

function Column({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className={cn("min-w-0", className)}>
      <Heading>{title}</Heading>
      <div className="mt-2 flex flex-col gap-2">{children}</div>
    </section>
  );
}

function Pipe({ label }: { label: string }) {
  return (
    <div className="flex shrink-0 items-center justify-center gap-2 py-1 text-[10px] font-medium uppercase tracking-[0.18em] text-muted xl:w-12 xl:flex-col xl:py-8">
      <span className="h-px w-8 bg-border-strong xl:h-8 xl:w-px" />
      <span className="text-center">{label}</span>
      <span className="h-px w-8 bg-border-strong xl:hidden" aria-hidden />
      <span className="hidden text-fg xl:block" aria-hidden>
        →
      </span>
    </div>
  );
}

function Box({
  title,
  where,
  does,
  ok,
  pending,
  children,
}: {
  title: string;
  where?: string;
  does?: string;
  ok?: boolean;
  pending?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-2.5">
      <div className="flex items-start gap-2">
        <Dot ok={ok} pending={pending} />
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-5">{title}</p>
          {where ? <p className="font-mono text-[11px] text-muted">{where}</p> : null}
        </div>
      </div>
      {does ? <p className="mt-1.5 text-xs leading-5 text-muted">{does}</p> : null}
      {children}
    </div>
  );
}

export function SystemMap() {
  const q = useQuery({
    queryKey: ["map-flow"],
    queryFn: () => getMapFlow(),
    refetchInterval: 15000,
  });
  const flow = q.data;
  const fresh = flow?.pingAgeSec != null && flow.pingAgeSec <= 90;
  const rack = node("ping");

  return (
    <div>
      <p className="max-w-3xl text-sm leading-6 text-muted">
        Data moves left to right. The shop LAN posts into the database. CROK reads and writes that
        database. Browsers reach CROK through Cloudflare. Names, addresses, and the sentences are the
        shop diagram. Colored dots are live pings.
      </p>
      <div className="mt-5 flex flex-col gap-1 xl:flex-row xl:items-start xl:gap-0">
        <Column title="Shop LAN" className="xl:flex-[1.15]">
          {LAN.map((id) => {
            const n = node(id);
            const hit = pingFor(flow, id);
            const device = id === "gpu" ? flow?.devices.find((d) => d.id === "gpu") : undefined;
            const edgekitDev = id === "edgekit" ? flow?.devices.find((d) => d.id === "edgekit") : undefined;
            const pending = !flow;
            const icmpOk = fresh ? (hit ? Boolean(hit.ok) : false) : undefined;
            const member = ["node1", "node2", "node3"].includes(id)
              ? flow?.clusterNodes?.find((n) => n.name === id)
              : undefined;
            const ok = !flow
              ? undefined
              : member
                ? member.online
              : id === "edgekit"
                ? !edgekitIsFault({ icmpOk, pulseAgeSec: edgekitDev ? edgekitDev.ageSec : null })
                : device
                  ? device.live
                  : fresh && hit
                    ? Boolean(hit.ok)
                    : undefined;
            const where = hit?.ms != null && hit.ok ? `${n?.where} · ${hit.ms < 1 ? hit.ms.toFixed(2) : hit.ms.toFixed(1)} ms` : n?.where;
            return <Box key={id} title={n?.name || id} where={where} does={n?.does} ok={ok} pending={pending || ok === undefined} />;
          })}
        </Column>

        <Pipe label="ping 20s" />

        <Column title="LAN door" className="xl:flex-1">
          <Box title={rack?.name || "Rack watcher"} where={rack?.where} does={rack?.does} ok={fresh} pending={!flow}>
            <p className="mt-2 font-mono text-[11px] text-fg">
              {flow?.pingAgeSec == null ? "watcher not posting" : `sweep ${flow.pingAgeSec}s ago`}
            </p>
          </Box>
          {flow?.devices.map((d) => (
            <Box key={d.id} title={d.label} where={d.live ? `seen ${d.ageSec}s ago` : "no pulse"} ok={d.live} />
          ))}
        </Column>

        <Pipe label="copy" />

        <Column title="Database" className="xl:flex-[1.2]">
          <div className="rounded-xl border border-border-strong bg-surface px-3 py-2.5">
            <div className="flex items-start gap-2">
              <Dot ok={flow?.db.ok} pending={!flow} />
              <div className="min-w-0">
                <p className="text-sm font-semibold leading-5">{flow?.db.kind || "Database"}</p>
                <p className="break-all font-mono text-[11px] text-muted">{flow?.db.host || "…"}</p>
              </div>
            </div>
            <p className="mt-2 font-mono text-[11px] text-fg">
              {flow ? `${flow.db.name || "—"} · ${flow.db.version || "Postgres"} · ${flow.db.ms} ms` : "Reading…"}
            </p>
            <ul className="mt-3 divide-y divide-border">
              {(flow?.stats ?? []).map((s) => (
                <li key={s.label} className="flex items-baseline justify-between gap-3 py-1 text-sm">
                  <span className="capitalize text-muted">{s.label}</span>
                  <span className="font-mono tabular-nums">{s.n == null ? "—" : s.n.toLocaleString()}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] leading-4 text-muted">Live counts from the database, refreshed every 15 seconds.</p>
          </div>
        </Column>

        <Pipe label="SQL" />

        <Column title="CROK" className="xl:flex-1">
          <Box title="This app" where={node("crok")?.where} does={node("crok")?.does} ok={flow?.db.ok} pending={!flow} />
        </Column>

        <Pipe label="HTTPS" />

        <Column title="Browser" className="xl:flex-[1.15]">
          <Box title="Cloudflare" where="crok.us.com" does={node("cf")?.does} />
        </Column>
      </div>
    </div>
  );
}
