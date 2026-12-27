/**
 * Planning copy for the public hardware guide. Figures are estimates.
 * Wording follows the 28 Nov 2026 guide. Do not add claims here.
 */

export type Tier = {
  id: string;
  name: string;
  users: string;
  modules: string;
  hosts: string;
  cpu: string;
  ram: string;
  boot: string;
  db: string;
  files: string;
  backup: string;
  gpu: string;
  net: string;
  virt: string;
  power: string;
  budget: string;
  next: string;
  rpo: string;
  rto: string;
};

export const TIERS: Tier[] = [
  {
    id: "t0",
    name: "0 Solo",
    users: "1–3 people",
    modules: "2–3 modules, for example Estimate, Job, and Time or Expense, with light Vault use",
    hosts: "1 machine running the installer on Debian or Ubuntu. Proxmox is optional.",
    cpu: "4 cores minimum, 6 cores / 12 threads comfortable",
    ram: "16 GB minimum with local AI off, 32 GB recommended",
    boot: "One NVMe, or 2 × 240–480 GB SATA SSD in a mirror (mirror preferred)",
    db: "1 TB NVMe shared by the app, the database, and the model store",
    files: "2–4 TB SSD or HDD. One drive is acceptable only if restores are tested.",
    backup:
      "4 TB local USB or NAS drive plus an encrypted offsite copy (3 copies, 2 media, 1 offsite). Nightly dump.",
    gpu: "Optional. 8–12 GB consumer card (RTX 3060 12 GB or 4060 8 GB class), or CPU-only with AI off or one small model.",
    net: "Wired gigabit. Firewall blocks all inbound; a tunnel or Caddy with a dynamic DNS name reaches the app. No Wi-Fi for the server.",
    virt: "None needed. One install on the machine. With Proxmox, one container for CROK.",
    power: "600–900 VA line-interactive UPS with USB shutdown",
    budget: "$900–$2,500 (about $900–$1,500 CPU-only, plus $300–$600 for a GPU)",
    next: "Add a second drive for a mirror, prove an offsite restore, then add a GPU.",
    rpo: "24 hours (nightly dump)",
    rto: "1–2 days",
  },
  {
    id: "t1",
    name: "1 Team",
    users: "5–15 people",
    modules: "4–7 modules: Estimate, Job, Time, Expense, Vault, CRM, Chat",
    hosts: "1 server running Proxmox on a single node",
    cpu: "8–12 cores",
    ram: "64 GB",
    boot: "2 × 480 GB enterprise SATA SSD with power-loss protection, mirrored",
    db: "2 × 1–2 TB NVMe in a ZFS mirror (the fast pool)",
    files: "ZFS mirror of 2 × 4–8 TB for the Vault volume",
    backup:
      "NAS or second small server with 8–16 TB, nightly dump or pgBackRest, encrypted offsite copy at least weekly",
    gpu: "One 12–16 GB card (RTX 3060 12 GB, 4060 Ti 16 GB, or 4070 Ti Super 16 GB class)",
    net: "Wired gigabit, managed switch, small OPNsense appliance, a separate VLAN for servers",
    virt: "Proxmox containers: app, database, optional staging. ClamAV in the app container or its own.",
    power: "1000–1500 VA UPS with NUT shutdown",
    budget: "$4,000–$9,000",
    next: "Give the database its own container limits, add a staging container, add offsite object storage as a backup target.",
    rpo: "24 hours, or minutes with pgBackRest WAL archiving",
    rto: "4–8 hours",
  },
  {
    id: "t2",
    name: "2 Growing",
    users: "15–50 people",
    modules:
      "8–14 modules including Vault, estimating workbook imports, Manufacturing, Recruit, Chat, and Local AI",
    hosts: "2 hosts (app host, data host) plus a backup node. Proxmox with a quorum device.",
    cpu: "App host 12–16 cores, data host 8–12 cores",
    ram: "App host 64 GB, database container 32 GB dedicated, data host 64–128 GB (ZFS cache)",
    boot: "2 × 480 GB enterprise SATA SSD with power-loss protection, mirrored, per host",
    db: "Separate database container on 2 × 1.92–3.84 TB enterprise NVMe in a mirror",
    files:
      "ZFS, 4–6 × 8–12 TB as raidz2 or mirrors, 16–40 TB usable. One volume per module through the volume agent.",
    backup:
      "Dedicated backup node with 40 TB or more, pgBackRest for Postgres, encrypted offsite copy or a second-site replica",
    gpu: "One 24 GB card (RTX 3090 or 4090 class) in its own container behind the AI gateway. Two model sections of about 3 models, loaded one at a time.",
    net: "2.5–10 GbE between hosts, OPNsense, VLANs for servers, storage, AI, and staff",
    virt: "Containers: app, database, staging, ClamAV, AI gateway, and optionally deploy/CI",
    power: "1500–3000 VA rack UPS, NUT, shutdown test each quarter",
    budget: "$12,000–$30,000",
    next: "Second app node, a Postgres replica, a second GPU. High-availability pairing is coming soon.",
    rpo: "15 minutes or less",
    rto: "2–4 hours",
  },
  {
    id: "t3",
    name: "3 Mid-size",
    users: "50–250 people across 2–5 locations",
    modules: "All modules, with heavy Vault, Manufacturing, Receiving, and AI use",
    hosts:
      "Planning target, coming soon for HA: 3-node Proxmox cluster, an app pair, a database pair, separate storage and AI nodes",
    cpu: "App nodes 16–24 cores each, database nodes 16–32 cores",
    ram: "App nodes 64–128 GB each, database nodes 128–256 GB",
    boot: "Mirrored power-loss-protected SATA SSDs on every node",
    db: "Planning target, coming soon: Postgres primary plus streaming replica, each on 2–4 × 3.84–7.68 TB enterprise NVMe",
    files:
      "Dedicated ZFS storage node with 60–200 TB usable, with replication to a second node as a later step",
    backup:
      "pgBackRest repository, ZFS copies, and an encrypted offsite copy. Restore tested every quarter. HA pairing is coming soon.",
    gpu: "AI node with 1–2 × 24 GB cards, or one 48 GB card. The Documents section gets its own card when a second is present.",
    net: "10 GbE core. Site-to-site VPN with two WAN links at the hub. One firewall per site.",
    virt: "Proxmox cluster is the planning target. HA app pairing is coming soon; operators who need a pair today build it themselves.",
    power: "3 kVA or larger online UPS per rack and a runtime or generator plan",
    budget: "$40,000–$120,000, plus $2,000–$6,000 for each extra site edge",
    next: "A second region pod and a disaster recovery site, when multi-region support ships.",
    rpo: "5 minutes or less (planning target)",
    rto: "1 hour (planning target)",
  },
  {
    id: "t4",
    name: "4 Enterprise",
    users: "250 or more people across N locations in several regions",
    modules: "All modules, several companies per region",
    hosts:
      "Planning target, coming soon: one regional pod per major region plus a disaster recovery site",
    cpu: "Per pod, as Tier 3. Add app nodes by concurrent users.",
    ram: "Per pod, as Tier 3. Database nodes 256–512 GB.",
    boot: "Mirrored power-loss-protected SSDs on every node",
    db: "Planning target, coming soon: HA Postgres per pod, with an asynchronous replica in a second region",
    files:
      "ZFS storage nodes per region, 200 TB to 1 PB. Object storage only as a backup target. Cross-region replication is coming soon.",
    backup:
      "pgBackRest to storage in two regions plus an immutable copy, and a warm disaster recovery site. Multi-region replication is coming soon.",
    gpu: "Pool of 4–16 GPUs (24–48 GB) behind the gateway across at least 2 sites, with interactive work ahead of batch",
    net: "Dual ISP per site, mesh VPN or SD-WAN, one central firewall policy, split DNS, latency targets per region",
    virt: "Proxmox clusters per region is the planning target. Use Kubernetes only if the team already runs it.",
    power: "Colocation or datacenter feeds A and B, UPS, generator",
    budget: "$250,000–$1,000,000 or more for 3–5 regions, about $60,000–$200,000 per region",
    next: "Per-region capacity reviews, failover drills, and a hardware refresh cycle, once multi-region ships.",
    rpo: "15 minutes across regions, seconds inside a pod (planning target)",
    rto: "1–4 hours for a regional failover (planning target)",
  },
];

