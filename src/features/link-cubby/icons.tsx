import type { ReactNode } from "react";
import type { LinkCubbyItemType } from "./types";

const P = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);

const paths: Record<LinkCubbyItemType, ReactNode> = {
  link: P(<><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" /></>),
  page: P(<><rect x="3.5" y="4" width="17" height="16" rx="2.5" /><path d="M3.5 9h17" /><circle cx="6.8" cy="6.5" r=".6" fill="currentColor" /></>),
  estimate: P(<><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8.5 8h7M8.5 12h3" /><path d="M13.5 16.5h2M14.5 15.5v2" /></>),
  project: P(<><path d="M3 20h18" /><path d="M5 20V9l7-5 7 5v11" /><path d="M10 20v-6h4v6" /></>),
  doc: P(<><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /><path d="M10 13h6M10 17h6" /></>),
  report: P(<><path d="M4 20V4" /><path d="M4 20h16" /><rect x="7" y="12" width="3" height="5" /><rect x="12" y="8" width="3" height="9" /><rect x="17" y="5" width="3" height="12" /></>),
  file: P(<><path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /></>),
  image: P(<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4 4 3 3-2 4.5 3" /></>),
  video: P(<><rect x="3" y="5.5" width="14" height="13" rx="2.5" /><path d="m17 10 4-2.5v9L17 14z" /></>),
  person: P(<><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></>),
};

/** Per-type accent hue (used on the 3D index cards and list chips). */
export const TYPE_HUE: Record<LinkCubbyItemType, number> = {
  link: 215, page: 190, estimate: 28, project: 205, doc: 150, report: 275, file: 45, image: 320, video: 0, person: 100,
};

export function TypeIcon({ type, className }: { type: LinkCubbyItemType; className?: string }) {
  return <span className={className} style={{ display: "inline-flex" }}>{paths[type] ?? paths.link}</span>;
}

export const Icon = {
  close: P(<><path d="M6 6l12 12M18 6 6 18" /></>),
  plus: P(<><path d="M12 5v14M5 12h14" /></>),
  trash: P(<><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>),
  pencil: P(<><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></>),
  external: P(<><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>),
  grip: (
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true">
      {[8, 12, 16].flatMap((y) => [9, 15].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.3" />))}
    </svg>
  ),
  cabinet: P(<><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M4 9h16M4 15h16M10 6h4M10 12h4M10 18h4" /></>),
  bookmarkPlus: P(<><path d="M6 4h12v16l-6-4-6 4z" /><path d="M12 8v5M9.5 10.5h5" /></>),
  swatch: P(<><circle cx="12" cy="12" r="8" /><path d="M12 4v16" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" /></>),
  chevron: P(<><path d="m9 6 6 6-6 6" /></>),
};
