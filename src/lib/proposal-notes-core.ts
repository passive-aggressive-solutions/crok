/**
 * Section notes on a printed proposal, and the plain-text notes they are
 * written in. The stored text is never HTML. Lists and images are a small
 * token language this module parses. Rendering walks that tree and emits
 * text nodes, so a note cannot inject markup.
 */
import { SECTION_DESCRIPTION_MAX } from "./estimate-sections-core.ts";

function isProjectManagerRole(slugOrLabel: string): boolean {
  return /^project[\s_-]?manager/.test(String(slugOrLabel ?? "").trim().toLowerCase());
}

export const NOTE_IMAGE_SIZES = ["small", "medium", "full"] as const;
export type NoteImageSize = (typeof NOTE_IMAGE_SIZES)[number];

export type NoteImageRef = {
  id: number;
  size: NoteImageSize;
  caption: string;
};

export type NoteInline =
  | { kind: "text"; text: string }
  | { kind: "image"; image: NoteImageRef };

export type NoteBlock =
  | { kind: "paragraph"; inlines: NoteInline[] }
  | { kind: "list"; marker: "number" | "letter"; items: NoteInline[][] };

const IMAGE_TOKEN = /\[\[img:(\d+)\|(small|medium|full)(?:\|([^\]]*))?\]\]/g;

export function isNoteImageSize(value: string): value is NoteImageSize {
  return value === "small" || value === "medium" || value === "full";
}

