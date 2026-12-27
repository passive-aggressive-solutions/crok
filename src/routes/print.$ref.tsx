import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Printer, X } from "lucide-react";
import { ProposalPageGuides, type SectionPrintRequest } from "@/components/proposal-page-guides";
import { ProposalDoc } from "@/components/proposal-doc";
import { useProposalPrintView } from "@/components/proposal-print-options";
import { RedirectToSignIn } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { logoShownOnEstimate, termsShownOnEstimate } from "@/lib/estimate-setup-core";
import { getJob } from "@/lib/jobs";
import { listLogos } from "@/lib/logos";
import { getEstimateAccreditation } from "@/lib/accreditation";
import { getTerms } from "@/lib/terms";
import { listRevisions, readRevisionProposal } from "@/lib/revisions";
import { revisionPrintSearch, type RevisionPrintSearch } from "@/lib/revision-proposal-core";
import { getProposalCompany } from "@/lib/proposal-company";
import { getProposalParty } from "@/lib/proposal-party";
import { getProposalNoteMedia } from "@/lib/note-images";
import { noteImageUrl } from "@/lib/note-image-core";
import { listSectionImages } from "@/lib/section-images";
import { proposalPartDescriptions } from "@/lib/proposal-catalog";
import { noteProposalPrinted } from "@/lib/merit";

export const Route = createFileRoute("/print/$ref")({
  validateSearch: (raw: Record<string, unknown>): RevisionPrintSearch => revisionPrintSearch(raw),
  component: PrintPage,
});

