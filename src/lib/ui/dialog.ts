export const DIALOG_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function isDialogDismissKey(key: string): boolean {
  return key === "Escape";
}

/** Tab wraps inside the dialog. A negative current index means focus is not in the list yet. */
export function nextFocusIndex(count: number, current: number, shift: boolean): number {
  if (count <= 0) return 0;
  if (current < 0) return shift ? count - 1 : 0;
  const step = shift ? -1 : 1;
  return (current + step + count) % count;
}

export function dialogKeyPlan(
  key: string,
  shift: boolean,
  count: number,
  current: number,
): { type: "close" } | { type: "focus"; index: number } | null {
  if (isDialogDismissKey(key)) return { type: "close" };
  if (key !== "Tab") return null;
  return { type: "focus", index: nextFocusIndex(count, current, shift) };
}

export function focusableElements(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE)].filter((node) => node.tabIndex >= 0 && node.getAttribute("aria-hidden") !== "true");
}
