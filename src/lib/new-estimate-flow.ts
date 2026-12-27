import { ESTIMATE_CREATE_REQUIRED, newEstimateBlock } from "./estimate-due.ts";
import { saveStatusText, type SavePhase } from "./save-standard.ts";

/**
 * First save of a new estimate. The number, the confirmation, the replace
 * navigation, and the print target all come from here so the screen and the
 * tests share one result.
 */

export const SAVED_ESTIMATE_NOTICE_KEY = "crok.savedEstimateNotice";

/** Same-tab handoff. Survives a client navigation even when storage is blocked. */
let pendingNumber: string | null = null;

export type EstimateDraft = {
  name: string;
  client: string;
  description: string;
  bidDue: string;
};

export type EstimateRoute = {
  to: "/jobs/$ref";
  params: { ref: string };
  replace: true;
};

export type EstimatePrintRoute = {
  to: "/print/$ref";
  params: { ref: string };
};

export type NoticeStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function draftReady(draft: EstimateDraft): boolean {
  return newEstimateBlock(draft) == null;
}

export function draftsEqual(a: EstimateDraft, b: EstimateDraft): boolean {
  return a.name === b.name && a.client === b.client && a.description === b.description && a.bidDue === b.bidDue;
}

/** Saving… and Saved match the save standard. Failure names itself so it cannot be missed. */
export function estimateSaveStatusText(phase: SavePhase): "Saving…" | "Saved" | "Save failed — retry" | null {
  if (phase === "error") return "Save failed — retry";
  const standard = saveStatusText(phase);
  if (standard === "Saving…" || standard === "Saved") return standard;
  return null;
}

export function savedEstimateMessage(number: string): string {
  return `Saved, estimate #${number}`;
}

export function estimateDetailTarget(number: string): EstimateRoute {
  return { to: "/jobs/$ref", params: { ref: number }, replace: true };
}

/** Same preview the estimate page already opens. No second print path. */
export function estimatePrintTarget(number: string): EstimatePrintRoute {
  return { to: "/print/$ref", params: { ref: number } };
}

export type SettledEstimate =
  | {
      ok: true;
      number: string;
      confirmation: string;
      redirect: EstimateRoute;
      print: EstimatePrintRoute;
      showPrint: true;
      phase: "saved";
      statusText: "Saved";
    }
  | {
      ok: false;
      number: null;
      confirmation: null;
      redirect: null;
      showPrint: false;
      phase: "error";
      statusText: "Save failed — retry";
      error: string;
    };

export function settleCreatedEstimate(number: string): SettledEstimate {
  const trimmed = number.trim();
  if (!trimmed) return settleFailedEstimate(new Error("Save failed — retry"));
  return {
    ok: true,
    number: trimmed,
    confirmation: savedEstimateMessage(trimmed),
    redirect: estimateDetailTarget(trimmed),
    print: estimatePrintTarget(trimmed),
    showPrint: true,
    phase: "saved",
    statusText: "Saved",
  };
}

export function settleFailedEstimate(err: unknown): Extract<SettledEstimate, { ok: false }> {
  const error = err instanceof Error && err.message ? err.message : "Save failed — retry";
  return {
    ok: false,
    number: null,
    confirmation: null,
    redirect: null,
    showPrint: false,
    phase: "error",
    statusText: "Save failed — retry",
    error,
  };
}

/**
 * Create one estimate from a draft. A thrown create stays on this screen
 * with an error and does not navigate. A number replaces this draft with
 * the estimate page so Back cannot open a second blank one.
 */
export async function openNewEstimate(
  draft: EstimateDraft,
  create: (draft: EstimateDraft) => Promise<{ number: string }>,
): Promise<SettledEstimate> {
  const blocked = newEstimateBlock(draft);
  if (blocked) throw new Error(blocked);
  try {
    const job = await create({
      name: draft.name.trim(),
      client: draft.client.trim(),
      description: draft.description.trim(),
      bidDue: draft.bidDue.trim(),
    });
    return settleCreatedEstimate(job.number);
  } catch (err) {
    return settleFailedEstimate(err);
  }
}

export function rememberSavedEstimate(number: string, store: NoticeStore): void {
  pendingNumber = number;
  try {
    store.setItem(SAVED_ESTIMATE_NOTICE_KEY, number);
  } catch {
    /* private mode: the in-memory handoff still reaches the estimate page */
  }
}

/** Read and clear the confirmation for this estimate. A different number is left alone. */
export function takeSavedEstimateNotice(number: string, store: NoticeStore): string | null {
  let stored: string | null = null;
  try {
    stored = store.getItem(SAVED_ESTIMATE_NOTICE_KEY);
  } catch {
    stored = null;
  }
  if (pendingNumber !== number && stored !== number) return null;
  if (pendingNumber === number) pendingNumber = null;
  if (stored === number) {
    try {
      store.removeItem(SAVED_ESTIMATE_NOTICE_KEY);
    } catch {
      /* already showing the confirmation */
    }
  }
  return savedEstimateMessage(number);
}
