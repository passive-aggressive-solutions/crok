/**
 * Sample family sample companies. Shop ids 20000-20005 only.
 * Every person, client, address, project, and price here is fictional.
 * Company names are the real family brands with " (Sample)" on the end.
 * Part numbers are written to look like manufacturer catalog numbers; prices are
 * ballpark list prices for a demo, not a quote.
 */

export type SamplePart = readonly [partNumber: string, description: string, partType: string, uom: string, unitCost: number, listPrice: number];
export type SampleTab = readonly [section: "Labor" | "Equipment" | "Subcontract", code: string, name: string, uom: string, unitCost: number];
export type SampleLine = readonly [section: string, code: string, qty: number];

export type SampleProject = {
  number: string;
  seq: number;
  name: string;
  clientKey: string;
  description: string;
  /** Always a draft. A published estimate is frozen by the estimate lock and could not be removed. */
  stage: "draft";
  lines: readonly SampleLine[];
};

export type SampleCompany = {
  shopId: string;
  name: string;
  industry: string;
  markup: { overhead: number; profit: number; tax: number };
  offices: readonly { code: string; name: string; main: boolean; address: string; city: string; region: string; postal: string; phone: string }[];
  people: readonly { name: string; email: string; role: string; office: string; manager: boolean }[];
  clients: readonly { key: string; name: string; kind: "customer" | "prospect"; phone: string; address: string }[];
  parts: readonly SamplePart[];
  tabs: readonly SampleTab[];
  projects: readonly SampleProject[];
};

const KY = { overhead: 0.1, profit: 0.12, tax: 0.06 };

