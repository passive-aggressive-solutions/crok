export const company = {
  name: 'Northline Integration',
  division: 'Controls',
  tagline: 'Plant-floor controls, edge intelligence and systems you own outright.',
  email: 'sales@northline.example',
  phone: '(555) 010-0199',
  phoneHref: 'tel:+15550100199',
  offices: [
    { name: 'Nashville', address: '100 Example Way, Nashville, TN 37000' },
    { name: 'Gallatin', address: '200 Sample Street, Sampletown, TN 37000' },
  ],
};

export const nav = [
  { label: 'Services', href: '/services/' },
  { label: 'Industries', href: '/industries/' },
  { label: 'Projects', href: '/projects/' },
  { label: 'Edge AI Lab', href: '/edge-ai/' },
  { label: 'Parts', href: '/parts/' },
  { label: 'Approach', href: '/approach/' },
  { label: 'About', href: '/about/' },
  { label: 'Careers', href: '/careers/' },
];

/** The same page on the current-site clone, for the lab switcher. Pages with no twin go to its home page. */
export const currentTwin: Record<string, string> = {
  '/about/': 'about/', '/careers/': 'careers/', '/contact/': 'contact/', '/services/': 'services/',
  '/services/plant-floor-controls/': 'services/control-engineering/', '/services/robotics-vision/': 'services/robotics/',
  '/privacy-policy/': 'privacy-policy/', '/thanks/': 'thanks/',
};

export type Service = { slug: string; code: string; title: string; short: string; img: string; lede: string; offers: string[]; deliverables: string[]; slot?: { id: string; kind: string; owner: string } };

export const services: Service[] = [
  { slug: 'plant-floor-controls', code: 'S-01', title: 'Plant-Floor Controls', img: 'controls',
    short: 'Automotive-grade controls for body, paint, final assembly and powertrain-class lines.',
    lede: 'Line controls built to run three shifts, survive model-year changeovers and be maintained by your own people.',
    offers: ['Conveyor, transfer and material-handling controls', 'Line-side station logic, error-proofing and andon', 'Safety design: guarding, light curtains, safe torque off and risk assessment support', 'Launch support with on-site start-up crews through stable production', 'Model-year retrofits planned around shutdown windows'],
    deliverables: ['Commented, structured PLC source you own', 'Electrical drawings kept to as-built', 'I/O checkout and FAT/SAT records', 'Spares list with lead times'] },
  { slug: 'plc-hmi-scada', code: 'S-02', title: 'PLC, HMI and SCADA', img: 'scada',
    short: 'Rockwell-ecosystem controls, clean HMIs and plant data you can actually use.',
    lede: 'From a single machine to a plant-wide supervisory layer, with standards that make the next engineer faster.',
    offers: ['ControlLogix and CompactLogix programming to a documented house standard', 'HMI and SCADA screens designed for operators, not demos', 'Historian, OEE and downtime capture over OPC UA and MQTT', 'Migrations from legacy PLC-5, SLC and obsolete HMIs', 'Alarm rationalization and high-performance HMI practices'],
    deliverables: ['Tag and UDT standard', 'Screen templates and style guide', 'Data model and dashboards', 'Migration cutover plan'],
    slot: { id: '3d-panel', kind: '3D render of a control panel layout', owner: '3D technician' } },
  { slug: 'robotics-vision', code: 'S-03', title: 'Robotics and Vision', img: 'vision',
    short: 'Robot cells, end-of-arm tooling integration and machine vision that holds up on second shift.',
    lede: 'Cells that are safe, recoverable and fast to re-teach, with vision tuned on real parts under real light.',
    offers: ['Robot cell layout, simulation and reach studies', 'Robot programming, recovery paths and cycle-time tuning', 'Vision for presence, gauging, guidance and code reading', 'Open, self-hostable vision pipelines alongside commercial smart cameras', 'Lifecycle programs for existing cells'],
    deliverables: ['Cell simulation and layout', 'Recovery and restart procedures', 'Vision recipes with test-image sets', 'Operator and maintenance training'] },
  { slug: 'edge-ai', code: 'S-04', title: 'Edge AI and Autonomy', img: 'edgeai',
    short: 'On-device AI for inspection, guidance and autonomous equipment, with no cloud dependency.',
    lede: 'Models that run on rugged edge hardware next to the machine, so data stays in the plant and latency stays low.',
    offers: ['Edge AI compute on embedded ML SoCs', 'PoE global-shutter camera rigs and calibration', 'Perception for inspection, guidance and autonomy', 'Safety layers that never depend on the model', 'Model training on your own images, on your own hardware'],
    deliverables: ['Reference hardware bill of materials', 'Versioned models and test sets', 'Safety case notes', 'On-prem retraining runbook'] },
  { slug: 'ot-networks-security', code: 'S-05', title: 'OT Networks and Security', img: 'network',
    short: 'Segmented, documented industrial networks designed around current OT security practice.',
    lede: 'Security that is part of the design from the first drawing, not a scan after start-up.',
    offers: ['Network design: zones, conduits and segmentation', 'Managed switch and firewall configuration', 'Asset inventory and secure remote access patterns', 'Practices aligned with ISA/IEC 62443 guidance', 'Backup, restore and change-control routines'],
    deliverables: ['Network drawings and IP plans', 'Firewall rule documentation', 'Backup and restore tests', 'Remote-access policy'] },
  { slug: 'lifecycle-support', code: 'S-06', title: 'Lifecycle Support', img: 'support',
    short: 'Support after launch: troubleshooting, upgrades, obsolescence plans and training.',
    lede: 'The team that built it stays reachable, and your team gets the knowledge to need us less.',
    offers: ['Planned support blocks and emergency call-out', 'Obsolescence audits and phased upgrade roadmaps', 'Spare-parts planning tied to the parts catalog', 'Hands-on training for maintenance and engineering', 'Remote diagnostics over secure, approved paths'],
    deliverables: ['Installed-base audit', 'Upgrade roadmap', 'Spares plan', 'Training material you keep'] },
];

