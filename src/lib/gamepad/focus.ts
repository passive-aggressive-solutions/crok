export type FocusDir = "up" | "down" | "left" | "right";

export type FocusBox = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  row: string;
};

function center(box: FocusBox) {
  return { cx: box.x + box.w / 2, cy: box.y + box.h / 2 };
}

function overlapsRow(a: FocusBox, b: FocusBox): boolean {
  if (a.row && a.row === b.row) return true;
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return bottom - top > Math.min(a.h, b.h) * 0.4;
}

/** Next focus id. A missing current starts at the top-left. Same id means stay. */
export function nextFocus(boxes: readonly FocusBox[], current: string | null, dir: FocusDir): string | null {
  if (!boxes.length) return null;
  const cur = boxes.find((box) => box.id === current) ?? null;
  if (!cur) {
    const first = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x)[0];
    return first ? first.id : null;
  }
  const c = center(cur);
  if (dir === "left" || dir === "right") {
    const sign = dir === "right" ? 1 : -1;
    const same = boxes.filter((box) => box.id !== cur.id && overlapsRow(box, cur));
    const ahead = same.filter((box) => sign * (center(box).cx - c.cx) > 1);
    const pick = [...ahead].sort((a, b) => sign * (center(a).cx - center(b).cx))[0];
    return pick ? pick.id : cur.id;
  }
  const sign = dir === "down" ? 1 : -1;
  const ahead = boxes.filter((box) => box.id !== cur.id && sign * (center(box).cy - c.cy) > 1);
  const pick = [...ahead].sort((a, b) => {
    const dy = Math.abs(center(a).cy - c.cy) - Math.abs(center(b).cy - c.cy);
    if (Math.abs(dy) > 1) return dy;
    return Math.abs(center(a).cx - c.cx) - Math.abs(center(b).cx - c.cx);
  })[0];
  return pick ? pick.id : cur.id;
}

/** Selected tab index, wrapping. -1 when the list is empty. */
export function nextTabIndex(count: number, selected: number, dir: -1 | 1): number {
  if (count <= 0) return -1;
  const index = selected >= 0 && selected < count ? selected : 0;
  return (index + dir + count) % count;
}