export const SAMPLE_COMPANIES: readonly SampleCompany[] = [
  {
    shopId: "20000",
    name: "Northfield Construction (Sample)",
    industry: "General Contracting",
    markup: { overhead: 0.08, profit: 0.06, tax: 0.06 },
    offices: [
      { code: "LOU", name: "Louisville headquarters", main: true, address: "100 Sample Pkwy", city: "Louisville", region: "KY", postal: "40223", phone: "502-555-0100" },
      { code: "LEX", name: "Lexington office", main: false, address: "20 Sample Broadway", city: "Lexington", region: "KY", postal: "40508", phone: "859-555-0101" },
      { code: "IND", name: "Indianapolis office", main: false, address: "40 Sample St", city: "Indianapolis", region: "IN", postal: "46224", phone: "317-555-0102" },
      { code: "NSH", name: "Nashville office", main: false, address: "60 Sample Ave N", city: "Nashville", region: "TN", postal: "37208", phone: "615-555-0103" },
    ],
    people: [
      { name: "Grant Whitaker", email: "grant.whitaker@northfield-sample.invalid", role: "chief_estimator", office: "LOU", manager: true },
      { name: "Renee Calloway", email: "renee.calloway@northfield-sample.invalid", role: "project_manager", office: "LOU", manager: true },
      { name: "Travis Boone", email: "travis.boone@northfield-sample.invalid", role: "estimator", office: "IND", manager: false },
      { name: "Lydia Marsh", email: "lydia.marsh@northfield-sample.invalid", role: "estimator", office: "NSH", manager: false },
    ],
    clients: [
      { key: "bma", name: "Bluegrass Motor Assembly", kind: "customer", phone: "502-555-2100", address: "1 Assembly Way, Louisville, KY" },
      { key: "ohv", name: "Ohio Valley Stamping Works", kind: "customer", phone: "502-555-2101", address: "77 Press Rd, Louisville, KY" },
      { key: "rsh", name: "Riverside Specialty Health", kind: "prospect", phone: "502-555-2102", address: "300 Clinic Dr, Louisville, KY" },
    ],
    parts: [
      ["RMC-4000-57", "Ready-mix concrete, 4,000 psi, #57 stone, delivered", "Concrete", "cy", 168, 182],
      ["RMC-5000-FB", "Ready-mix concrete, 5,000 psi slab mix with macro fiber, delivered", "Concrete", "cy", 192, 208],
      ["A615-60-05", "Rebar #5 Grade 60, ASTM A615, fabricated and tagged", "Reinforcing", "ton", 1380, 1520],
      ["WWR-6X6-W29", "Welded wire reinforcement 6x6 W2.9xW2.9, 8x20 sheet", "Reinforcing", "ea", 68, 79],
      ["A992-W14X30", "Wide-flange beam W14x30, ASTM A992, fabricated and primed", "Structural Steel", "ton", 3950, 4400],
      ["A500-HSS8X8", "HSS column 8x8x3/8, ASTM A500 Gr C, fabricated", "Structural Steel", "ton", 4150, 4600],
      ["F1554-36-75", "Anchor rod 3/4 x 18 in, ASTM F1554 Gr 36, with nuts and washers", "Structural Steel", "ea", 21, 26],
      ["B-15-20GA", "Roof deck 1.5 in Type B, 20 ga galvanized", "Deck", "sq", 365, 410],
      ["IMP-KS-3-24", "Insulated metal wall panel 3 in, 24 ga, R-21", "Envelope", "sf", 21.5, 24.75],
      ["TPO-60-MF", "TPO roofing 60 mil, mechanically fastened, with 3 in polyiso", "Roofing", "sq", 640, 715],
      ["CMU-8-NW", "Concrete masonry unit 8 in, normal weight", "Masonry", "ea", 2.85, 3.3],
      ["OHD-1214-INS", "Overhead sectional door 12x14, insulated, with operator", "Openings", "ea", 7400, 8350],
      ["AC-BASE-3", "Asphalt base course 3 in, placed and compacted", "Sitework", "ton", 96, 108],
      ["EPX-FLR-3", "Epoxy floor coating, 3 coat, plant floor", "Finishes", "sf", 6.4, 7.5],
    ],
    tabs: [
      ["Labor", "LAB-010", "Superintendent", "hr", 98],
      ["Labor", "LAB-020", "Carpenter / concrete finisher", "hr", 72],
      ["Labor", "LAB-030", "Ironworker", "hr", 84],
      ["Labor", "LAB-040", "General laborer", "hr", 52],
      ["Equipment", "EQU-010", "90-ton hydraulic crane with operator", "day", 2850],
      ["Equipment", "EQU-020", "Telehandler 10K", "day", 465],
      ["Subcontract", "SUB-010", "Special inspections and testing", "lot", 18500],
      ["Subcontract", "SUB-020", "Electrical and lighting allowance", "lot", 285000],
    ],
    projects: [
      {
        number: "E-26-0101", seq: 101, name: "East Press Line Addition", clientKey: "ohv",
        description: "Sample project (fictional). Design-build 20,000 SF press line addition on an existing stamping plant, 96-day fast track.",
        stage: "draft",
        lines: [
          ["Sitework", "AC-BASE-3", 1400], ["Sitework", "LAB-040", 960],
          ["Concrete", "RMC-5000-FB", 820], ["Concrete", "A615-60-05", 42], ["Concrete", "F1554-36-75", 220], ["Concrete", "LAB-020", 3200],
          ["Steel and envelope", "A992-W14X30", 145], ["Steel and envelope", "A500-HSS8X8", 38], ["Steel and envelope", "B-15-20GA", 205], ["Steel and envelope", "IMP-KS-3-24", 16800], ["Steel and envelope", "TPO-60-MF", 205], ["Steel and envelope", "LAB-030", 4100], ["Steel and envelope", "EQU-010", 34],
          ["General conditions", "LAB-010", 820], ["General conditions", "SUB-010", 1], ["General conditions", "SUB-020", 1],
        ],
      },
      {
        number: "E-26-0102", seq: 102, name: "Body Shop Expansion, Phase 2", clientKey: "bma",
        description: "Sample project (fictional). 30,000 SF high-bay body shop expansion with three robot pits at an automotive assembly plant, Louisville KY.",
        stage: "draft",
        lines: [
          ["Concrete", "RMC-4000-57", 640], ["Concrete", "RMC-5000-FB", 1250], ["Concrete", "A615-60-05", 70], ["Concrete", "WWR-6X6-W29", 210], ["Concrete", "LAB-020", 5200],
          ["Steel and envelope", "A992-W14X30", 230], ["Steel and envelope", "A500-HSS8X8", 60], ["Steel and envelope", "B-15-20GA", 305], ["Steel and envelope", "IMP-KS-3-24", 22400], ["Steel and envelope", "TPO-60-MF", 305], ["Steel and envelope", "OHD-1214-INS", 4], ["Steel and envelope", "LAB-030", 6400], ["Steel and envelope", "EQU-010", 52],
          ["Finishes", "EPX-FLR-3", 30000],
          ["General conditions", "LAB-010", 1300], ["General conditions", "EQU-020", 120], ["General conditions", "SUB-010", 1],
        ],
      },
      {
        number: "E-26-0103", seq: 103, name: "Outpatient Specialty Clinic, Shell and Core", clientKey: "rsh",
        description: "Sample project (fictional). 18,000 SF single-story medical office shell and core. Budget estimate.",
        stage: "draft",
        lines: [
          ["Sitework", "AC-BASE-3", 900],
          ["Concrete", "RMC-4000-57", 520], ["Concrete", "A615-60-05", 18], ["Concrete", "LAB-020", 1900],
          ["Structure", "A992-W14X30", 62], ["Structure", "B-15-20GA", 185], ["Structure", "CMU-8-NW", 9800], ["Structure", "LAB-030", 1500],
          ["Envelope", "TPO-60-MF", 185], ["Envelope", "IMP-KS-3-24", 6200],
          ["General conditions", "LAB-010", 900], ["General conditions", "SUB-010", 1],
        ],
      },
    ],
  },
  {
    shopId: "20001",
    name: "Northline Integration (Sample)",
    industry: "Industrial Controls",
    markup: { overhead: 0.1, profit: 0.15, tax: 0.0925 },
    offices: [
      { code: "NSH", name: "Nashville controls office", main: true, address: "900 Sample Dr", city: "Nashville", region: "TN", postal: "37210", phone: "615-555-0110" },
      { code: "LOU", name: "Louisville field office", main: false, address: "12 Sample Ln", city: "Louisville", region: "KY", postal: "40218", phone: "502-555-0111" },
    ],
    people: [
      { name: "Colby Reyes", email: "colby.reyes@northline-sample.invalid", role: "chief_estimator", office: "NSH", manager: true },
      { name: "Hannah Pruitt", email: "hannah.pruitt@northline-sample.invalid", role: "project_manager", office: "NSH", manager: true },
      { name: "Wes Daniels", email: "wes.daniels@northline-sample.invalid", role: "estimator", office: "NSH", manager: false },
      { name: "Ivy Tran", email: "ivy.tran@northline-sample.invalid", role: "estimator", office: "LOU", manager: false },
    ],
    clients: [
      { key: "bma", name: "Bluegrass Motor Assembly", kind: "customer", phone: "502-555-2110", address: "1 Assembly Way, Louisville, KY" },
      { key: "cpt", name: "Cumberland Powertrain", kind: "customer", phone: "615-555-2111", address: "450 Axle Blvd, Lebanon, TN" },
      { key: "hbc", name: "Harpeth Beverage Co.", kind: "prospect", phone: "615-555-2112", address: "88 Bottling Ln, Nashville, TN" },
    ],
    parts: [
      ["1756-L83E", "ControlLogix 5580 controller, 10 MB, EtherNet/IP", "PLC", "ea", 9850, 11980],
      ["1756-L83ES", "GuardLogix 5580 safety controller, 10 MB", "PLC", "ea", 13400, 16250],
      ["5069-L320ER", "CompactLogix 5380 controller, 2 MB, dual Ethernet", "PLC", "ea", 4650, 5640],
      ["1756-IB32", "ControlLogix 32-point 24 VDC input module", "I/O Module", "ea", 780, 945],
      ["1756-OB16E", "ControlLogix 16-point 24 VDC electronically fused output", "I/O Module", "ea", 860, 1040],
      ["1734-AENTR", "POINT I/O dual-port EtherNet/IP adapter", "I/O Module", "ea", 720, 875],
      ["20G1ANC042JA0NNNNN", "PowerFlex 755 drive, 30 hp, 480 V, frame 3", "Drive/VFD", "ea", 6200, 7480],
      ["2198-D032-ERS3", "Kinetix 5700 dual-axis servo drive, 32 A", "Servo", "ea", 4300, 5190],
      ["2711P-T15C22D9P", "PanelView Plus 7 Performance 15 in touch HMI", "HMI", "ea", 5900, 7120],
      ["1783-BMS20CGL", "Stratix 5700 managed switch, 20 port, Layer 2", "Network", "ea", 3650, 4400],
      ["440R-S12R2", "Guardmaster safety relay, dual channel", "Safety", "ea", 285, 345],
      ["Q45BB6AF300", "Photoelectric sensor, 18 mm, PNP, M12 QD", "Sensor", "ea", 118, 142],
      ["CNV-ZC24-MDR", "Conveyor zone controller card, 24 VDC MDR, IO-Link", "Conveyor", "ea", 265, 320],
      ["A-72X36X16SS", "Enclosure 72x36x16, Type 12, painted steel, with subpanel", "Enclosure", "ea", 3400, 4100],
      ["1606-XLE480EP", "Power supply 24 VDC, 20 A, single phase", "Power Supply", "ea", 410, 495],
    ],
    tabs: [
      ["Labor", "LAB-010", "Controls engineer", "hr", 135],
      ["Labor", "LAB-020", "PLC / robot programmer", "hr", 145],
      ["Labor", "LAB-030", "Panel builder", "hr", 78],
      ["Labor", "LAB-040", "Field electrician", "hr", 88],
      ["Labor", "LAB-050", "Startup and commissioning tech", "hr", 125],
      ["Equipment", "EQU-010", "Scissor lift 26 ft", "day", 185],
      ["Subcontract", "SUB-010", "Robot supply, 2-robot weld cell package", "lot", 312000],
    ],
    projects: [
      {
        number: "E-26-0201", seq: 201, name: "Body Shop Conveyor Controls Upgrade", clientKey: "bma",
        description: "Sample project (fictional). Migrate 40 conveyor zones to ControlLogix 5580 with new MDR zone cards, safety and HMIs at an automotive assembly plant, Louisville KY.",
        stage: "draft",
        lines: [
          ["Panels and hardware", "1756-L83E", 2], ["Panels and hardware", "1756-L83ES", 1], ["Panels and hardware", "1756-IB32", 8], ["Panels and hardware", "1756-OB16E", 6], ["Panels and hardware", "1734-AENTR", 12], ["Panels and hardware", "A-72X36X16SS", 3], ["Panels and hardware", "1606-XLE480EP", 6], ["Panels and hardware", "1783-BMS20CGL", 4],
          ["Field devices", "CNV-ZC24-MDR", 40], ["Field devices", "Q45BB6AF300", 120], ["Field devices", "440R-S12R2", 8], ["Field devices", "2711P-T15C22D9P", 3],
          ["Engineering and labor", "LAB-010", 640], ["Engineering and labor", "LAB-020", 520], ["Engineering and labor", "LAB-030", 360], ["Engineering and labor", "LAB-040", 1100], ["Engineering and labor", "LAB-050", 240], ["Engineering and labor", "EQU-010", 30],
        ],
      },
      {
        number: "E-26-0202", seq: 202, name: "Weld and Sealer Robot Cell", clientKey: "cpt",
        description: "Sample project (fictional). Two-robot weld and sealer cell with GuardLogix safety, servo fixture and HMI at a powertrain plant, Middle Tennessee.",
        stage: "draft",
        lines: [
          ["Cell controls", "1756-L83ES", 1], ["Cell controls", "1756-IB32", 3], ["Cell controls", "1756-OB16E", 2], ["Cell controls", "2198-D032-ERS3", 2], ["Cell controls", "2711P-T15C22D9P", 1], ["Cell controls", "1783-BMS20CGL", 1], ["Cell controls", "A-72X36X16SS", 1],
          ["Safety and devices", "440R-S12R2", 4], ["Safety and devices", "Q45BB6AF300", 24],
          ["Robots", "SUB-010", 1],
          ["Engineering and labor", "LAB-010", 320], ["Engineering and labor", "LAB-020", 480], ["Engineering and labor", "LAB-030", 160], ["Engineering and labor", "LAB-040", 420], ["Engineering and labor", "LAB-050", 200],
        ],
      },
      {
        number: "E-26-0203", seq: 203, name: "Bottling Line PLC and HMI Migration", clientKey: "hbc",
        description: "Sample project (fictional). Replace legacy PLCs on a beverage filling line with CompactLogix 5380, PowerFlex 755 drives and new HMIs.",
        stage: "draft",
        lines: [
          ["Controls", "5069-L320ER", 2], ["Controls", "1734-AENTR", 6], ["Controls", "2711P-T15C22D9P", 2], ["Controls", "1783-BMS20CGL", 1], ["Controls", "1606-XLE480EP", 2],
          ["Drives", "20G1ANC042JA0NNNNN", 4],
          ["Engineering and labor", "LAB-010", 220], ["Engineering and labor", "LAB-020", 260], ["Engineering and labor", "LAB-040", 300], ["Engineering and labor", "LAB-050", 120],
        ],
      },
    ],
  },
  {
    shopId: "20002",
    name: "Harbor & Son Builders (Sample)",
    industry: "Institutional Construction",
    markup: { overhead: 0.08, profit: 0.07, tax: 0.07 },
    offices: [
      { code: "AND", name: "Anderson office", main: true, address: "2700 Sample Dr", city: "Anderson", region: "IN", postal: "46013", phone: "765-555-0120" },
    ],
    people: [
      { name: "Doreen Holcomb", email: "doreen.holcomb@harbor-sample.invalid", role: "chief_estimator", office: "AND", manager: true },
      { name: "Clay Barnett", email: "clay.barnett@harbor-sample.invalid", role: "project_manager", office: "AND", manager: true },
      { name: "Megan Shafer", email: "megan.shafer@harbor-sample.invalid", role: "estimator", office: "AND", manager: false },
    ],
    clients: [
      { key: "gcc", name: "Grace Crossing Community Church", kind: "customer", phone: "765-555-2120", address: "500 Chapel Rd, Anderson, IN" },
      { key: "hsc", name: "Heartland State College", kind: "customer", phone: "765-555-2121", address: "1 Campus Dr, Muncie, IN" },
      { key: "wrc", name: "White River Urgent Care", kind: "prospect", phone: "765-555-2122", address: "210 Main St, Anderson, IN" },
    ],
    parts: [
      ["SJ-24K9", "Open-web steel joist 24K9, shop primed", "Structural", "ea", 640, 720],
      ["GLB-5125X24", "Glulam beam 5-1/8 x 24 in, 24F-V4, architectural grade", "Structural", "lf", 96, 112],
      ["BRK-MOD-RED", "Face brick, modular, red range", "Masonry", "M", 865, 960],
      ["CMU-8-NW", "Concrete masonry unit 8 in, normal weight", "Masonry", "ea", 2.85, 3.3],
      ["MS-362S162-33", "Metal stud 3-5/8 in, 20 ga (33 mil), 10 ft", "Framing", "ea", 7.9, 9.2],
      ["GWB-58-X", "Gypsum board 5/8 in Type X, 4x12", "Drywall", "ea", 21, 24.5],
      ["ACT-2X2-TEG", "Acoustic ceiling tile 2x2 tegular with 15/16 grid", "Ceilings", "sf", 4.6, 5.4],
      ["LVT-20MIL", "Luxury vinyl tile, 20 mil wear layer, glue-down", "Flooring", "sf", 5.2, 6.1],
      ["EPX-TOP-1", "Epoxy resin lab countertop, 1 in, black", "Lab Casework", "sf", 92, 108],
      ["LBC-36-STL", "Steel lab base cabinet, 36 in, chemical resistant finish", "Lab Casework", "ea", 2150, 2480],
      ["FH-6-BYP", "Bypass fume hood 6 ft, with base and blower", "Lab Equipment", "ea", 14800, 16900],
      ["HMD-3070-18", "Hollow metal door 3070, 18 ga, with welded frame", "Openings", "ea", 1150, 1320],
      ["MG-O2-DISS", "Medical gas outlet, oxygen, DISS, recessed", "Medical Gas", "ea", 410, 475],
      ["SF-AL-450", "Aluminum storefront, 4-1/2 in, thermally broken, glazed", "Glazing", "sf", 78, 89],
    ],
    tabs: [
      ["Labor", "LAB-010", "Superintendent", "hr", 92],
      ["Labor", "LAB-020", "Carpenter", "hr", 68],
      ["Labor", "LAB-030", "Mason", "hr", 74],
      ["Labor", "LAB-040", "Drywall finisher", "hr", 62],
      ["Subcontract", "SUB-010", "MEP subcontract allowance", "lot", 640000],
      ["Subcontract", "SUB-020", "Medical gas certification", "lot", 4800],
    ],
    projects: [
      {
        number: "E-26-0301", seq: 301, name: "Sanctuary Addition", clientKey: "gcc",
        description: "Sample project (fictional). 12,000 SF sanctuary addition with glulam roof structure and brick veneer.",
        stage: "draft",
        lines: [
          ["Structure", "SJ-24K9", 48], ["Structure", "GLB-5125X24", 640], ["Structure", "LAB-020", 1400],
          ["Masonry", "BRK-MOD-RED", 92], ["Masonry", "CMU-8-NW", 7400], ["Masonry", "LAB-030", 2600],
          ["Interiors", "MS-362S162-33", 1600], ["Interiors", "GWB-58-X", 1100], ["Interiors", "ACT-2X2-TEG", 3200], ["Interiors", "HMD-3070-18", 14], ["Interiors", "SF-AL-450", 620], ["Interiors", "LAB-040", 900],
          ["General conditions", "LAB-010", 1050], ["General conditions", "SUB-010", 1],
        ],
      },
      {
        number: "E-26-0302", seq: 302, name: "Science Hall B Lab Renovation", clientKey: "hsc",
        description: "Sample project (fictional). Renovate eight teaching labs with new casework, fume hoods and finishes on an occupied campus.",
        stage: "draft",
        lines: [
          ["Lab casework", "LBC-36-STL", 96], ["Lab casework", "EPX-TOP-1", 1450], ["Lab casework", "FH-6-BYP", 16],
          ["Interiors", "MS-362S162-33", 900], ["Interiors", "GWB-58-X", 700], ["Interiors", "ACT-2X2-TEG", 9600], ["Interiors", "LVT-20MIL", 9600], ["Interiors", "HMD-3070-18", 18], ["Interiors", "LAB-020", 1800], ["Interiors", "LAB-040", 760],
          ["General conditions", "LAB-010", 1200], ["General conditions", "SUB-010", 1],
        ],
      },
      {
        number: "E-26-0303", seq: 303, name: "Urgent Care Clinic Build-Out", clientKey: "wrc",
        description: "Sample project (fictional). 6,500 SF urgent care tenant build-out with exam rooms and medical gas.",
        stage: "draft",
        lines: [
          ["Interiors", "MS-362S162-33", 1200], ["Interiors", "GWB-58-X", 820], ["Interiors", "ACT-2X2-TEG", 6500], ["Interiors", "LVT-20MIL", 6500], ["Interiors", "HMD-3070-18", 22], ["Interiors", "SF-AL-450", 240], ["Interiors", "LAB-020", 900], ["Interiors", "LAB-040", 520],
          ["Medical", "MG-O2-DISS", 14], ["Medical", "SUB-020", 1],
          ["General conditions", "LAB-010", 480],
        ],
      },
    ],
  },
  {
    shopId: "20003",
    name: "Ridgeway Construction (Sample)",
    industry: "Marine and Commercial Construction",
    markup: { overhead: 0.09, profit: 0.08, tax: 0.065 },
    offices: [
      { code: "FMY", name: "Fort Myers office", main: true, address: "6800 Sample Cir", city: "Fort Myers", region: "FL", postal: "33912", phone: "239-555-0130" },
    ],
    people: [
      { name: "Marco Velez", email: "marco.velez@gcg-sample.invalid", role: "chief_estimator", office: "FMY", manager: true },
      { name: "Tessa Raines", email: "tessa.raines@gcg-sample.invalid", role: "project_manager", office: "FMY", manager: true },
      { name: "Jonah Kerr", email: "jonah.kerr@gcg-sample.invalid", role: "estimator", office: "FMY", manager: false },
    ],
    clients: [
      { key: "pim", name: "Pelican Isle Marina", kind: "customer", phone: "239-555-2130", address: "12 Harbor Rd, Fort Myers, FL" },
      { key: "gpr", name: "Gulf Palms Retail Partners", kind: "customer", phone: "239-555-2131", address: "900 Plaza Blvd, Estero, FL" },
      { key: "ssr", name: "Sanibel Shores Resort", kind: "prospect", phone: "239-555-2132", address: "5 Beach Rd, Fort Myers Beach, FL" },
    ],
    parts: [
      ["PSC-18-SQ", "Precast prestressed concrete pile 18 in square", "Piling", "lf", 82, 94],
      ["VSP-SG850", "Vinyl sheet pile seawall panel, 0.35 in, 12 ft", "Marine", "lf", 128, 146],
      ["RMC-5000-MAR", "Ready-mix concrete 5,000 psi marine mix, Type II slag, delivered", "Concrete", "cy", 205, 226],
      ["CMP-DECK-54", "Composite marine decking 5/4 x 6, capped", "Marine", "sf", 11.4, 13.2],
      ["SS316-CLEAT-12", "Stainless 316 dock cleat 12 in with through-bolts", "Marine", "ea", 86, 102],
      ["PEMB-DRYSTACK", "Pre-engineered dry-stack boat storage building frame, 150 mph", "Structural", "sf", 34, 39],
      ["IMP-WIN-NOA", "Impact window, aluminum, Miami-Dade NOA, insulated laminated", "Glazing", "sf", 92, 106],
      ["IMP-SF-DOOR", "Impact storefront entry door pair, 6070, NOA", "Glazing", "ea", 9800, 11200],
      ["STC-3C-78", "Three-coat stucco system 7/8 in over lath", "Envelope", "sf", 9.6, 11.1],
      ["PT-2424-POR", "Porcelain tile 24x24, rectified, set", "Finishes", "sf", 11.8, 13.6],
      ["SSR-24GA-KYN", "Standing-seam metal roof 24 ga, Kynar finish, HVHZ", "Roofing", "sq", 1180, 1340],
      ["HTA-H10A", "Hurricane tie, galvanized, rafter to plate", "Hardware", "ea", 2.4, 3.1],
      ["FFE-GUEST-K", "Guestroom FF&E package, king room", "FF&E", "ea", 14200, 16100],
    ],
    tabs: [
      ["Labor", "LAB-010", "Superintendent", "hr", 94],
      ["Labor", "LAB-020", "Marine crew (dock builder)", "hr", 78],
      ["Labor", "LAB-030", "Carpenter", "hr", 66],
      ["Labor", "LAB-040", "Tile setter", "hr", 64],
      ["Equipment", "EQU-010", "Barge-mounted crane with operator", "day", 6400],
      ["Equipment", "EQU-020", "Vibratory pile driver", "day", 2200],
    ],
    projects: [
      {
        number: "E-26-0401", seq: 401, name: "Dry-Stack Boat Storage and Seawall", clientKey: "pim",
        description: "Sample project (fictional). 300-slip dry-stack storage building on precast piles with 600 LF vinyl seawall and new fuel dock.",
        stage: "draft",
        lines: [
          ["Marine", "PSC-18-SQ", 9600], ["Marine", "VSP-SG850", 600], ["Marine", "RMC-5000-MAR", 680], ["Marine", "CMP-DECK-54", 6200], ["Marine", "SS316-CLEAT-12", 120], ["Marine", "LAB-020", 5200], ["Marine", "EQU-010", 38], ["Marine", "EQU-020", 26],
          ["Building", "PEMB-DRYSTACK", 42000], ["Building", "SSR-24GA-KYN", 460], ["Building", "LAB-030", 2400],
          ["General conditions", "LAB-010", 1500],
        ],
      },
      {
        number: "E-26-0402", seq: 402, name: "Gulf Palms Plaza Tenant Build-Out", clientKey: "gpr",
        description: "Sample project (fictional). Two retail tenant build-outs with impact storefronts and new stucco facade.",
        stage: "draft",
        lines: [
          ["Envelope", "IMP-SF-DOOR", 4], ["Envelope", "IMP-WIN-NOA", 1800], ["Envelope", "STC-3C-78", 9400],
          ["Interiors", "PT-2424-POR", 7600], ["Interiors", "LAB-030", 1300], ["Interiors", "LAB-040", 760],
          ["General conditions", "LAB-010", 520],
        ],
      },
      {
        number: "E-26-0403", seq: 403, name: "Beachfront Guestroom Renovation", clientKey: "ssr",
        description: "Sample project (fictional). Renovate 120 guestrooms with impact windows, new tile and FF&E, phased by floor.",
        stage: "draft",
        lines: [
          ["Envelope", "IMP-WIN-NOA", 6800], ["Envelope", "HTA-H10A", 2400], ["Envelope", "STC-3C-78", 12000],
          ["Rooms", "PT-2424-POR", 38000], ["Rooms", "FFE-GUEST-K", 120], ["Rooms", "LAB-040", 4800], ["Rooms", "LAB-030", 3600],
          ["General conditions", "LAB-010", 1800],
        ],
      },
    ],
  },
  {
    shopId: "20004",
    name: "Northfield Services (Sample)",
    industry: "Mechanical Services",
    markup: KY,
    offices: [
      { code: "LOU", name: "Mechanical services shop", main: true, address: "220 Sample Ct", city: "Louisville", region: "KY", postal: "40299", phone: "502-555-0140" },
    ],
    people: [
      { name: "Russ Kendrick", email: "russ.kendrick@northfieldsvc-sample.invalid", role: "chief_estimator", office: "LOU", manager: true },
      { name: "Nina Albright", email: "nina.albright@northfieldsvc-sample.invalid", role: "project_manager", office: "LOU", manager: true },
      { name: "Eli Fortner", email: "eli.fortner@northfieldsvc-sample.invalid", role: "estimator", office: "LOU", manager: false },
    ],
    clients: [
      { key: "kpm", name: "Kentuckiana Polymer Molding", kind: "customer", phone: "502-555-2140", address: "40 Resin Way, Louisville, KY" },
      { key: "ecp", name: "Eastpoint Corporate Campus", kind: "customer", phone: "502-555-2141", address: "1000 Campus Pkwy, Louisville, KY" },
      { key: "dpf", name: "Derby Precision Forge", kind: "prospect", phone: "502-555-2142", address: "77 Anvil Rd, Shelbyville, KY" },
    ],
    parts: [
      ["CF1900-FILL", "PVC cross-flow film fill, 19 mil, per cubic foot", "Cooling Tower", "cf", 9.8, 11.6],
      ["DE-CEL-1", "Cellular drift eliminator, PVC, per square foot", "Cooling Tower", "sf", 14.5, 17],
      ["GBX-RA-3000", "Cooling tower right-angle fan gearbox, 75 hp class", "Cooling Tower", "ea", 18600, 21400],
      ["M75-TEFC-460", "Motor 75 hp, TEFC, 460 V, premium efficiency, cooling tower duty", "Motor", "ea", 7900, 9100],
      ["VFD-75-480", "Variable frequency drive 75 hp, 480 V, NEMA 12", "Drive/VFD", "ea", 8400, 9700],
      ["SEAL-KIT-CW6", "Mechanical seal kit, end-suction chilled water pump, 6 in", "Pump Parts", "ea", 1240, 1450],
      ["IMP-CW6-BRZ", "Pump impeller, bronze, 6x5x13 chilled water pump", "Pump Parts", "ea", 2650, 3050],
      ["BFV-6-LUG", "Butterfly valve 6 in, lug style, EPDM seat, gear operator", "Valves", "ea", 640, 745],
      ["YS-6-150", "Y-strainer 6 in, 150 lb flanged, cast iron", "Valves", "ea", 980, 1130],
      ["TBK-CHL-500", "Chiller condenser tube brush cleaning kit, 500-ton", "Chiller Parts", "ea", 1450, 1680],
      ["OIL-CMP-5G", "Centrifugal compressor oil, 5 gal", "Chiller Parts", "ea", 465, 540],
      ["GLY-PG-55", "Propylene glycol, inhibited, 55 gal drum", "Fluids", "ea", 920, 1060],
      ["WT-BIO-55", "Cooling water biocide and inhibitor program, per month", "Water Treatment", "mo", 1150, 1350],
      ["VIB-SW-TWR", "Vibration cutout switch, cooling tower fan", "Controls", "ea", 410, 480],
    ],
    tabs: [
      ["Labor", "LAB-010", "Service technician", "hr", 112],
      ["Labor", "LAB-020", "Chiller technician", "hr", 138],
      ["Labor", "LAB-030", "Millwright", "hr", 96],
      ["Equipment", "EQU-010", "Crane 40-ton with operator", "day", 2400],
      ["Subcontract", "SUB-010", "Eddy-current tube testing", "lot", 6800],
    ],
    projects: [
      {
        number: "E-26-0501", seq: 501, name: "Cooling Tower Cell Rebuild", clientKey: "kpm",
        description: "Sample project (fictional). Rebuild two cooling tower cells: fill, drift eliminators, fan gearbox and motor on VFD. Maintenance work, no new construction.",
        stage: "draft",
        lines: [
          ["Tower parts", "CF1900-FILL", 3600], ["Tower parts", "DE-CEL-1", 1100], ["Tower parts", "GBX-RA-3000", 2], ["Tower parts", "M75-TEFC-460", 2], ["Tower parts", "VFD-75-480", 2], ["Tower parts", "VIB-SW-TWR", 2],
          ["Labor", "LAB-030", 420], ["Labor", "LAB-010", 260], ["Labor", "EQU-010", 3],
        ],
      },
      {
        number: "E-26-0502", seq: 502, name: "500-Ton Chiller Overhaul", clientKey: "ecp",
        description: "Sample project (fictional). Annual teardown on a 500-ton centrifugal chiller with tube cleaning, eddy-current test, oil change and pump seal work.",
        stage: "draft",
        lines: [
          ["Chiller", "TBK-CHL-500", 1], ["Chiller", "OIL-CMP-5G", 6], ["Chiller", "SUB-010", 1], ["Chiller", "LAB-020", 160],
          ["Pumps and valves", "SEAL-KIT-CW6", 4], ["Pumps and valves", "IMP-CW6-BRZ", 2], ["Pumps and valves", "BFV-6-LUG", 6], ["Pumps and valves", "YS-6-150", 2], ["Pumps and valves", "LAB-010", 120],
        ],
      },
      {
        number: "E-26-0503", seq: 503, name: "Chilled Water Plant PM Agreement", clientKey: "dpf",
        description: "Sample project (fictional). Twelve-month preventive maintenance agreement for a chilled water plant and two towers.",
        stage: "draft",
        lines: [
          ["Quarterly service", "LAB-010", 384], ["Quarterly service", "LAB-020", 96],
          ["Consumables", "WT-BIO-55", 12], ["Consumables", "GLY-PG-55", 4], ["Consumables", "OIL-CMP-5G", 4], ["Consumables", "SEAL-KIT-CW6", 2],
        ],
      },
    ],
  },
  {
    shopId: "20005",
    name: "Summit Ready Mix (Sample)",
    industry: "Ready-Mix Concrete Supply",
    markup: { overhead: 0.06, profit: 0.1, tax: 0.06 },
    offices: [
      { code: "LOU", name: "Louisville plant", main: true, address: "1000 Sample St", city: "Louisville", region: "KY", postal: "40203", phone: "502-555-0150" },
      { code: "JEF", name: "Southern Indiana plant", main: false, address: "15 Sample Rd", city: "Jeffersonville", region: "IN", postal: "47130", phone: "812-555-0151" },
    ],
    people: [
      { name: "Bart Gaines", email: "bart.gaines@arm-sample.invalid", role: "chief_estimator", office: "LOU", manager: true },
      { name: "Shelby Moore", email: "shelby.moore@arm-sample.invalid", role: "project_manager", office: "LOU", manager: true },
      { name: "Dale Pryor", email: "dale.pryor@arm-sample.invalid", role: "estimator", office: "JEF", manager: false },
    ],
    clients: [
      { key: "kbs", name: "Kentucky Bridge & Site Builders", kind: "customer", phone: "502-555-2150", address: "60 River Rd, Louisville, KY" },
      { key: "olc", name: "Oldham Logistics Center Developers", kind: "customer", phone: "502-555-2151", address: "2 Distribution Dr, La Grange, KY" },
      { key: "src", name: "Southern Indiana Residential Concrete", kind: "prospect", phone: "812-555-2152", address: "9 Main St, Clarksville, IN" },
    ],
    parts: [
      ["MIX-3000-57", "Mix design 3,000 psi, #57 limestone, 4 in slump", "Mix Design", "cy", 128, 142],
      ["MIX-4000-AE", "Mix design 4,000 psi air-entrained exterior, #57 stone", "Mix Design", "cy", 138, 153],
      ["MIX-5000-SL", "Mix design 5,000 psi with 25% slag cement", "Mix Design", "cy", 152, 168],
      ["MIX-FLOW-4K", "Mix design 4,000 psi self-consolidating, 3/8 in pea gravel", "Mix Design", "cy", 172, 190],
      ["CEM-I-II", "Portland cement Type I/II, bulk", "Cementitious", "ton", 168, 185],
      ["FA-CLF", "Fly ash Class F, bulk", "Cementitious", "ton", 62, 72],
      ["SLAG-G100", "Slag cement Grade 100, bulk", "Cementitious", "ton", 118, 132],
      ["ADM-WR-MR", "Mid-range water reducer admixture, per cy dose", "Admixture", "cy", 3.2, 3.9],
      ["ADM-AE-90", "Air-entraining admixture, per cy dose", "Admixture", "cy", 1.4, 1.8],
      ["ADM-ACC-NC", "Non-chloride accelerator, per cy dose (cold weather)", "Admixture", "cy", 4.6, 5.5],
      ["FIB-MACRO-4", "Macro synthetic fiber, 4 lb per cy dose", "Fiber", "cy", 19, 23],
      ["DEL-STD", "Delivery charge, standard load, 10 cy truck", "Delivery", "load", 95, 110],
      ["DEL-SHORT", "Short-load fee, under 6 cy", "Delivery", "load", 145, 165],
      ["PMP-BOOM-38", "Concrete pump, 38 m boom, with operator", "Pumping", "hr", 245, 285],
      ["WINTER-HW", "Winter service, hot water and heated aggregate", "Service", "cy", 7.5, 9],
    ],
    tabs: [
      ["Labor", "LAB-010", "Dispatcher", "hr", 58],
      ["Labor", "LAB-020", "Quality control technician", "hr", 74],
      ["Equipment", "EQU-010", "Standby time, mixer truck", "hr", 120],
    ],
    projects: [
      {
        number: "E-26-0601", seq: 601, name: "River Road Bridge Deck Supply", clientKey: "kbs",
        description: "Sample project (fictional). 2,400 cy of air-entrained deck and substructure concrete with pumping, QC testing and cold-weather service.",
        stage: "draft",
        lines: [
          ["Mixes", "MIX-4000-AE", 1800], ["Mixes", "MIX-5000-SL", 600],
          ["Admixtures", "ADM-AE-90", 2400], ["Admixtures", "ADM-WR-MR", 2400], ["Admixtures", "ADM-ACC-NC", 900], ["Admixtures", "WINTER-HW", 900],
          ["Delivery and pumping", "DEL-STD", 240], ["Delivery and pumping", "PMP-BOOM-38", 160], ["Delivery and pumping", "LAB-020", 120],
        ],
      },
      {
        number: "E-26-0602", seq: 602, name: "Logistics Center Slab Supply", clientKey: "olc",
        description: "Sample project (fictional). 9,500 cy of fiber-reinforced slab-on-grade for a 600,000 SF distribution center, night pours.",
        stage: "draft",
        lines: [
          ["Mixes", "MIX-4000-AE", 9500],
          ["Additives", "FIB-MACRO-4", 9500], ["Additives", "ADM-WR-MR", 9500],
          ["Delivery and pumping", "DEL-STD", 950], ["Delivery and pumping", "PMP-BOOM-38", 220], ["Delivery and pumping", "LAB-010", 300], ["Delivery and pumping", "LAB-020", 260],
        ],
      },
      {
        number: "E-26-0603", seq: 603, name: "Annual Residential Supply Agreement", clientKey: "src",
        description: "Sample project (fictional). Twelve-month supply pricing for foundations, flatwork and SCC walls with short-load fees.",
        stage: "draft",
        lines: [
          ["Mixes", "MIX-3000-57", 4200], ["Mixes", "MIX-4000-AE", 2600], ["Mixes", "MIX-FLOW-4K", 400],
          ["Delivery", "DEL-STD", 720], ["Delivery", "DEL-SHORT", 180], ["Delivery", "EQU-010", 90],
        ],
      },
    ],
  },
];