export const industries = [
  { title: 'Automotive OEM and Tier 1', text: 'Body shop, paint, final assembly, material handling and launch support, built for high-volume truck and SUV plants.' },
  { title: 'EV and battery', text: 'Module and pack assembly, test stations, traceability and the safety design that high-voltage work demands.' },
  { title: 'Manufacturing and machining', text: 'Machine controls, cell automation, vision inspection and line data for discrete manufacturers.' },
  { title: 'Logistics and distribution', text: 'Conveyor and sortation controls, scanning, and warehouse system interfaces.' },
  { title: 'Food, beverage and packaging', text: 'Washdown-rated controls, recipe management, packaging lines and batch records.' },
  { title: 'Water and critical facilities', text: 'SCADA, telemetry, alarming and resilient networks for systems that cannot stop.' },
];

export const projects = [
  { tag: 'Automotive', title: 'Body-shop conveyor controls refresh', place: 'Truck assembly plant, Southeast US', img: 'hero',
    challenge: 'Aging conveyor controls with undocumented logic and long recovery times after faults.',
    approach: 'Phased cutover across planned shutdowns, a new structured program standard, and fault screens that point to the device.',
    outcome: 'Cutover inside the shutdown windows, with maintenance trained on the new standard before the first production week.' },
  { tag: 'Robotics', title: 'Robot cell re-tool for a new model year', place: 'Tier 1 supplier, Kentucky', img: 'vision',
    challenge: 'A welding cell needed new part variants and faster changeover without a rebuild.',
    approach: 'Offline simulation, new tooling I/O, recovery paths for every variant and vision verification of part presence.',
    outcome: 'Variants taught offline and proven in simulation, then validated on the floor during a weekend window.' },
  { tag: 'SCADA', title: 'Downtime and OEE visibility', place: 'Multi-line assembly site', img: 'scada',
    challenge: 'Downtime tracked on paper; no shared view of why lines stopped.',
    approach: 'PLC-side state models, OPC UA and MQTT collection to an on-prem historian, and plain dashboards per line.',
    outcome: 'One trusted downtime record per line, owned and hosted by the plant, with no per-seat licensing.' },
  { tag: 'Edge AI', title: 'Autonomous mower R&D platform', place: 'In-house R&D program', img: 'edgeai',
    challenge: 'Prove that commercial outdoor equipment can run safely on local AI with no cloud link.',
    approach: 'Embedded ML SoC, PoE global-shutter cameras, a hardware safety chain and an open, self-hosted toolchain.',
    outcome: 'A working test platform the division uses to develop perception, guidance and safety patterns for industrial clients.' },
  { tag: 'Migration', title: 'Legacy PLC and HMI migration', place: 'Discrete manufacturer, Tennessee', img: 'support',
    challenge: 'Obsolete processors and HMIs with no spares on the shelf.',
    approach: 'Code conversion with a line-by-line review, new HMIs on templates, and a rollback plan for every cutover.',
    outcome: 'Supported hardware, readable code and drawings that match the panel again.' },
  { tag: 'OT security', title: 'Plant network segmentation', place: 'Manufacturing campus', img: 'network',
    challenge: 'A flat plant network shared by office, machines and vendors.',
    approach: 'Asset inventory, zones and conduits, managed switches and firewalls, and an approved remote-access path.',
    outcome: 'Machines isolated by zone, vendors on audited access, and a documented network the plant can maintain.' },
];