function PrintPage() {
  const { ref } = Route.useParams();
  const printViewState = useProposalPrintView();
  const search = Route.useSearch();
  const rev = search.rev;
  const showingSnapshot = rev != null;
  const navigate = useNavigate();
  const { user, isPending } = useCurrentUserState();
  const liveQ = useQuery({
    queryKey: ["job", ref],
    queryFn: () => getJob({ data: { ref } }),
    enabled: Boolean(user) && !showingSnapshot,
  });
  const snapQ = useQuery({
    queryKey: ["revision-proposal", ref, rev],
    queryFn: () => {
      if (rev == null) throw new Error("That revision is not on this estimate.");
      return readRevisionProposal({ data: { ref, rev } });
    },
    enabled: Boolean(user) && showingSnapshot,
  });
  const job = showingSnapshot ? snapQ.data?.job : liveQ.data;
  const logosQ = useQuery({
    queryKey: ["print-logos"],
    queryFn: () => listLogos(),
    enabled: Boolean(user),
  });
  const accredQ = useQuery({
    queryKey: ["accred-estimate", job?.number],
    queryFn: () => getEstimateAccreditation({ data: { ref: job!.number } }),
    enabled: Boolean(user && job),
  });
  const termsQ = useQuery({
    queryKey: ["proposal-terms", job?.number, job?.termsId],
    queryFn: async () => {
      if (!job?.termsId) return null;
      const doc = await getTerms({ data: { id: job.termsId } });
      return termsShownOnEstimate(job.termsId, doc);
    },
    enabled: Boolean(user && job),
  });

  const revQ = useQuery({
    queryKey: ["revisions", job?.number],
    queryFn: () => listRevisions({ data: { ref: job!.number } }),
    // The live proposal's rev mark is this estimate's own list. A job's older
    // revisions open from the header, on the estimate number, as a snapshot.
    enabled: Boolean(user && job?.status === "estimate") && !showingSnapshot,
  });
  const companyQ = useQuery({
    queryKey: ["proposal-company", ref],
    queryFn: () => getProposalCompany({ data: { ref } }),
    enabled: Boolean(user),
  });
  const notesQ = useQuery({
    queryKey: ["proposal-notes", job?.number],
    queryFn: () => getProposalNoteMedia({ data: { ref: job!.number } }),
    enabled: Boolean(user && job) && !showingSnapshot,
  });
  const sectionImagesQ = useQuery({
    queryKey: ["section-images", job?.number],
    queryFn: () => listSectionImages({ data: { ref: job!.number } }),
    enabled: Boolean(user && job) && !showingSnapshot,
  });
  const sectionPrints = useMemo((): SectionPrintRequest[] => {
    const sections = (job?.sections ?? []).filter((section) => section.printImages === true);
    if (showingSnapshot) {
      const images = snapQ.data?.sectionImages ?? [];
      return sections.map((section) => ({
        sectionId: section.id,
        title: section.name,
        printImages: true,
        images: images
          .filter((image) => image.sectionId === section.id)
          .map((image) => ({
            id: image.id,
            src: noteImageUrl(image.imageId, "full"),
            width: image.width,
            height: image.height,
          })),
      }));
    }
    const images = sectionImagesQ.data?.images ?? [];
    return sections.map((section) => ({
      sectionId: section.id,
      title: section.name,
      printImages: true,
      images: images
        .filter((image) => image.sectionId === section.id)
        .map((image) => ({
          id: image.id,
          src: image.src,
          width: image.width,
          height: image.height,
        })),
    }));
  }, [showingSnapshot, job?.sections, sectionImagesQ.data, snapQ.data?.sectionImages]);
  const partNumbers = [...new Set((job?.items ?? []).map((item) => item.partNumber.trim()).filter(Boolean))];
  const catalogQ = useQuery({
    queryKey: ["proposal-catalog", job?.number, partNumbers.join("\n")],
    queryFn: () => proposalPartDescriptions({ data: { ref: job!.number, parts: partNumbers } }),
    enabled: Boolean(user && job),
  });
  const partyQ = useQuery({
    queryKey: ["proposal-party", job?.number],
    queryFn: () => getProposalParty({ data: { ref: job!.number } }),
    enabled: Boolean(user && job),
  });
  const latestRev = revQ.data?.reduce((m, r) => Math.max(m, r.rev), 0) ?? null;
  const shownRev = showingSnapshot ? (snapQ.data?.rev ?? null) : latestRev;

  const logos = logosQ.data ?? [];
  const logo = logoShownOnEstimate(job?.printLogoId, logos);
  const logoSrc = logo?.src || null;

  const sheetRef = useRef<HTMLDivElement>(null);
  const [imagesReady, setImagesReady] = useState(false);
  // Everything the proposal shows. It renders only once all of it has settled
  // (success or error), so the company name never flashes a placeholder.
  // A revision view does not wait on the live revision list.
  const revisionsReady = showingSnapshot || !revQ.isPending;
  const dataReady =
    Boolean(job) &&
    printViewState.ready &&
    !logosQ.isPending &&
    !accredQ.isPending &&
    !termsQ.isPending &&
    revisionsReady &&
    !companyQ.isPending &&
    !partyQ.isPending &&
    !catalogQ.isPending &&
    (showingSnapshot || !notesQ.isPending) &&
    (showingSnapshot || !sectionImagesQ.isPending);

  useEffect(() => {
    if (!dataReady) return;
    setImagesReady(false);
    let live = true;
    const imgs = Array.from(sheetRef.current?.querySelectorAll<HTMLImageElement>(".proposal-page img, img[data-section-image-preload]") ?? []);
    void Promise.all(
      imgs.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise<void>((done) => {
              img.addEventListener("load", () => done(), { once: true });
              img.addEventListener("error", () => done(), { once: true });
            }),
      ),
    ).then(() => {
      if (live) setImagesReady(true);
    });
    return () => {
      live = false;
    };
  }, [dataReady, logoSrc, accredQ.data, notesQ.data, sectionImagesQ.data, snapQ.data?.sectionImages]);

  const allReady = dataReady && imagesReady;

  const closePreview = useCallback(() => {
    if (!job) return;
    void navigate({ to: "/jobs/$ref", params: { ref: job.number } });
  }, [job, navigate]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      closePreview();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closePreview]);

  if (isPending) {
    return <p className="proposal-wait">Loading proposal…</p>;
  }
  if (!user) return <RedirectToSignIn />;
  if (showingSnapshot) {
    if (snapQ.isPending) return <p className="proposal-wait">Loading proposal…</p>;
    if (snapQ.isError || !job) {
      const message = snapQ.error instanceof Error ? snapQ.error.message : "Could not open that revision.";
      return (
        <div className="proposal-wait">
          <p>{message}</p>
          <button type="button" onClick={() => void navigate({ to: "/jobs/$ref", params: { ref } })}>
            Back to the estimate
          </button>
        </div>
      );
    }
  } else if (liveQ.isPending) {
    return <p className="proposal-wait">Loading proposal…</p>;
  } else if (liveQ.isError || !job) {
    return (
      <div className="proposal-wait">
        <p>Could not load that estimate.</p>
        <button type="button" onClick={() => void navigate({ to: "/estimates" })}>
          Back to estimates
        </button>
      </div>
    );
  }
  if (!job) {
    return <p className="proposal-wait">Loading proposal…</p>;
  }

  function savePdf() {
    if (!allReady) return;
    document.title = showingSnapshot && shownRev != null
      ? `Proposal ${job!.number} Rev ${shownRev}`
      : `Proposal ${job!.number}`;
    window.print();
    void noteProposalPrinted({ data: { ref: job!.number } });
  }

  return (
    <div
      className="proposal-sheet"
      ref={sheetRef}
      data-testid={showingSnapshot ? "revision-preview" : undefined}
      data-readonly={showingSnapshot ? "true" : undefined}
      data-rev={showingSnapshot && shownRev != null ? String(shownRev) : undefined}
    >
      <div className="proposal-toolbar no-print">
        <button
          type="button"
          onClick={savePdf}
          disabled={!allReady}
          aria-busy={!allReady}
          aria-label="Print"
          title="Print"
        >
          <Printer size={16} aria-hidden="true" />
        </button>
        <button type="button" onClick={closePreview} aria-label="Close" title="Close">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {!dataReady ? (
        <p className="proposal-wait">Loading proposal…</p>
      ) : (
      <ProposalPageGuides ready={allReady} sectionPrints={sectionPrints}>
      <ProposalDoc
        job={job} terms={termsQ.data ?? null} logoSrc={logoSrc} accreditation={accredQ.data ?? null}
        printView={printViewState.view}
        revision={shownRev}
        companyName={companyQ.data?.display ?? null}
        letterheadLines={companyQ.data?.contactLines ?? []}
        headerOffices={companyQ.data?.headerOffices ?? []}
        preparedFor={partyQ.data?.linked ? {
          name: partyQ.data.name,
          contactName: partyQ.data.contactName,
          title: partyQ.data.title,
          address: partyQ.data.address,
          phone: partyQ.data.phone,
          email: partyQ.data.email,
          lines: partyQ.data.lines,
        } : null}
        siteAddress={partyQ.data?.siteAddress || null}
        noteMedia={showingSnapshot ? null : notesQ.data ?? null}
        partCatalog={catalogQ.data}
      />
      </ProposalPageGuides>
      )}
    </div>
  );
}
