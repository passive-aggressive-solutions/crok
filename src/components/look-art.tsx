/** Empty-state art for the Illustrated look. Hidden by CSS under any other look. */
const SRC = {
  items: "/look/empty-items.webp",
  search: "/look/empty-search.webp",
  done: "/look/empty-done.webp",
} as const;

export function LookArt({ kind }: { kind: keyof typeof SRC }) {
  return <img className="look-art" src={SRC[kind]} alt="" aria-hidden loading="lazy" decoding="async" width={168} height={112} />;
}