export const parts = [
  { cat: 'Controllers', family: 'ControlLogix 5580 series', use: 'Line and cell controllers', status: 'Active' },
  { cat: 'Controllers', family: 'CompactLogix 5380 series', use: 'Machine and skid controllers', status: 'Active' },
  { cat: 'Controllers', family: 'SLC 500 / PLC-5 (legacy)', use: 'Migration planning and spares', status: 'Legacy' },
  { cat: 'I/O', family: 'FLEX 5000 I/O', use: 'Distributed I/O on EtherNet/IP', status: 'Active' },
  { cat: 'I/O', family: 'POINT I/O', use: 'Panel-mount distributed I/O', status: 'Active' },
  { cat: 'Drives', family: 'PowerFlex 525', use: 'Conveyor and fan drives', status: 'Active' },
  { cat: 'Drives', family: 'PowerFlex 755', use: 'High-performance drive applications', status: 'Active' },
  { cat: 'Motion', family: 'Kinetix 5700', use: 'Multi-axis servo motion', status: 'Active' },
  { cat: 'HMI', family: 'PanelView 5000', use: 'Machine operator terminals', status: 'Active' },
  { cat: 'Safety', family: 'GuardLogix safety controllers', use: 'Integrated safety', status: 'Active' },
  { cat: 'Safety', family: 'Safety relays and light curtains', use: 'Guarding and stops', status: 'Active' },
  { cat: 'Networking', family: 'Stratix managed switches', use: 'Plant-floor Ethernet', status: 'Active' },
];

export const roles = [
  { title: 'Controls Engineer', where: 'Nashville or Gallatin, TN; travel to plant sites', text: 'PLC, HMI and safety design for automotive and manufacturing lines, from design review through launch.' },
  { title: 'Robotics Technician', where: 'Field based', text: 'Robot cell installation, programming support, recovery testing and commissioning.' },
  { title: 'Edge AI / Vision Engineer', where: 'Nashville, TN, hybrid', text: 'Camera rigs, perception models on embedded hardware and the tooling around them.' },
  { title: 'Controls Project Manager', where: 'Nashville, TN', text: 'Owns scope, schedule and customer communication from kickoff through closeout.' },
  { title: 'Panel and Field Technician', where: 'Gallatin, TN', text: 'Panel builds, field wiring, I/O checkout and start-up support.' },
  { title: 'Co-op and Apprentice', where: 'Nashville or Gallatin, TN', text: 'Paid, hands-on time on real projects with a mentor, for students and career changers.' },
];