/** Token stored in the note. Caption cannot contain ] or a line break. */
export function imageToken(id: number, size: NoteImageSize, caption = ""): string {
  const safeId = Math.floor(id);
  if (!(safeId > 0)) throw new Error("Pick an image.");
  const cap = caption.replace(/[\r\n\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  return cap ? `[[img:${safeId}|${size}|${cap}]]` : `[[img:${safeId}|${size}]]`;
}

export function imageIdsInText(text: string): number[] {
  const ids: number[] = [];
  const re = new RegExp(IMAGE_TOKEN.source, "g");
  for (const match of text.matchAll(re)) {
    const id = Number(match[1]);
    if (id > 0 && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Insert a token at a caret. The caret lands after the token. */
export function insertNoteToken(text: string, cursor: number, token: string): { text: string; cursor: number } {
  const at = Math.max(0, Math.min(text.length, Math.floor(cursor) || 0));
  const before = text.slice(0, at);
  const after = text.slice(at);
  const gapBefore = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const gapAfter = after.length > 0 && !/^\s/.test(after) ? " " : "";
  const next = `${before}${gapBefore}${token}${gapAfter}${after}`;
  return { text: next, cursor: before.length + gapBefore.length + token.length };
}

function inlinesOf(source: string): NoteInline[] {
  const out: NoteInline[] = [];
  const re = new RegExp(IMAGE_TOKEN.source, "g");
  let last = 0;
  for (const match of source.matchAll(re)) {
    const index = match.index ?? 0;
    if (index > last) out.push({ kind: "text", text: source.slice(last, index) });
    const caption = (match[3] ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    out.push({
      kind: "image",
      image: { id: Number(match[1]), size: match[2] as NoteImageSize, caption },
    });
    last = index + match[0].length;
  }
  if (last < source.length) out.push({ kind: "text", text: source.slice(last) });
  return out.filter((part) => part.kind === "image" || part.text.length > 0);
}

const NUMBERED = /^(\d+)\.\s+(.*)$/;
const LETTERED = /^([a-zA-Z])\.\s+(.*)$/;

/**
 * Paragraphs, numbered lists (1. 2.), and lettered lists (a. b.).
 * A blank line ends a paragraph. A list is a run of marked lines.
 * Anything that looks like a tag stays ordinary text.
 */
export function parseNoteBlocks(raw: string): NoteBlock[] {
  const lines = String(raw ?? "").replace(/\r\n/g, "\n").split("\n");
  const blocks: NoteBlock[] = [];
  let para: string[] = [];

  function flushPara() {
    if (!para.length) return;
    const text = para.join("\n");
    para = [];
    if (!text.trim() && !imageIdsInText(text).length) return;
    blocks.push({ kind: "paragraph", inlines: inlinesOf(text) });
  }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const numbered = NUMBERED.exec(line);
    const lettered = !numbered ? LETTERED.exec(line) : null;
    if (numbered || lettered) {
      flushPara();
      const marker = numbered ? "number" : "letter";
      const pattern = numbered ? NUMBERED : LETTERED;
      const items: NoteInline[][] = [];
      while (i < lines.length) {
        const hit = pattern.exec(lines[i] ?? "");
        if (!hit) break;
        items.push(inlinesOf(hit[2] ?? ""));
        i += 1;
      }
      blocks.push({ kind: "list", marker, items });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      i += 1;
      continue;
    }
    para.push(line);
    i += 1;
  }
  flushPara();
  return blocks;
}

/** Visible characters, for tests that the sanitizer did not keep a tag. */
export function notePlainText(blocks: readonly NoteBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    const rows = block.kind === "paragraph" ? [block.inlines] : block.items;
    for (const row of rows) {
      for (const inline of row) {
        if (inline.kind === "text") parts.push(inline.text);
        else if (inline.image.caption) parts.push(inline.image.caption);
      }
    }
  }
  return parts.join("");
}

export function appendSectionNote(current: string, addition: string): string {
  const extra = addition.replace(/\s+$/g, "").trim();
  if (!extra) return current;
  const base = current.replace(/\s+$/g, "");
  const next = base ? `${base}\n\n${extra}` : extra;
  if (next.length > SECTION_DESCRIPTION_MAX) {
    throw new Error(`Section notes stop at ${SECTION_DESCRIPTION_MAX} characters.`);
  }
  return next;
}

export type MoveLineNotePlan = {
  sectionNotes: string;
  lineNotes: string;
  lineDescription: string;
  moved: "notes" | "description";
  movedText: string;
};

/**
 * Append the line note onto the section and clear it.
 * A line_notes value moves first. When that is empty, the description that
 * prints as the line note moves, and the part number stays on the line.
 */
export function planMoveLineNote(input: {
  sectionNotes: string;
  lineNotes: string;
  lineDescription: string;
}): MoveLineNotePlan | { error: string } {
  const notes = input.lineNotes.trim();
  const description = input.lineDescription.trim();
  if (notes) {
    return {
      sectionNotes: appendSectionNote(input.sectionNotes, notes),
      lineNotes: "",
      lineDescription: input.lineDescription,
      moved: "notes",
      movedText: notes,
    };
  }
  if (!description) return { error: "That line has no note to move." };
  return {
    sectionNotes: appendSectionNote(input.sectionNotes, description),
    lineNotes: input.lineNotes,
    lineDescription: "",
    moved: "description",
    movedText: description,
  };
}

export type SectionNoteSource = {
  id?: number;
  name: string;
  description?: string;
  proposalNotes?: boolean;
};

/**
 * Itemized schedule: section notes print under the header only when the
 * section flag is on. Off (the default) leaves the schedule as it is.
 * By-section blurbs are a different layout and are not gated here.
 */
export function itemizedSectionLead(section: SectionNoteSource | null | undefined): string {
  if (!section?.proposalNotes) return "";
  return (section.description || "").trim();
}

export type ScheduleNoteOrder = {
  name: string;
  lead: string;
  lines: { description: string; notes: string }[];
};

/** Print order inside one itemized section: lead notes, then each line's own note. */
export function scheduleNoteOrder(
  section: SectionNoteSource,
  lines: readonly { description?: string; notes?: string }[],
): ScheduleNoteOrder {
  return {
    name: section.name,
    lead: itemizedSectionLead(section),
    lines: lines.map((line) => ({
      description: (line.description || "").trim(),
      notes: (line.notes || "").trim(),
    })),
  };
}

export type NoteLibraryActor = {
  isOwner?: boolean;
  isDeveloper?: boolean;
  role?: string | null;
  access?: { estimate?: string | null } | null;
};

export function canEditEstimateNotes(me: NoteLibraryActor): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = (me.role ?? "").trim().toLowerCase();
  if (role === "owner" || role === "developer") return true;
  const level = String(me.access?.estimate ?? "none");
  return level === "edit" || level === "admin";
}

/**
 * Who may add or remove a library image: owner, developer, chief estimator,
 * or a PM-level role, and only when that person can edit estimates.
 * Estimate admin access can too. The admin role name does not.
 */
export function canManageNoteLibrary(me: NoteLibraryActor): boolean {
  if (!canEditEstimateNotes(me)) return false;
  if (me.isOwner || me.isDeveloper) return true;
  const role = (me.role ?? "").trim().toLowerCase();
  if (role === "owner" || role === "developer" || role === "chief_estimator") return true;
  if (isProjectManagerRole(role)) return true;
  return String(me.access?.estimate ?? "none") === "admin";
}

export const NOTE_LIBRARY_ADMIN_ONLY =
  "Only an owner, a chief estimator, a project manager, or an estimate admin can change the image library.";