export type SummaryRow = {
  id: string;
  tier: string;
  people: string;
  modules: string;
  cpu: string;
  gpu: string;
  storage: string;
  backup: string;
};

export const SUMMARY_ROWS: SummaryRow[] = [
  {
    id: "t0",
    tier: "0 Solo",
    people: "1–3",
    modules: "2–3",
    cpu: "4–6 cores, 16–32 GB",
    gpu: "Optional 8–12 GB",
    storage: "1 TB NVMe + 2–4 TB files",
    backup: "3-2-1, nightly dump",
  },
  {
    id: "t1",
    tier: "1 Team",
    people: "5–15",
    modules: "4–7",
    cpu: "8–12 cores, 64 GB",
    gpu: "12–16 GB",
    storage: "1–2 TB NVMe + 4–8 TB files",
    backup: "NAS + weekly offsite",
  },
  {
    id: "t2",
    tier: "2 Growing",
    people: "15–50",
    modules: "8–14",
    cpu: "12–16 cores, 64–128 GB",
    gpu: "24 GB",
    storage: "2–4 TB NVMe + 16–40 TB files",
    backup: "Backup node + nightly offsite",
  },
  {
    id: "t3",
    tier: "3 Mid-size",
    people: "50–250, 2–5 sites",
    modules: "All",
    cpu: "16–32 cores, 64–256 GB",
    gpu: "1–2 × 24 GB",
    storage: "NVMe + 60–200 TB",
    backup: "Offsite + quarterly restore. HA: coming soon",
  },
  {
    id: "t4",
    tier: "4 Enterprise",
    people: "250+, N sites",
    modules: "All",
    cpu: "Per region, as Tier 3",
    gpu: "Pool of 4–16",
    storage: "200 TB–1 PB / region",
    backup: "Two-region copies, DR site. Multi-region: coming soon",
  },
];

