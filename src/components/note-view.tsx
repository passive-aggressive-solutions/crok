import { parseNoteBlocks, type NoteBlock, type NoteImageRef, type NoteInline } from "@/lib/proposal-notes-core";

export type NoteImageSrc = {
  id: number;
  src: string;
  name: string;
  width?: number;
  height?: number;
};

const SIZE_CLASS: Record<NoteImageRef["size"], string> = {
  small: "pp-img-small",
  medium: "pp-img-medium",
  full: "pp-img-full",
};

function Inline({ part, images }: { part: NoteInline; images: Map<number, NoteImageSrc> }) {
  if (part.kind === "text") return <>{part.text}</>;
  const image = images.get(part.image.id);
  if (!image) return null;
  const caption = part.image.caption || "";
  return (
    <figure className={`pp-fig ${SIZE_CLASS[part.image.size]}`}>
      <img src={image.src} alt={caption || image.name} />
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

function Block({ block, images }: { block: NoteBlock; images: Map<number, NoteImageSrc> }) {
  if (block.kind === "list") {
    return (
      <ol className={block.marker === "letter" ? "pp-letters" : "pp-numbers"}>
        {block.items.map((item, index) => (
          <li key={index}>
            {item.map((part, i) => (
              <Inline key={i} part={part} images={images} />
            ))}
          </li>
        ))}
      </ol>
    );
  }
  return (
    <p>
      {block.inlines.map((part, i) => (
        <Inline key={i} part={part} images={images} />
      ))}
    </p>
  );
}

/** Safe note body. User text is a text node. Images are shop files, not markup. */
export function NoteView({ text, images }: { text: string; images?: readonly NoteImageSrc[] }) {
  const blocks = parseNoteBlocks(text);
  const byId = new Map((images ?? []).map((image) => [image.id, image]));
  if (!blocks.length) return null;
  return (
    <div className="pp-note">
      {blocks.map((block, index) => (
        <Block key={index} block={block} images={byId} />
      ))}
    </div>
  );
}
