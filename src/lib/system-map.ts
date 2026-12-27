export type MapNode = {
  id: string;
  layer: "Hardware" | "Software" | "Web";
  name: string;
  where: string;
  does: string;
};

/** Show-and-tell for the person in the back of the IT room. */
export const SYSTEM_MAP: MapNode[] = [
  {
    id: "node1",
    layer: "Hardware",
    name: "Atlanta \u00b7 NODE-1",
    where: "192.0.2.30",
    does: "Proxmox host. Runs the CROK app (the app container), the database (the database container), the rack watcher (the rack watcher container) and the 24 GB RTX 4090 used for receipt photos and long documents.",
  },
  {
    id: "gpu",
    layer: "Hardware",
    name: "RTX 4090",
    where: "Atlanta",
    does: "Reads receipt photos and scores long bid packets. Those timers post straight to CROK on the app container. Also has a power, temperature, and load pulse. Not on the public internet.",
  },
  {
    id: "node2",
    layer: "Hardware",
    name: "Nashville \u00b7 NODE-2",
    where: "192.0.2.28",
    does: "Second Proxmox vote. One site can drop and the cluster still has quorum.",
  },
  {
    id: "node3",
    layer: "Hardware",
    name: "Busy Ranch \u00b7 NODE-3",
    where: "192.0.2.52",
    does: "Third corosync vote in the example-cluster cluster, next to Atlanta and Nashville. Pool nas: raidz2, six 14 TB disks.",
  },
  {
    id: "ups",
    layer: "Hardware",
    name: "Vertiv UPS",
    where: "192.0.2.156",
    does: "Shop power. NUT on the LAN posts charge, load, and runtime. Cloudflare is not in this path.",
  },
  {
    id: "edgekit",
    layer: "Hardware",
    name: "EdgeKit Modalix",
    where: "192.0.2.82",
    does: "Monitored DevKit. A missed ping, or a Sentinel heartbeat 150 seconds or older, is a Diagnostics fault. Sentinel posts about every 5 seconds. Receipt photos stay on the 4090.",
  },
  {
    id: "palette",
    layer: "Hardware",
    name: "Palette workstation",
    where: "192.0.2.86",
    does: "x86 desk that builds and points work at the Modalix. It is not the DevKit.",
  },
  {
    id: "crok",
    layer: "Software",
    name: "CROK",
    where: "crok.us.com",
    does: "Estimates, jobs, time, expense, reports, chat, people, and files. Reads and writes the database. Reports run here on live data. The old report service on the old report container is no longer used.",
  },
  {
    id: "auth",
    layer: "Software",
    name: "Shop lock",
    where: "Better Auth + authenticator",
    does: "Email and password, then a six-digit code. A passed code is a major change. A click is not.",
  },
  {
    id: "db",
    layer: "Software",
    name: "Postgres",
    where: "the database container · Postgres 17",
    does: "Parts, assemblies, estimates, jobs, the file shelf, pings, and the change book. One database. A file is stored once.",
  },
  {
    id: "ingest",
    layer: "Software",
    name: "LAN ingest",
    where: "Guest \u00b7 lan_ingest.py",
    does: "Legacy. Ran on the estimate guest, which has been removed. The rack watcher and GPU timers now post straight to CROK. The desk cannot ping 192.0.2.0/24.",
  },
  {
    id: "ping",
    layer: "Software",
    name: "Rack watcher",
    where: "the rack watcher container \u00b7 192.0.2.160",
    does: "Pings Atlanta, Nashville, Vertiv, EdgeKit, Palette, and itself every 20 seconds. Posts directly to crok.us.com.",
  },
  {
    id: "nut",
    layer: "Software",
    name: "NUT",
    where: "UPS monitor",
    does: "Reads the Vertiv on the LAN and posts /api/ups. No Cloudflare hop.",
  },
  {
    id: "cf",
    layer: "Web",
    name: "Cloudflare",
    where: "crok.us.com",
    does: "The public name in front of the desk. Shop heartbeats do not need it. People in a browser do. office.crok.us.com is OnlyOffice on the office container. files.crok.us.com is the encrypted drop and job file host on the files container.",
  },
  {
    id: "github",
    layer: "Web",
    name: "Forgejo",
    where: "crok/CROK · 192.0.2.27",
    does: "Source of truth. git.example.com is the same host. GitHub mirrors main and tags. Every push to main runs typecheck, tests, and a build. The self-hosted deploy runs only when that check passes.",
  },
];