export const SUMMARY_LINKS = [
  { key: "people", label: "People", mark: "§1", href: "#people" },
  { key: "modules", label: "Modules", mark: "§1", href: "#people" },
  { key: "cpu", label: "CPU / RAM", mark: "§2", href: "#cpu" },
  { key: "gpu", label: "GPU", mark: "§3", href: "#gpu" },
  { key: "storage", label: "Storage", mark: "§4", href: "#storage" },
  { key: "backup", label: "Backup", mark: "§5", href: "#backup" },
] as const;

export const GUIDE_SECTIONS = [
  { id: "people", label: "1. People and modules" },
  { id: "cpu", label: "2. CPU and RAM" },
  { id: "gpu", label: "3. GPU and local models" },
  { id: "storage", label: "4. Storage and growth" },
  { id: "backup", label: "5. Backup" },
  { id: "network", label: "6. Network, power, and hosts" },
  { id: "tiers", label: "Tier details" },
  { id: "reference", label: "Reference build and upgrades" },
  { id: "status", label: "Shipped vs coming soon" },
] as const;

export const MODULE_ROWS: string[][] = [
  ["Me, settings, Approvals, Feedback", "Light", "Always on. No extra host."],
  [
    "Estimate and catalogs",
    "Medium, bursty",
    "Worker capped at 1 CPU and 2 GB per unit. A large catalog wants database RAM.",
  ],
  [
    "Job, Time, Labor, Account, Report, CRM",
    "Light to medium",
    "Reports slow first. Add database RAM before CPU.",
  ],
  ["Expense", "Medium", "Receipt images up to 8 MB. Optional local model; a GPU helps at volume."],
  [
    "Vault",
    "Heavy on storage",
    "Files, revisions, and a DXF cache. Browser preview cap 8 MB; DWG conversion cap 32 MB and 20 seconds, one at a time. Plan for ClamAV, LibreDWG, and ZFS.",
  ],
  [
    "Manufacturing, Receiving, Shipping",
    "Medium to heavy",
    "In development. Ledger writes want fast, power-loss-protected database disks.",
  ],
  ["Recruit", "Medium", "About 2 GB RAM for ClamAV signatures."],
  [
    "Chat",
    "Light CPU, heavy call bandwidth",
    "Calls need a TURN relay on UDP 3478, TCP 5349, and UDP 49160–49200.",
  ],
  [
    "Apps (documents, sheets, slides)",
    "Heavy per editor",
    "Optional OnlyOffice on its own host. Size by concurrent editors.",
  ],
  ["Local AI", "GPU bound", "One card serves one loaded model at a time today. See §3."],
  [
    "Windows desktops",
    "Guests are heavy",
    "Budget the Windows machines as their own virtual machines.",
  ],
  [
    "Infrastructure and Diagnostics",
    "Light",
    "Optional. Needs read access to the hosts it watches.",
  ],
];

