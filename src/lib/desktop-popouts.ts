/**
 * Browser windows the Mint window list can focus and close.
 * The Windows desk registers itself from the panel. Other pop-outs can
 * register here later. Workspaces and desktop launchers are not this list.
 */

export type DeskPopout = {
  id: string;
  title: string;
  focus: () => void;
  close: () => void;
};

const open = new Map<string, DeskPopout>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) listener();
}

export function registerDeskPopout(popout: DeskPopout): () => void {
  const id = popout.id.trim();
  if (!id) return () => {};
  open.set(id, { ...popout, id });
  publish();
  return () => {
    if (open.get(id) === undefined) return;
    open.delete(id);
    publish();
  };
}

export function deskPopouts(): DeskPopout[] {
  return [...open.values()];
}

export function subscribeDeskPopouts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
