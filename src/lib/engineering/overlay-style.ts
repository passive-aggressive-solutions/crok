/**
 * Overlay line styles. Color is never the only cue: A-only is dashed, B-only is thick and solid,
 * and lines on both are thin. The legend names each one in words.
 */
export const OVERLAY_STYLE = {
  removed: { dash: [6, 3], width: 1.5, label: "Only in A", look: "dashed" },
  added: { dash: [] as number[], width: 2.75, label: "Only in B", look: "thick solid" },
  same: { dash: [] as number[], width: 0.75, label: "Both", look: "thin solid" },
} as const;
