import { useState, type ReactNode } from "react";
import { MarketingFrame } from "@/components/marketing-frame";
import {
  BACKUP_POINTS,
  BACKUP_ROWS,
  CPU_ROWS,
  GROWTH_DEFAULTS,
  GUIDE_CHECKLIST,
  GUIDE_HISTORY,
  GUIDE_SECTIONS,
  GUIDE_SOURCES,
  GPU_ROWS,
  MODULE_ROWS,
  NETWORK_POINTS,
  NETWORK_ROWS,
  REFERENCE_LINES,
  STATUS_ROWS,
  STORAGE_ROWS,
  SUMMARY_LINKS,
  SUMMARY_ROWS,
  TIERS,
  UPGRADE_STEPS,
  growthEstimate,
  tierLines,
  type GrowthInput,
  type SummaryRow,
} from "@/lib/hardware-guide";

/**
 * Public hardware planning guide. Same marketing chrome as the landing page.
 * No shop data. Every figure is an estimate from the 28 Nov 2026 guide.
 */
export function HardwareGuide({ search = "" }: { search?: string }) {
  return (
    <MarketingFrame search={search} testId="hardware-guide" page="hardware">
      <main id="content">
        <section className="hw-intro" aria-labelledby="hardware-title">
          <div className="mkt-wrap">
            <h1 id="hardware-title" className="font-display">
              CROK hardware requirements guide
            </h1>
            <p className="mkt-lede">
              This guide covers sizing CROK hardware, from a one-person shop to a multi-site
              business. CROK is self-hosted and open source, with no subscription lock-in and no
              required cloud service. It runs local AI on a consumer GPU, keeps every page behind
              sign-in, and requires MFA step-up for every major delete, import, and restore.
              Company archives export and restore encrypted.
            </p>
            <p className="hw-see">
              <a className="mkt-text-link" href="https://crok.us.com">
                See CROK at crok.us.com
              </a>
            </p>
            <aside className="hw-callout">
              <strong>Coming soon</strong>
              <p>
                Figures are estimates. High-availability pairs and multi-region replication are
                coming soon; Tiers 3 and 4 are hardware targets for those features, not shipped
                installer options. Prices are rough late-2026 US street prices and move, especially
                for RAM and GPUs.
              </p>
            </aside>
          </div>
        </section>

        <GuideSection
          id="summary"
          heading="Hardware summary"
          caption="All figures are planning estimates. Column marks §1–§5 open the matching detail sections below. Row mark §T opens the full line for that tier."
        >
          <SummaryChart />
          <nav className="hw-toc" aria-label="Sections">
            <ol>
              {GUIDE_SECTIONS.map((item) => (
                <li key={item.id}>
                  <a href={`#${item.id}`}>{item.label}</a>
                </li>
              ))}
            </ol>
          </nav>
        </GuideSection>

        <GuideSection id="people" heading="1. People and modules">
          <p>
            People means named accounts who sign in, with about a third active at the same moment
            unless noted. Module counts are the number turned on, not the number installed. Vault,
            Local AI, and concurrent document editors are the usual reasons to move up a tier.
          </p>
          <GuideTable columns={["Module", "Load", "Hardware note"]} rows={MODULE_ROWS} />
        </GuideSection>

        <GuideSection
          id="cpu"
          heading="2. CPU and RAM"
          caption="Starting points. Check Diagnostics after a month of real use and resize."
        >
          <GuideTable columns={["Service", "Needed", "Planning footprint"]} rows={CPU_ROWS} />
        </GuideSection>

        <GuideSection
          id="gpu"
          heading="3. GPU and local models"
          caption="Local AI has two model sections, with about 3 models each. One GPU serves one loaded model at a time today."
        >
          <p className="hw-eq">
            VRAM needed ≈ parameters (billions) × bytes per weight + context memory + overhead
          </p>
          <p>
            For 4-bit weights, use about 0.5–0.6 bytes per parameter: roughly 5 GB for an 8B model,
            8–9 GB for 14B, 17–19 GB for 30B, and 40–43 GB for 70B. These are rules of thumb, so
            test the models you choose. Context length and batch size add memory on top.
          </p>
          <GuideTable
            columns={["VRAM", "Example consumer cards", "What it comfortably holds"]}
            rows={GPU_ROWS}
          />
          <p>
            Model store disk: plan 5–20 GB per model, so 6 models need about 30–120 GB, plus room
            for a second copy while updating. A disk warning at 70% and a block on new pulls at 90%
            are designed and coming soon; they are not enforced by the app today.
          </p>
        </GuideSection>

        <GuideSection
          id="storage"
          heading="4. Storage and growth"
          caption="Replace the starting guesses with measured values from Diagnostics once the system has run for a month."
        >
          <GuideTable
            columns={["Tier", "Boot", "Database / fast pool", "File pool"]}
            rows={STORAGE_ROWS}
          />
          <p className="hw-eq">
            Usable pool = (files + database + models) × (1 + snapshot overhead) / 0.70
          </p>
          <p>
            The 0.70 divisor keeps the pool under a 70% warning line. A mirror needs twice the
            usable amount in raw disk. The default inputs below are starting guesses for an office
            that stores drawings and documents, not measurements. Results are estimates.
          </p>
          <StorageEstimate />
        </GuideSection>

        <GuideSection
          id="backup"
          heading="5. Backup"
          caption="Targets for planning. RPO is how much recent work you can lose. RTO is how long a restore takes. All figures are estimates."
        >
          <GuideTable
            columns={["Tier", "Database", "Files", "Offsite", "RPO", "RTO"]}
            rows={BACKUP_ROWS}
          />
          <ul className="hw-list">
            {BACKUP_POINTS.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </GuideSection>

        <GuideSection id="network" heading="6. Network, power, and hosts">
          <GuideTable columns={["Tier", "Hosts", "Network", "Power"]} rows={NETWORK_ROWS} />
          <ul className="hw-list">
            {NETWORK_POINTS.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </GuideSection>

        <GuideSection
          id="tiers"
          heading="Tier details"
          caption="Pick a tier to see every hardware line for it. Figures are planning estimates."
        >
          <TierPicker />
        </GuideSection>

        <GuideSection
          id="reference"
          heading="Reference build and upgrades"
          caption="A generic mid-tier home-lab reference. Allocations, not measured load. It maps to Tier 2 hardware with a Tier 1 sized user count."
        >
          <PropList items={REFERENCE_LINES} />
          <ol className="hw-steps">
            {UPGRADE_STEPS.map((step) => (
              <li key={step.title}>
                <strong>{step.title}</strong>
                <span>{step.detail}</span>
              </li>
            ))}
          </ol>
          <p>
            Move up when a signal says so, not on a calendar: database cache hit rate falling, a
            Vault pool past 70%, a restore test that misses the RTO target, or AI replies queuing
            behind each other.
          </p>
        </GuideSection>

        <GuideSection
          id="status"
          heading="Shipped vs coming soon"
          caption="Status as of 28 November 2026, from the repository documentation. Used to keep this guide honest."
        >
          <GuideTable columns={["Capability", "Status", "Detail"]} rows={STATUS_ROWS} />
          <ul className="hw-check">
            {GUIDE_CHECKLIST.map((item) => (
              <li key={item.text}>
                <span className="hw-state">{item.done ? "Done" : "Not measured"}</span>
                <span>{item.text}</span>
                <span className="hw-meta">{item.meta}</span>
              </li>
            ))}
          </ul>
          <ol className="hw-history">
            {GUIDE_HISTORY.map((row) => (
              <li key={row.title}>
                <span className="hw-meta">{row.lead}</span>
                <strong>{row.title}</strong>
                <span>{row.detail}</span>
              </li>
            ))}
          </ol>
          <h3 className="font-display">Sources</h3>
          <ul className="hw-list">
            {GUIDE_SOURCES.map((src) => (
              <li key={src}>
                <code>{src}</code>
              </li>
            ))}
          </ul>
          <p>
            <a href="#top">Back to top</a>
          </p>
        </GuideSection>
      </main>
    </MarketingFrame>
  );
}

function GuideSection({
  id,
  heading,
  caption,
  children,
}: {
  id: string;
  heading: string;
  caption?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="mkt-section mkt-reveal hw-anchor" aria-labelledby={`${id}-heading`}>
      <div className="mkt-wrap">
        <h2 id={`${id}-heading`} className="mkt-h2 font-display">
          {heading}
        </h2>
        {caption ? <p className="mkt-lede">{caption}</p> : null}
        {children}
      </div>
    </section>
  );
}

function SummaryChart() {
  return (
    <>
      <table className="hw-table hw-summary-table">
        <caption className="sr-only">Hardware summary. All figures are planning estimates.</caption>
        <thead>
          <tr>
            <th scope="col">Tier</th>
            {SUMMARY_LINKS.map((col) => (
              <th key={col.key} scope="col">
                <a href={col.href}>
                  {col.label} <span className="hw-mark">{col.mark}</span>
                </a>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SUMMARY_ROWS.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                <label htmlFor={`tier-pick-${row.id}`}>
                  {row.tier} <span className="hw-mark">§T</span>
                </label>
              </th>
              <td>{row.people}</td>
              <td>{row.modules}</td>
              <td>{row.cpu}</td>
              <td>{row.gpu}</td>
              <td>{row.storage}</td>
              <td>{row.backup}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hw-cards">
        {SUMMARY_ROWS.map((row) => (
          <article key={row.id} className="hw-card">
            <h3 className="font-display">
              <label htmlFor={`tier-pick-${row.id}`}>
                {row.tier} <span className="hw-mark">§T</span>
              </label>
            </h3>
            <dl>
              {SUMMARY_LINKS.map((col) => (
                <div key={col.key}>
                  <dt>
                    <a href={col.href}>
                      {col.label} <span className="hw-mark">{col.mark}</span>
                    </a>
                  </dt>
                  <dd>{row[col.key as keyof SummaryRow]}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
      </div>
    </>
  );
}

function GuideTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  return (
    <table className="hw-table hw-stack">
      <thead>
        <tr>
          {columns.map((col) => (
            <th key={col} scope="col">
              {col}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.join("|")}>
            {row.map((cell, index) => (
              <td key={columns[index]} data-label={columns[index]}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PropList({ items }: { items: { label: string; value: string }[] }) {
  return (
    <dl className="hw-props">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TierPicker() {
  return (
    <div className="hw-tier-switch">
      {TIERS.map((tier, index) => (
        <input
          key={tier.id}
          className="hw-tier-pick"
          type="radio"
          name="hw-tier"
          id={`tier-pick-${tier.id}`}
          defaultChecked={index === 0}
        />
      ))}
      <div className="hw-tier-picks">
        {TIERS.map((tier) => (
          <label key={tier.id} htmlFor={`tier-pick-${tier.id}`}>
            {tier.name}
          </label>
        ))}
      </div>
      <div className="hw-tier-bodies">
        {TIERS.map((tier) => (
          <div key={tier.id} id={`tier-${tier.id}`} className="hw-tier-body">
            <h3 className="font-display">{tier.name}</h3>
            <p className="hw-meta">Planning estimates</p>
            <PropList items={tierLines(tier)} />
          </div>
        ))}
      </div>
    </div>
  );
}

const GROWTH_FIELDS: { key: keyof GrowthInput; label: string; step: string }[] = [
  { key: "users", label: "Users", step: "1" },
  { key: "vaultGb", label: "Vault and file growth, GB per user per year", step: "1" },
  { key: "dbMb", label: "Database growth, MB per user per year", step: "1" },
  { key: "years", label: "Years to plan for (1–10)", step: "1" },
  { key: "modelGb", label: "Model store, GB", step: "1" },
  { key: "snapPct", label: "Snapshot and revision overhead, %", step: "1" },
];

function StorageEstimate() {
  const [input, setInput] = useState<GrowthInput>(GROWTH_DEFAULTS);
  const grown = growthEstimate(input);
  return (
    <form className="hw-estimate" onSubmit={(event) => event.preventDefault()}>
      <div className="hw-fields">
        {GROWTH_FIELDS.map((field) => (
          <label key={field.key}>
            {field.label}
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step={field.step}
              value={input[field.key]}
              onChange={(event) => setInput({ ...input, [field.key]: event.target.value })}
            />
          </label>
        ))}
      </div>
      <div className="hw-metrics" aria-label="Storage estimates from the inputs">
        <p>
          <strong>{grown.totalEnd}</strong>
          <span>Data at the end of year {grown.years}, estimate</span>
        </p>
        <p>
          <strong>{grown.usable}</strong>
          <span>Usable pool to buy, estimate. Keeps usage under 70%.</span>
        </p>
        <p>
          <strong>{grown.rawMirror}</strong>
          <span>Raw disk in a mirror, estimate</span>
        </p>
        <p>
          <strong>{grown.backup}</strong>
          <span>Backup capacity, estimate. Two more copies for 3-2-1.</span>
        </p>
      </div>
      <GuideTable
        columns={["Year", "Files", "Database", "Models", "Total data", "Usable pool needed"]}
        rows={grown.rows}
      />
    </form>
  );
}
