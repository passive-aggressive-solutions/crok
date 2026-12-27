import type { ReactNode } from "react";
import { Reveal, RevealMoney } from "@/components/reveal";
import { BUSINESS_MULTIPLIER_LABEL } from "@/lib/markup-copy";
import { COST_BLOCK_LABEL, printedSectionAmount, sectionCostShare } from "@/lib/cost-blocks-core";
import { formatMoney, formatPct, money } from "@/lib/money";
import { proposalBlocks, proposalSectionSchedule, proposalShowOf } from "@/lib/estimate-sections-core";
import {
  PROPOSAL_COLUMN_LABEL,
  PROPOSAL_PRINT_DEFAULTS,
  printedProposalTotal,
  proposalColumnIsNumeric,
  proposalColumns,
  proposalSectionSubtotalsVisible,
  proposalTotalsLines,
  type ProposalColumn,
  type ProposalPrintView,
  type ProposalTotalsLine,
} from "@/lib/proposal-print-view";
import type { TermsDoc } from "@/lib/terms";
import type { AccredLogo, AccredPlacement } from "@/lib/accreditation-core";
import {
  FALLBACK_COMPANY,
  addressLines,
  letterheadIdentity,
  preparedForRows,
  revisionLabel,
  revisionMark,
  type ProposalHeaderOffice,
} from "@/lib/proposal-layout-core";
import type { Job, LineItem } from "@/lib/types";
import { itemizedSectionLead } from "@/lib/proposal-notes-core";
import { stripWrappingQuotes } from "@/lib/imported-quotes";
import { catalogDescription, mergePrintedLines, printedLineNote, type PartCatalog } from "@/lib/proposal-line-print";
import { NoteView, type NoteImageSrc } from "@/components/note-view";

function addDays(iso: string, days: number) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

function longDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

/** 20% larger than the old 40px mark, so the certification text stays readable. */
const ACCRED_PX = 48;

type Accred = { placement: AccredPlacement; logos: AccredLogo[] };

/**
 * The printed proposal. Page-break rules live in styles.css (.pp-*):
 * the column header sits above a section's parts and repeats only when that
 * parts list continues. A part row and its description stay together, a
 * heading stays with its first row, a section subtotal stays with its last
 * row, and the summary block stays together. A long section note continues
 * on measured lines, with no column header over it. The footer accreditation
 * strip is painted once per
 * sheet. Page numbers and the running footer are on the sheet, and print
 * uses those sheets so the PDF matches the preview.
 */