export const CPU_ROWS: string[][] = [
  [
    "CROK app server",
    "Always",
    "2–4 cores, 4–16 GB. Listens on loopback, with a reverse proxy or tunnel in front.",
  ],
  ["crok-worker", "Queued imports", "1 core and 2 GB per unit (unit cap)."],
  ["PostgreSQL 17", "Always", "4–32 cores, 8–256 GB by tier. Own host from Tier 2."],
  ["ClamAV", "Recruit and uploads", "About 2 GB RAM, 1–2 cores."],
  [
    "Ollama and AI gateway",
    "Local AI",
    "A GPU plus 16–64 GB host RAM and model-store disk. See §3.",
  ],
  [
    "LibreDWG (dwg2dxf)",
    "Vault DWG preview",
    "1 core while converting. A separate GPL program, never bundled into CROK.",
  ],
  [
    "Volume agent and ZFS",
    "Vault and module files",
    "As a starting rule, plan 1 GB RAM of ZFS cache per 1 TB.",
  ],
  ["Caddy or an outbound tunnel", "Unless the other is used", "Under 1 GB."],
  [
    "pgBackRest",
    "Recommended from Tier 1",
    "A repository 1–3 times the database size, on the database host.",
  ],
  ["OnlyOffice", "Optional", "4 cores and 8 GB to start, on its own host."],
  [
    "CI runner",
    "Optional, for teams that build CROK",
    "About 8 cores and 8 GB each. A production build peaks in memory.",
  ],
  ["Coturn", "Chat calls", "1–2 cores plus public bandwidth."],
];

export const GPU_ROWS: string[][] = [
  [
    "None (CPU-only)",
    "Any",
    "AI off, or one model of 3B or less, slow. Fine for 1–3 people who rarely use AI.",
  ],
  [
    "8 GB",
    "RTX 4060 8 GB, 3060 Ti class",
    "One 7–8B chat model. Models swap in and out, so the first reply after a swap is slow.",
  ],
  [
    "12 GB",
    "RTX 3060 12 GB class",
    "An 8–12B model, or SDXL-class images. Best-value entry for Tiers 0 and 1.",
  ],
  [
    "16 GB",
    "RTX 4060 Ti 16 GB, 4070 Ti Super class",
    "A 14B model with a longer context. Comfortable for a team of 15.",
  ],
  [
    "24 GB",
    "RTX 3090 or 4090 class",
    "A 30B 4-bit model. Tier 2 default. Only one large model loads at a time.",
  ],
  [
    "48 GB",
    "2 × 24 GB, or one 48 GB card",
    "A 70B 4-bit model with a modest context, or both sections loaded together. Prefer one section per card.",
  ],
  [
    "96 GB or more",
    "4 × 24 GB or professional cards",
    "A 70B model at higher precision, long context, or several users at once. Tier 3 and 4 planning target.",
  ],
];

export const STORAGE_ROWS: string[][] = [
  [
    "0 Solo",
    "1 NVMe, or a 2-drive SATA mirror",
    "1 TB NVMe, shared with the app and models",
    "2–4 TB SSD or HDD",
  ],
  [
    "1 Team",
    "2 × 480 GB enterprise SATA, mirrored",
    "2 × 1–2 TB NVMe, ZFS mirror",
    "2 × 4–8 TB ZFS mirror",
  ],
  [
    "2 Growing",
    "Mirrored enterprise SATA, per host",
    "2 × 1.92–3.84 TB enterprise NVMe",
    "16–40 TB usable ZFS",
  ],
  [
    "3 Mid-size",
    "Mirrored enterprise SATA, every node",
    "2–4 × 3.84–7.68 TB enterprise NVMe",
    "60–200 TB usable",
  ],
  [
    "4 Enterprise",
    "Mirrored enterprise SATA, every node",
    "Per region, as Tier 3",
    "200 TB–1 PB per region",
  ],
];

