/** Types for the per-screen help file (src/lib/help/screen-help.ts). Pure. */
export type Device = "desktop" | "mobile" | "any";

export type HelpStep = {
  /** CSS selector: [data-help="..."] or an existing [data-testid="..."]. */
  target: string;
  text: string;
  title?: string;
  /** Default "any". "desktop"/"mobile" split at the screen's mobileBelow width. */
  device?: Device;
  /** Move on when the user does this on the target. Default: the Next button only. */
  advanceOn?: "click" | "input" | "change";
  /** Selector that must exist before this step shows (the kettle steams meanwhile). */
  waitFor?: string;
  /** Skip quietly when the target is not on screen (role-gated or empty state). */
  optional?: boolean;
  /** For the helper reference doc only: when this step appears (a role, a tab, data on the page). */
  when?: string;
  kettle?: "point" | "idle" | "celebrate";
};

export type HelpTip = { text: string; device?: Device };
export type Shortcut = { keys: string; does: string; planned?: boolean };

export type HelpBody = {
  /** Bump to greet Noob again and badge "what's new" for Expert. */
  version: number;
  /** "What is this screen for": one line, every mode but Off. */
  purpose: string;
  /** Noob first-visit greeting. */
  greeting?: string;
  /** Width (px) below which "mobile" steps apply. Default 640; Time uses 1024. */
  mobileBelow?: number;
  noob: { steps: HelpStep[]; fields?: Record<string, string>; done?: string };
  novice: { tips: HelpTip[] };
  expert: { tips: HelpTip[]; shortcuts?: Shortcut[]; whatsNew?: { version: number; text: string }[] };
  /** Content still waiting for sign-off: show the purpose line only. */
  pending?: boolean;
};

export type ScreenHelp = HelpBody & {
  /** SCREENS[].id */
  screen: string;
  /** Sub-views on one screen, keyed by the ?pane= value (CROKPIT). */
  panes?: Record<string, HelpBody>;
};

export const sel = {
  help: (id: string) => `[data-help="${id}"]`,
  test: (id: string) => `[data-testid="${id}"]`,
};