export function ProposalDoc({
  job,
  terms,
  logoSrc,
  onLogoReady,
  accreditation,
  revision,
  companyName,
  letterheadLines,
  preparedFor,
  siteAddress,
  headerOffices,
  printView = PROPOSAL_PRINT_DEFAULTS,
  noteMedia = null,
  partCatalog,
}: {
  job: Job;
  terms: TermsDoc | null;
  logoSrc: string | null;
  onLogoReady?: () => void;
  accreditation?: Accred | null;
  /** Revision number printed on this proposal, if any. */
  revision?: number | null;
  /** From the CROKPIT Settings company record (see getProposalCompany). */
  companyName?: string | null;
  /**
   * Main-office address, phone, and web, already omitting blanks.
   * Printed only when the header has no office blocks. The main office
   * block replaces this once offices are on the header.
   */
  letterheadLines?: string[] | null;
  /** Customer on this estimate. Absent fields are omitted. */
  preparedFor?: {
    name: string;
    lines?: string[];
    contactName?: string;
    title?: string;
    address?: string[];
    phone?: string;
    email?: string;
  } | null;
  /** Project or site address, when the estimate has one stored. */
  siteAddress?: string | null;
  /**
   * Offices beside the logo. The main office is first. Empty only when the
   * shop has no offices. Built from current settings, not a revision snapshot.
   */
  headerOffices?: ProposalHeaderOffice[] | null;
  /** Device print choice. Omitted means the full schedule and every totals line. */
  printView?: ProposalPrintView;
  /** Images named in section or line notes, plus section attachments. */
  noteMedia?: {
    images: NoteImageSrc[];
    attachments: { id: number; sectionId: number; imageId: number; caption: string; name: string }[];
  } | null;
  /** Current catalog text for a stored letter L. Absent keys are omitted. */
  partCatalog?: PartCatalog;
}) {
  const COMPANY_NAME = companyName?.trim() || FALLBACK_COMPANY;
  const accred = accreditation && accreditation.logos.length > 0 ? accreditation : null;
  const headerAccred = accred?.placement === "header" ? accred : null;
  const footerAccred = accred?.placement === "footer" ? accred : null;
  const proposalShow = proposalShowOf(job.proposalShow);
  const spreadByName = new Map<string, number>();
  for (const section of job.sections ?? []) {
    const share = sectionCostShare(job.totals.costSpreadBySection, section.id);
    if (share > 0) spreadByName.set(section.name, money((spreadByName.get(section.name) ?? 0) + share));
  }
  function withShare(name: string, amount: number): number {
    return printedSectionAmount(amount, spreadByName.get(name) ?? 0);
  }
  const groups = proposalShow === "itemized"
    ? proposalBlocks(job.items, job.sections ?? []).map((block) => ({
        name: block.name,
        sectionId: block.sectionId,
        lead: stripWrappingQuotes(itemizedSectionLead(block)).trim(),
        items: block.items as typeof job.items,
        amount: withShare(block.name, block.amount),
      }))
    : [];
  for (const [name, share] of spreadByName) {
    if (proposalShow === "itemized" && !groups.some((group) => group.name === name)) {
      groups.push({ name, sectionId: undefined, lead: "", items: [], amount: share });
    }
  }
  const sectionRows = proposalShow === "section"
    ? proposalSectionSchedule(job.items, job.sections ?? []).map((row) => ({
        ...row,
        amount: withShare(row.name, row.amount),
      }))
    : [];
  for (const [name, share] of spreadByName) {
    if (proposalShow === "section" && !sectionRows.some((row) => row.name === name)) {
      sectionRows.push({ name, description: "", amount: share });
    }
  }
  const recap = proposalShow === "section"
    ? sectionRows.map((row) => ({ name: row.name, amount: row.amount }))
    : groups.map((group) => ({ name: group.name, amount: group.amount }));
  const t = job.totals;
  const valid = addDays(job.createdAt, job.printValidDays || 30);
  const showPart = job.printShowParts;
  const columns = proposalColumns(printView, showPart);
  const showSectionSubtotals = proposalSectionSubtotalsVisible(printView);
  const rev = revisionLabel(revision);
  const revMark = revisionMark(revision);
  const identity = letterheadIdentity({
    companyName: COMPANY_NAME,
    hasLogo: Boolean(logoSrc),
    contactLines: letterheadLines,
  });
  const dateLabel = longDate(job.createdAt);
  const meta = [
    { label: "Proposal no.", value: job.number },
    { label: "Rev", value: revMark },
    ...(dateLabel !== "—" ? [{ label: "Date", value: dateLabel }] : []),
    ...(valid !== "—" ? [{ label: "Valid until", value: valid }] : []),
  ];
  const party = preparedFor && (preparedFor.name.trim() || preparedFor.contactName?.trim()) ? preparedFor : null;
  const preparedRows = preparedForRows(
    party
      ? {
          company: party.name,
          contactName: party.contactName,
          title: party.title,
          address: party.address ?? party.lines,
          phone: party.phone,
          email: party.email,
          fallback: job.client,
        }
      : { fallback: job.client },
  );
  const preparedName = preparedRows[0] || "—";
  const preparedLines = preparedRows.slice(1);
  const siteLines = addressLines(siteAddress);
  const offices = (headerOffices ?? []).slice(0, 5);
  // Short estimates get a denser layout so the whole proposal (lines,
  // totals and acceptance) lands on one Letter page.
  const compact = job.items.length <= 14;
  const showBusiness = job.businessPct > 0 || t.business !== 0;
  const totalsLines = proposalTotalsLines(printView, { showBusiness });
  if ((t.misc ?? 0) !== 0) {
    const profitAt = totalsLines.indexOf("profit");
    const at = profitAt === -1 ? totalsLines.indexOf("total") : profitAt + 1;
    if (at >= 0) totalsLines.splice(at, 0, "misc");
  }
  function insertBeforeTax(line: ProposalTotalsLine) {
    const taxAt = totalsLines.indexOf("tax");
    const at = taxAt === -1 ? totalsLines.indexOf("total") : taxAt;
    if (at >= 0) totalsLines.splice(at, 0, line);
  }
  if ((t.management ?? 0) !== 0) insertBeforeTax("management");
  if (t.projectCostsUsed && !t.projectCostsSpread && (t.projectCosts ?? 0) !== 0) insertBeforeTax("projectCosts");
  if (t.fieldCostsUsed && !t.fieldCostsSpread && (t.fieldCosts ?? 0) !== 0) insertBeforeTax("fieldCosts");
  const proposalTotal = printedProposalTotal(t.baseline);

  // Sheets already include the letter margin. A second @page margin would
  // push each 11in sheet onto a blank follower.
  const pageCss = `@media print {
  @page { size: letter; margin: 0; }
}`;

  const body = (
    <>
      <header className="pp-letterhead">
        <div className={offices.length > 0 ? "pp-brand pp-brand-offices" : "pp-brand"}>
          <div className="pp-identity">
            <div className="pp-marks">
              {logoSrc ? (
                <img
                  src={logoSrc}
                  alt=""
                  className="proposal-logo"
                  style={{ objectFit: "contain" }}
                  onLoad={onLogoReady}
                  onError={onLogoReady}
                />
              ) : identity.wordmark ? (
                <p className="pp-wordmark">{identity.wordmark}</p>
              ) : null}
            </div>
            {headerAccred ? (
              <div className="pp-badge" data-testid="proposal-header-badge">
                <AccredStrip logos={headerAccred.logos} where="header" />
              </div>
            ) : null}
          </div>
          {offices.length > 0 ? (
            <ul className="pp-offices" data-testid="proposal-header-offices">
              {offices.map((office) => (
                <li key={office.id} className="pp-office">
                  <p className="pp-office-name">{office.name}</p>
                  {office.lines.map((line, i) => (
                    <p key={i} className="pp-office-line">{line}</p>
                  ))}
                </li>
              ))}
            </ul>
          ) : identity.lines.length > 0 ? (
            <div className="pp-brand-copy">
              {identity.lines.map((line, i) => (
                <p key={i} className="pp-contact">{line}</p>
              ))}
            </div>
          ) : null}
        </div>
        <div className="pp-docmark">
          <p className="pp-doctype">Proposal</p>
          <dl className="pp-docmeta">
            {meta.flatMap((row) => [
              <dt key={`${row.label}-l`}>{row.label}</dt>,
              <dd key={`${row.label}-v`}>{row.value}</dd>,
            ])}
          </dl>
        </div>
      </header>

      <section className="pp-titleblock">
        <div className="pp-tb-cell pp-tb-wide">
          <p className="pp-label">Prepared for</p>
          <Reveal screen={180} object="CLIENT" as="div">
            <div className="pp-client">
              <p className="pp-client-name">{preparedName}</p>
              {preparedLines.map((line, i) => (
                <p key={i} className="pp-client-line">{line}</p>
              ))}
            </div>
          </Reveal>
        </div>
        <div className="pp-tb-cell pp-tb-wide">
          <p className="pp-label">Project</p>
          <p className="pp-project">{job.name || "—"}</p>
          {siteLines.map((line, i) => (
            <p key={i} className="pp-site">{line}</p>
          ))}
        </div>
      </section>

      <section className="pp-scope">
        <h2 className="pp-h">Scope of work</h2>
        <p className="pp-prose">{job.description || "As described in the schedule of values below."}</p>
      </section>

      {proposalShow === "lump" ? (
        <p className="pp-empty">
          {totalsLines.length === 0 ? "Lump sum." : "Lump sum. The price is the proposal total below."}
        </p>
      ) : proposalShow === "section" ? (
        sectionRows.length > 0 ? (
          <section className="pp-schedule" data-testid="proposal-by-section">
            <h2 className="pp-h">Schedule of values</h2>
            <table className="pp-table">
              {sectionRows.map((row, index) => {
                const blurb = stripWrappingQuotes(row.description).trim();
                return (
                <tbody key={row.name} className={index === 0 ? "pp-grp-head" : "pp-grp-head pp-section-page"} data-pp-section-end={row.sectionId}>
                  <tr className="pp-grp-row">
                    <th scope="colgroup" data-testid="proposal-section-name">{row.name}</th>
                  </tr>
                  {blurb ? (
                    <tr className="pp-section-blurb">
                      <td data-testid="proposal-section-description">{blurb}</td>
                    </tr>
                  ) : null}
                  {showSectionSubtotals ? (
                    <tr className="pp-grp-total">
                      <td className="num" data-testid="proposal-section-total">{formatMoney(row.amount)}</td>
                    </tr>
                  ) : null}
                </tbody>
                );
              })}
            </table>
          </section>
        ) : job.items.length === 0 ? (
          <p className="pp-empty">No line items on this estimate yet.</p>
        ) : null
      ) : groups.length > 0 ? (
        <section className="pp-schedule">
          <h2 className="pp-h">Schedule of values</h2>
          <table className="pp-table">
            <colgroup>
              {columns.map((col) => (
                <col key={col} className={columnClass(col)} />
              ))}
            </colgroup>
            {groups.map((g, index) => {
              const subtotal = showSectionSubtotals ? (
                <GroupTotal name={g.name} cols={columns.length} amount={g.amount} />
              ) : null;
              const shownItems = mergePrintedLines(g.items, partCatalog);
              return [
                <tbody key={`${g.name}-h`} className={index === 0 ? "pp-grp-head" : "pp-grp-head pp-section-page"} data-pp-section-end={g.sectionId}>
                  <tr className="pp-grp-row">
                    <th colSpan={columns.length} scope="colgroup">
                      {g.name}
                      <span className="pp-grp-count">
                        {shownItems.length} {shownItems.length === 1 ? "line" : "lines"}
                      </span>
                    </th>
                  </tr>
                </tbody>,
                g.lead ? (
                  <tbody key={`${g.name}-lead`} className="pp-section-note" data-pp-section-end={g.sectionId}>
                    <tr className="pp-section-blurb pp-section-lead">
                      <td colSpan={columns.length} data-testid="proposal-section-lead">
                        <NoteView text={g.lead} images={noteMedia?.images} />
                      </td>
                    </tr>
                  </tbody>
                ) : null,
                proposalShow === "itemized" && shownItems.length > 0 ? (
                  <ColumnHead key={`${g.name}-cols`} columns={columns} sectionId={g.sectionId} />
                ) : null,
                proposalShow === "itemized"
                  ? shownItems.map((item, index) => (
                    <LineRow
                      key={item.id}
                      item={item}
                      columns={columns}
                      images={noteMedia?.images}
                      catalog={partCatalog}
                      sectionId={g.sectionId}
                      trailing={index === shownItems.length - 1 ? subtotal : null}
                    />
                  ))
                  : null,
                g.items.length === 0 && subtotal ? (
                  <tbody key={`${g.name}-total`} className="pp-subtotal" data-pp-section-end={g.sectionId}>{subtotal}</tbody>
                ) : null,
                sectionAttachments(noteMedia?.attachments, g.sectionId, g.name),
              ];
            })}
          </table>
        </section>
      ) : (
        <p className="pp-empty">No line items on this estimate yet.</p>
      )}

      {job.printShowNotes && job.pmNotes ? (
        <section className="pp-notes">
          <h2 className="pp-h">Notes &amp; clarifications</h2>
          <p className="pp-prose">{job.pmNotes}</p>
        </section>
      ) : null}

      <section className="pp-close">
        <div className={totalsLines.length === 0 ? "pp-summary pp-summary-solo" : "pp-summary"}>
          <div className="pp-offer">
            <h2 className="pp-h">{compact ? "Proposal" : "Summary"}</h2>
            {compact || proposalShow === "lump" || !showSectionSubtotals || recap.length === 0 ? null : (
            <table className="pp-bygroup">
              <tbody>
                {recap.map((g) => (
                  <tr key={g.name}>
                    <th>{g.name}</th>
                    <td className="num">
                      <RevealMoney screen={180} amount={g.amount} className="" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
            <p className="pp-offer-note">
              This proposal is valid until <strong>{valid}</strong>. Acceptance is subject to the terms and
              conditions{terms ? " that follow" : ""}.
            </p>
            {job.printShowSigs ? (
              <p className="pp-offer-note">
                The undersigned accepts this proposal, including the terms and conditions, for the total shown and
                authorizes the work to proceed.
              </p>
            ) : null}
          </div>
          {totalsLines.length > 0 ? (
          <table className="pp-totals">
            <tbody>
              {totalsLines.map((line) => (
                <TotalsRow key={line} line={line} job={job} total={proposalTotal} />
              ))}
            </tbody>
          </table>
          ) : null}
        </div>
      </section>

      {job.printShowSigs || terms ? (
        <div className="pp-accept">
          {job.printShowSigs ? (
            <div className="pp-sign">
              <h2 className="pp-h">Acceptance</h2>
              <div className="pp-sign-grid">
                {["Accepted by (customer)", `Proposed by (${COMPANY_NAME})`].map((role) => (
                  <div key={role}>
                    <p className="pp-sign-role">{role}</p>
                    <div className="pp-sign-pair">
                      <p className="pp-sign-line pp-sign-pad">Signature</p>
                      <p className="pp-sign-line pp-sign-pad">Date</p>
                    </div>
                    <div className="pp-sign-pair">
                      <p className="pp-sign-line">Printed name</p>
                      <p className="pp-sign-line">Title</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {terms ? (
            <section className="pp-terms">
              <h2 className="pp-h">Terms &amp; conditions</h2>
              <p className="pp-terms-title">{terms.title}</p>
              <pre>{terms.body}</pre>
            </section>
          ) : null}
        </div>
      ) : null}
      <AttachmentAppendix
        attachments={noteMedia?.attachments ?? []}
        images={noteMedia?.images ?? []}
        sections={job.sections ?? []}
      />
    </>
  );

  return (
    <article
      className={`proposal-page pp${compact ? " pp-compact" : ""}${footerAccred ? " pp-has-footer" : ""}`}
      data-runfoot={`${COMPANY_NAME} · Proposal ${job.number} · ${rev}`}
    >
      <style>{pageCss}</style>
      {footerAccred ? (
        // An outer table: its tfoot spacer repeats on every printed page and
        // reserves room for the fixed accreditation strip.
        <table className="pp-frame">
          <tbody>
            <tr>
              <td>{body}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td>
                <div className="pp-frame-spacer" />
              </td>
            </tr>
          </tfoot>
        </table>
      ) : (
        body
      )}
      {footerAccred ? <AccredStrip logos={footerAccred.logos} where="footer" /> : null}
    </article>
  );
}

function ColumnHead({ columns, sectionId }: { columns: ProposalColumn[]; sectionId?: number }) {
  if (!columns.length) return null;
  return (
    <tbody className="pp-colhead" data-pp-section-end={sectionId}>
      <tr className="pp-colhead">
        {columns.map((col) => (
          <th key={col} className={proposalColumnIsNumeric(col) ? "num" : undefined}>
            {PROPOSAL_COLUMN_LABEL[col]}
          </th>
        ))}
      </tr>
    </tbody>
  );
}

function GroupTotal({ name, cols, amount }: { name: string; cols: number; amount: number }) {
  return (
    <tr className="pp-grp-total">
      <td colSpan={cols - 1}>{name} subtotal</td>
      <td className="num">{formatMoney(amount)}</td>
    </tr>
  );
}

function columnClass(col: ProposalColumn): string {
  if (col === "part") return "col-pn";
  if (col === "description") return "col-desc";
  if (col === "qty") return "col-qty";
  if (col === "unit") return "col-unit";
  return "col-money";
}

function LineRow({
  item,
  columns,
  images,
  catalog,
  sectionId,
  trailing,
}: {
  item: LineItem;
  columns: ProposalColumn[];
  images?: NoteImageSrc[];
  catalog?: PartCatalog;
  sectionId?: number;
  trailing?: ReactNode;
}) {
  const ext = item.qty * item.unitCost;
  const printed = printedLineNote({
    description: item.description,
    partNumber: item.partNumber,
    notes: item.notes,
    catalogDescription: catalogDescription(catalog, item.partNumber),
  });
  const showNote = Boolean(printed.description || printed.notes);
  return (
    <tbody className="pp-item" data-pp-section-end={sectionId}>
      <tr className="pp-line">
        {columns.map((col) => {
          if (col === "part") return <td key={col} className="pn">{item.partNumber}</td>;
          if (col === "description") return <td key={col} />;
          if (col === "qty") return <td key={col} className="num">{item.qty}</td>;
          if (col === "unit") return <td key={col} className="unit">{item.unit}</td>;
          if (col === "unitPrice") return <td key={col} className="num">{formatMoney(item.unitCost)}</td>;
          return <td key={col} className="num">{formatMoney(ext)}</td>;
        })}
      </tr>
      {showNote ? (
        <tr className="pp-line-note">
          <td colSpan={columns.length}>
            {printed.description}
            {printed.notes ? <NoteView text={printed.notes} images={images} /> : null}
          </td>
        </tr>
      ) : null}
      {trailing}
    </tbody>
  );
}

function sectionAttachments(
  attachments: { id: number; sectionId: number; name: string; caption: string }[] | undefined,
  sectionId: number | undefined,
  name: string,
) {
  const rows = (attachments ?? []).filter((row) => sectionId != null && row.sectionId === sectionId);
  if (!rows.length) return null;
  return (
    <tbody key={`${name}-files`} className="pp-attach" data-pp-section-end={sectionId}>
      <tr className="pp-attach-list">
        <td colSpan={99}>
          <p className="pp-attach-label">Attachments</p>
          <ul>
            {rows.map((row) => (
              <li key={row.id}>{row.caption || row.name}</li>
            ))}
          </ul>
        </td>
      </tr>
    </tbody>
  );
}

function AttachmentAppendix({
  attachments,
  images,
  sections,
}: {
  attachments: { id: number; sectionId: number; imageId: number; caption: string; name: string }[];
  images: NoteImageSrc[];
  sections: { id: number; name: string }[];
}) {
  if (!attachments.length) return null;
  const byId = new Map(images.map((image) => [image.id, image]));
  const sectionName = new Map(sections.map((section) => [section.id, section.name]));
  return (
    <section className="pp-appendix" data-testid="proposal-attachments">
      <h2 className="pp-h">Attachments</h2>
      {attachments.map((row) => {
        const image = byId.get(row.imageId);
        if (!image) return null;
        const caption = row.caption || image.name;
        return (
          <figure key={row.id} className="pp-fig pp-img-full">
            <img src={image.src} alt={caption} />
            <figcaption>
              {sectionName.get(row.sectionId) ? `${sectionName.get(row.sectionId)} — ` : ""}
              {caption}
            </figcaption>
          </figure>
        );
      })}
    </section>
  );
}

function TotalsRow({ line, job, total }: { line: ProposalTotalsLine; job: Job; total: number }) {
  const t = job.totals;
  if (line === "subtotal") {
    return (
      <tr>
        <th>Subtotal</th>
        <td><RevealMoney screen={180} amount={t.direct} className="" /></td>
      </tr>
    );
  }
  if (line === "business") {
    return (
      <tr>
        <th>
          {BUSINESS_MULTIPLIER_LABEL} ({formatPct(job.businessPct)}
          {job.businessTabs.length ? ` · ${job.businessTabs.join(", ")}` : ""})
        </th>
        <td><RevealMoney screen={180} amount={t.business} object="PROFIT" className="" /></td>
      </tr>
    );
  }
  if (line === "overhead") {
    return (
      <tr>
        <th>Overhead ({formatPct(job.overheadPct)})</th>
        <td><RevealMoney screen={180} amount={t.overhead} object="PROFIT" className="" /></td>
      </tr>
    );
  }
  if (line === "profit") {
    return (
      <tr>
        <th>Profit ({formatPct(job.profitPct)})</th>
        <td><RevealMoney screen={180} amount={t.profit} object="PROFIT" className="" /></td>
      </tr>
    );
  }
  if (line === "misc") {
    return (
      <tr>
        <th>MISC ({formatPct(job.miscPct ?? 0)})</th>
        <td><RevealMoney screen={180} amount={t.misc ?? 0} object="PROFIT" className="" /></td>
      </tr>
    );
  }
  if (line === "management") {
    return (
      <tr>
        <th>Management</th>
        <td><RevealMoney screen={180} amount={t.management ?? 0} object="COST" className="" /></td>
      </tr>
    );
  }
  if (line === "projectCosts" || line === "fieldCosts") {
    const amount = line === "projectCosts" ? t.projectCosts ?? 0 : t.fieldCosts ?? 0;
    return (
      <tr>
        <th>{line === "projectCosts" ? COST_BLOCK_LABEL.project : COST_BLOCK_LABEL.field}</th>
        <td><RevealMoney screen={180} amount={amount} object="COST" className="" /></td>
      </tr>
    );
  }
  if (line === "tax") {
    return (
      <tr>
        <th>Tax {job.taxExempt ? "(exempt)" : `(${formatPct(job.taxPct)})`}</th>
        <td><RevealMoney screen={180} amount={t.tax} className="" /></td>
      </tr>
    );
  }
  return (
    <tr className="grand">
      <th>Proposal total</th>
      <td><RevealMoney screen={180} amount={total} className="" /></td>
    </tr>
  );
}

/** Footer marks request the small raster so each page does not embed the original file. */
function badgeSrc(src: string): string {
  if (!src.includes("/api/accred-logo") || src.includes("fit=badge")) return src;
  return src.includes("?") ? `${src}&fit=badge` : `${src}?fit=badge`;
}

/** A neat row of accreditation marks, each scaled into the same box. */
export function AccredStrip({ logos, where }: { logos: AccredLogo[]; where: "header" | "footer" }) {
  return (
    <section className={`proposal-accred proposal-accred-${where}`} aria-label="Accreditations">
      {logos.map((l) => (
        <img
          key={l.id}
          src={badgeSrc(l.src)}
          alt={l.name}
          title={l.name}
          className="proposal-accred-logo"
          style={{
            height: ACCRED_PX,
            maxHeight: ACCRED_PX,
            maxWidth: ACCRED_PX * 2,
            width: "auto",
            objectFit: "contain",
            border: 0,
            outline: "none",
            boxShadow: "none",
            background: "transparent",
            padding: 0,
          }}
        />
      ))}
    </section>
  );
}