export const BACKUP_ROWS: string[][] = [
  [
    "0 Solo",
    "Nightly dump",
    "Copy to a local drive",
    "Encrypted copy weekly",
    "24 hours",
    "1–2 days",
  ],
  [
    "1 Team",
    "Nightly dump; pgBackRest recommended",
    "ZFS snapshots to a NAS",
    "Encrypted, weekly or nightly",
    "24 hours, or minutes with WAL archiving",
    "4–8 hours",
  ],
  [
    "2 Growing",
    "pgBackRest with WAL archiving",
    "ZFS snapshots to a backup node",
    "Encrypted, nightly",
    "15 minutes or less",
    "2–4 hours",
  ],
  [
    "3 Mid-size",
    "pgBackRest. A live replica is coming soon.",
    "ZFS copies, second node later",
    "Encrypted, nightly, restore tested quarterly",
    "5 minutes or less, planning target",
    "1 hour, planning target",
  ],
  [
    "4 Enterprise",
    "pgBackRest in two regions. Multi-region replicas: coming soon.",
    "Per-region pools; cross-region copy coming soon",
    "Immutable copy and a DR site, planning target",
    "15 minutes across regions, planning target",
    "1–4 hours, planning target",
  ],
];

export const BACKUP_POINTS = [
  "Use 3-2-1: 3 copies, 2 kinds of media, 1 offsite. Encrypt backups before they leave the site, and keep the key apart from the backup.",
  "A backup that has never been restored is a guess. Restore to a scratch machine at least once per quarter.",
  "A replica is not a backup: it copies a mistake just as fast.",
  "Company archives export and restore encrypted. Major delete, import, and restore actions require MFA step-up.",
];

export const NETWORK_ROWS: string[][] = [
  [
    "0 Solo",
    "1 machine, Debian or Ubuntu",
    "Wired gigabit, default-deny inbound",
    "600–900 VA UPS, USB shutdown",
  ],
  [
    "1 Team",
    "1 Proxmox node",
    "Wired gigabit, servers on their own VLAN",
    "1000–1500 VA UPS, NUT shutdown",
  ],
  [
    "2 Growing",
    "App host, data host, backup node",
    "2.5–10 GbE between hosts, VLANs for storage and AI",
    "1500–3000 VA UPS, quarterly shutdown test",
  ],
  [
    "3 Mid-size",
    "Cluster layout is a planning target. HA pairing: coming soon.",
    "10 GbE core, site-to-site VPN",
    "3 kVA or larger online UPS per rack",
  ],
  [
    "4 Enterprise",
    "Per-region pods and a DR site are coming soon.",
    "Dual ISP per site, mesh VPN or SD-WAN",
    "Datacenter feeds A and B, UPS, generator",
  ],
];

export const NETWORK_POINTS = [
  "Wire every server. Wi-Fi is for staff devices only.",
  "Keep the app and the database in the same site. As a planning target, keep their round trip under 2 ms.",
  "Put the GPU on a segment with no default route. Models and packages are pulled in on purpose, never at run time.",
  "Buy hosts with TPM 2.0. Sealing data keys to the TPM is coming soon.",
  "Use ZFS native encryption or full-disk encryption on file and database storage.",
  "A UPS buys time for a clean shutdown. Test the shutdown path, not just the battery.",
];

