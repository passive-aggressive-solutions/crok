/**
 * Compare's "Link zoom" choice.
 * Linked (the default): pan and zoom in either pane mirror to the other, in drawing coordinates.
 * Independent: each pane keeps its own view. The choice is remembered per person in this browser.
 */

const STORAGE_PREFIX = "crok-compare-zoom-link:";

export function zoomLinkStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(userId)}`;
}

/** Anything but an explicit "0" means linked, so a first visit and a bad value both link. */
export function parseZoomLink(raw: string | null): boolean {
  return raw !== "0";
}

export function serializeZoomLink(linked: boolean): string {
  return linked ? "1" : "0";
}

type ZoomStore = Pick<Storage, "getItem" | "setItem">;

export function loadZoomLink(storage: ZoomStore, userId: string): boolean {
  return parseZoomLink(storage.getItem(zoomLinkStorageKey(userId)));
}

export function saveZoomLink(storage: ZoomStore, userId: string, linked: boolean): void {
  storage.setItem(zoomLinkStorageKey(userId), serializeZoomLink(linked));
}

/**
 * The view that makes pane `to` show what pane `from` shows. A pane's camera is in its own
 * file's coordinates; each file has an origin, so the shared place is camera + origin.
 * `width` is the visible drawing width, which is what SetView takes.
 */
export function mirroredView(
  cam: { x: number; y: number; width: number },
  fromOrigin: { x: number; y: number },
  toOrigin: { x: number; y: number },
): { x: number; y: number; width: number } {
  return {
    x: cam.x + fromOrigin.x - toOrigin.x,
    y: cam.y + fromOrigin.y - toOrigin.y,
    width: cam.width,
  };
}
