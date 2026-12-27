export type LinkCubbyMenuAction = {
  id: "open-link-cubby" | "add-page-link-cubby";
  label: string;
  onSelect: () => void;
};

type Bridge = {
  menuOn: boolean;
  open: () => void;
  addPage: () => void;
};

const EMPTY: LinkCubbyMenuAction[] = [];
let bridge: Bridge | null = null;
let snapshot: LinkCubbyMenuAction[] = EMPTY;
const listeners = new Set<() => void>();

function publish() {
  snapshot = bridge?.menuOn
    ? [
        { id: "open-link-cubby", label: "Open Knapsack", onSelect: () => bridge?.open() },
        { id: "add-page-link-cubby", label: "Add this page to Knapsack", onSelect: () => bridge?.addPage() },
      ]
    : EMPTY;
  for (const listener of listeners) listener();
}

export function setLinkCubbyMenuBridge(next: Bridge | null) {
  bridge = next;
  publish();
}

export function subscribeLinkCubbyMenu(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function linkCubbyMenuActions(): LinkCubbyMenuAction[] {
  return snapshot;
}