export const REFERENCE_LINES: { label: string; value: string }[] = [
  {
    label: "Hosts",
    value:
      "Two Proxmox nodes on dual-socket workstation-class towers with many RAM slots and PCIe lanes",
  },
  { label: "Boot", value: "Enterprise SATA SSDs with power-loss protection, mirrored" },
  { label: "Fast pool", value: "ZFS on NVMe" },
  {
    label: "File pool",
    value: "ZFS mirrors for Vault and module volumes, one dataset per volume with a quota",
  },
  { label: "Production app container", value: "4 cores, about 16 GB RAM" },
  {
    label: "Production database container",
    value: "4 cores, 8 GB RAM, Postgres 17 with TLS and pgBackRest",
  },
  { label: "Staging container", value: "4 cores, 4 GB RAM, app and database together" },
  {
    label: "CI runners",
    value:
      "Several containers of 6–10 cores and 8–10 GB each, because production builds and the security scan peak in memory",
  },
  {
    label: "GPU",
    value:
      "One RTX 4090 (24 GB) in its own container behind the gateway, shared by Local AI and an optional coder runner",
  },
  {
    label: "Network",
    value:
      "Open source firewall, outbound tunnels for production and staging, app on loopback only",
  },
];

export const UPGRADE_STEPS: { title: string; detail: string }[] = [
  {
    title: "Tier 0 to Tier 1",
    detail:
      "Mirror the boot and data drives, add a NAS or second box for backups, move to Proxmox containers, and add a 12–16 GB GPU.",
  },
  {
    title: "Tier 1 to Tier 2",
    detail:
      "Give the database its own container and storage, add pgBackRest and a staging container, then move files to a ZFS pool with a volume per module.",
  },
  {
    title: "Tier 2 to Tier 3",
    detail:
      "Coming soon for HA: a second app node, a Postgres replica, a dedicated storage node, and a separate AI node. Connect sites with site-to-site VPN.",
  },
  {
    title: "Tier 3 to Tier 4",
    detail:
      "Coming soon: one pod per region, replication across regions, a disaster recovery site, and a GPU pool behind the gateway across sites.",
  },
  {
    title: "At every step",
    detail:
      "Take a backup, restore it somewhere else, write down the rollback, and change one thing at a time.",
  },
];

export const STATUS_ROWS: string[][] = [
  [
    "Self-hosted installer, Caddy or tunnel, signed updates",
    "Shipped",
    "No required cloud service and no subscription. crok update dumps the database first.",
  ],
  [
    "Everything behind sign-in",
    "Shipped",
    "Every page and API requires sign-in except the public landing page and an optional careers host.",
  ],
  [
    "Passkeys, secure email link, MFA step-up",
    "Shipped",
    "Step-up is required for every major delete, import, and restore. No SMS codes.",
  ],
  [
    "Encrypted company archive export and restore",
    "Shipped",
    "Encrypt backups before they leave the site.",
  ],
  [
    "Nightly dump with retention",
    "Shipped",
    "Keeps a set number of dumps and days, controlled by the environment file.",
  ],
  [
    "Volume agent and ZFS volumes",
    "Shipped",
    "Create and resize with a quota. Replicate and move are coming soon.",
  ],
  [
    "Local AI on a consumer GPU",
    "Shipped, beta",
    "Gateway plus Ollama. One card, one loaded model at a time.",
  ],
  [
    "pgBackRest",
    "Operator task",
    "Used on the reference database host. Not set up by the installer.",
  ],
  [
    "Model disk warning at 70% and block at 90%",
    "Coming soon",
    "Described in the local AI design, not enforced by the app today.",
  ],
  [
    "TPM sealing of keys",
    "Coming soon",
    "Buy hosts with a TPM now. Sealing is designed, not built.",
  ],
  [
    "HA app pair and Postgres replica automation",
    "Coming soon",
    "Not in the installer. Operators can build a pair today. Tier 3 is the hardware target.",
  ],
  [
    "Multi-region pods and cross-region replication",
    "Coming soon",
    "A direction for Tier 4, not a shipped feature.",
  ],
];

export const GUIDE_CHECKLIST: { text: string; done: boolean; meta: string }[] = [
  {
    text: "Measured CPU and RAM per module on the reference build",
    done: false,
    meta: "Status as of 28 Nov 2026: not yet measured",
  },
  { text: "Measured DWG conversion time versus file size", done: false, meta: "Not yet measured" },
  { text: "Measured model load times per VRAM tier", done: false, meta: "Not yet measured" },
  {
    text: "Real storage growth per user from a live company",
    done: false,
    meta: "Replace the estimator defaults when available",
  },
  {
    text: "Trimmed v0.2: one summary chart, details below, coming-soon labels",
    done: true,
    meta: "28 Nov 2026",
  },
];

