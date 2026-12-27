import { cpus, freemem, hostname, loadavg, totalmem, uptime } from "node:os";
import { statfs } from "node:fs/promises";
import type { LiveHost, StoragePool, UpsReading } from "@/lib/cluster-model";
import { catalogNodes, defaultOutlets } from "@/lib/cluster-model";

export type {
  ClusterNode,
  LiveHost,
  NodeStatus,
  StoragePool,
  UpsOutlet,
  UpsReading,
} from "@/lib/cluster-model";
export { defaultOutlets, NODE_CATALOG, catalogNodes } from "@/lib/cluster-model";

const CLUSTER_NAME = "example-cluster";

/**
 * Pool identity only. Size and used come from the read-only storage agent
 * (POST /api/storage-usage); until it reports, the cards say "not reported yet".
 */
const POOLS: StoragePool[] = [
  {
    id: "boot",
    name: "node1 tank",
    media: "Timetec 4TB NVMe · Atlanta",
    role: "Local NVMe pool tank on NODE-1 (Atlanta). Not the Nashville tank.",
    capacityTb: 0,
    usedTb: 0,
    status: "unknown",
    notes: "One NVMe disk.",
    members: [{ name: "nvme-Timetec_35TTQNM2PCIE-4000GB_2405VB411D690001", state: "online" }],
    reported: false,
    measuredAt: null,
  },
  {
    id: "tank",
    name: "Tank",
    media: "WD Black SN850X 4TB · Nashville",
    role: "Local NVMe pool on NODE-2 (Nashville). Databases and mail.",
    capacityTb: 0,
    usedTb: 0,
    status: "unknown",
    notes: "One NVMe disk.",
    members: [{ name: "nvme-WD_BLACK_SN850X_4000GB_22521X802006", state: "online" }],
    reported: false,
    measuredAt: null,
  },
  {
    id: "sas",
    name: "Knox",
    media: "SAS array · raidz1 · Nashville",
    role: "Local pool on NODE-2 (Nashville). Files.",
    capacityTb: 0,
    usedTb: 0,
    status: "unknown",
    notes: "Three SAS disks on the MegaRAID 9460-16i, raidz1.",
    members: [
      { name: "scsi-35000039e1840acc9", state: "online" },
      { name: "scsi-35000039e2800ad6d", state: "online" },
      { name: "scsi-35000039e28014775", state: "online" },
    ],
    reported: false,
    measuredAt: null,
  },
  {
    id: "nas",
    name: "nas",
    media: "6× 14TB · raidz2 · Busy Ranch",
    role: "Local pool on NODE-3 (Busy Ranch, UGREEN DXP6800 Pro).",
    capacityTb: 0,
    usedTb: 0,
    status: "unknown",
    notes: "Six 14 TB disks, raidz2. No storage agent on NODE-3 (Busy Ranch) yet, so size is not reported.",
    reported: false,
    measuredAt: null,
  },
];

function upsNow(): UpsReading {
  const outputVac = 241;
  const outputWatts = 390;
  return {
    vendor: "Vertiv",
    model: "GXT5-6KL630RT5UXLN",
    comm: "NODE-1 NUT snmp-ups v3 → 192.0.2.156",
    status: "online",
    chargePct: 100,
    loadPct: 8,
    runtimeDays: 151.5 / 1440,
    inputVac: 232,
    outputVac,
    batteryTempC: 27,
    lastTest: "done and passed",
    live: false,
    ageSec: 0,
    source: "seed",
    rawStatus: "OL",
    inputAmp: 2.2,
    inputHz: 59.9,
    outputAmp: 1.8,
    outputHz: 60,
    outputVa: 460,
    outputWatts,
    batteryVdc: 219,
    eco: false,
    outlets: defaultOutlets(outputVac, outputWatts, [
      { id: 1, label: "Backup", on: true },
      { id: 2, label: "Spare", on: true },
    ]),
  };
}

/** Disk of the process serving the page (the app container), not a shop pool. */
export async function probeHost(): Promise<LiveHost> {
  let diskTotalGb = 0;
  let diskUsedGb = 0;
  try {
    const s = await statfs("/");
    const bsize = Number(s.bsize);
    const total = bsize * Number(s.blocks);
    const free = bsize * Number(s.bavail);
    diskTotalGb = total / 1024 ** 3;
    diskUsedGb = (total - free) / 1024 ** 3;
  } catch {
    diskTotalGb = 0;
    diskUsedGb = 0;
  }
  const memTotal = totalmem();
  const memFree = freemem();
  return {
    hostname: hostname(),
    cores: cpus().length,
    load: loadavg(),
    memTotalGb: memTotal / 1024 ** 3,
    memUsedGb: (memTotal - memFree) / 1024 ** 3,
    diskTotalGb,
    diskUsedGb,
    uptimeSec: uptime(),
  };
}

export function clusterSnapshot(live: LiveHost, ups?: UpsReading | null) {
  return {
    name: CLUSTER_NAME,
    nodes: catalogNodes(),
    storage: POOLS,
    ups: ups ?? upsNow(),
    live,
  };
}
