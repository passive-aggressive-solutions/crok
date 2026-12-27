import { useEffect, useRef, type RefObject } from "react";
import { SECTION_IMAGE_MAX_UPSCALE, fitImageBox } from "@/lib/section-images-core";

/** Matches the proposal sheet padding in proposal-page-guides. */
const SHEET = { topIn: 0.32, sideIn: 0.6, bottomIn: 0.6, bottomFooterIn: 0.75 } as const;

/**
 * One Letter sheet for a section image. The sheet does not repeat the
 * letterhead. The caption is the top line, then the picture, scaled to the
 * room that remains. The running footer and accreditation marks stay.
 */
export function SectionImageSheet({
  workRef,
  gen,
  caption,
  src,
  width,
  height,
  index,
  total,
  hasFooter,
  pageH,
}: {
  workRef: RefObject<HTMLElement | null>;
  gen: number;
  caption: string;
  src: string;
  width: number;
  height: number;
  index: number;
  total: number;
  hasFooter: boolean;
  pageH: number;
}) {
  const footRef = useRef<HTMLDivElement>(null);
  const runRef = useRef<HTMLParagraphElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const bottom = hasFooter ? SHEET.bottomFooterIn : SHEET.bottomIn;

  useEffect(() => {
    const source = workRef.current;
    if (!source) return;
    const foot = footRef.current;
    if (foot) {
      const accred = source.querySelector(".proposal-accred-footer");
      foot.replaceChildren(accred ? (accred.cloneNode(true) as HTMLElement) : document.createTextNode(""));
    }
    if (runRef.current) runRef.current.textContent = source.dataset.runfoot ?? "";
    const frame = frameRef.current;
    const img = imgRef.current;
    if (!frame || !img || !(frame.clientWidth > 0) || !(frame.clientHeight > 0)) return;
    const fit = fitImageBox(
      { width, height },
      { width: frame.clientWidth, height: frame.clientHeight },
      SECTION_IMAGE_MAX_UPSCALE,
    );
    img.style.width = `${fit.width}px`;
    img.style.height = `${fit.height}px`;
  }, [workRef, gen, hasFooter, caption, width, height, pageH]);

  return (
    <article
      className="pp-sheet"
      data-testid="proposal-image-page"
      data-image-ratio={height > 0 ? String(width / height) : ""}
      aria-label={`Page ${index + 1} of ${total}`}
    >
      <div
        className="pp-sheet-pad"
        style={{ padding: `${SHEET.topIn}in ${SHEET.sideIn}in ${bottom}in` }}
      >
        <div className="pp-sheet-window pp-image-body" style={{ height: pageH }}>
          <p className="pp-image-caption" data-testid="proposal-image-caption">{caption}</p>
          <div ref={frameRef} className="pp-image-frame" data-testid="proposal-image-frame">
            <img ref={imgRef} className="pp-image-fit" src={src} alt={caption} data-max-upscale={SECTION_IMAGE_MAX_UPSCALE} />
          </div>
        </div>
        {hasFooter ? <div ref={footRef} className="pp-sheet-foot" /> : null}
      </div>
      <p ref={runRef} className="pp-sheet-run" />
      <p className="pp-sheet-page">Page {index + 1} of {total}</p>
    </article>
  );
}