export const GUIDE_HISTORY: { lead: string; title: string; detail: string }[] = [
  {
    lead: "28 Nov 2026",
    title: "Version 0.2",
    detail:
      "Trimmed to a screen-width summary chart with references to the detail sections. Added a link to https://crok.us.com. Marked HA and multi-region as coming soon.",
  },
  {
    lead: "28 Nov 2026",
    title: "Version 0.1",
    detail:
      "First draft: five tiers, module sizing, GPU table, storage estimator, backup targets, and upgrade path.",
  },
];

export const GUIDE_SOURCES = [
  "docs/self-host.md",
  "docs/self-host-prod.md",
  "docs/architecture.md",
  "docs/crok-worker.md",
  "docs/drawing-preview.md",
  "docs/local-ai-secure-design.md",
  "docs/mfa-step-up.md",
  "ops/storage/README.md",
  "packaging/modules/manifest",
] as const;

export type TierLine = { label: string; value: string };

export function tierLines(tier: Tier): TierLine[] {
  return [
    { label: "People", value: tier.users },
    { label: "Modules", value: tier.modules },
    { label: "Hosts", value: tier.hosts },
    { label: "CPU", value: tier.cpu },
    { label: "RAM", value: tier.ram },
    { label: "Boot", value: tier.boot },
    { label: "Database storage", value: tier.db },
    { label: "File storage", value: tier.files },
    { label: "Backup (3-2-1)", value: tier.backup },
    { label: "GPU and models", value: tier.gpu },
    { label: "Network", value: tier.net },
    { label: "Virtualization layout", value: tier.virt },
    { label: "Power", value: tier.power },
    { label: "Budget (estimate)", value: tier.budget },
    { label: "RPO / RTO targets", value: `${tier.rpo} / ${tier.rto}` },
    { label: "Add next", value: tier.next },
  ];
}

export type GrowthInput = {
  users: string;
  vaultGb: string;
  dbMb: string;
  years: string;
  modelGb: string;
  snapPct: string;
};

export const GROWTH_DEFAULTS: GrowthInput = {
  users: "10",
  vaultGb: "20",
  dbMb: "100",
  years: "3",
  modelGb: "80",
  snapPct: "30",
};

export type GrowthResult = {
  years: number;
  rows: string[][];
  totalEnd: string;
  usable: string;
  rawMirror: string;
  backup: string;
};

function nonNeg(s: string, d: number): number {
  const v = Number.parseFloat(s);
  return Number.isFinite(v) && v >= 0 ? v : d;
}

export function gb(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(1)} TB`;
  return `${v.toFixed(0)} GB`;
}

/** Starting guesses. The 0.70 divisor keeps the pool under a 70% warning line. */
export function growthEstimate(input: GrowthInput): GrowthResult {
  const u = nonNeg(input.users, 0);
  const vg = nonNeg(input.vaultGb, 0);
  const dm = nonNeg(input.dbMb, 0);
  const yrs = Math.min(10, Math.max(1, Math.round(nonNeg(input.years, 3))));
  const mg = nonNeg(input.modelGb, 0);
  const sp = nonNeg(input.snapPct, 0);
  const rows: string[][] = [];
  for (let y = 1; y <= yrs; y++) {
    const files = u * vg * y;
    const db = (u * dm * y) / 1024;
    const total = files + db + mg;
    rows.push([
      `Year ${y}`,
      gb(files),
      gb(db),
      gb(mg),
      gb(total),
      gb((total * (1 + sp / 100)) / 0.7),
    ]);
  }
  const totalEnd = u * vg * yrs + (u * dm * yrs) / 1024 + mg;
  const withSnaps = totalEnd * (1 + sp / 100);
  const usableNeeded = withSnaps / 0.7;
  return {
    years: yrs,
    rows,
    totalEnd: gb(totalEnd),
    usable: gb(usableNeeded),
    rawMirror: gb(usableNeeded * 2),
    backup: gb(withSnaps * 2),
  };
}
