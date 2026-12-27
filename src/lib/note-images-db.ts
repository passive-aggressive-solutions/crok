/**
 * Shop image library and the attachments a proposal lists under a section.
 * Every read and write takes the caller's shop id. A row from another shop
 * is not returned.
 */
import { SECTION_DESCRIPTION_MAX } from "./estimate-sections-core.ts";
import {
  NOTE_IMAGE_ESTIMATE_MAX,
  NOTE_IMAGE_LIBRARY_MAX,
  noteImageCountOk,
  type NoteImageSize,
} from "./note-image-core.ts";
import { imageIdsInText, planMoveLineNote } from "./proposal-notes-core.ts";
import { assertProposalEditable } from "./accepted-estimate-lock.ts";

export type NoteQuery = {
  query: <T>(text: string, params?: unknown[]) => Promise<T[]>;
};

export type ShopImageRow = {
  id: number;
  name: string;
  tags: string;
  defaultSize: NoteImageSize;
  defaultCaption: string;
  contentType: string;
  width: number;
  height: number;
  inLibrary: boolean;
};

export type NoteAttachmentRow = {
  id: number;
  sectionId: number;
  imageId: number;
  caption: string;
  sortOrder: number;
  name: string;
};

const IMAGE_COLS = `id, name, tags, default_size, default_caption, content_type, width, height, in_library`;

type ImageSql = {
  id: number;
  name: string;
  tags: string;
  default_size: string;
  default_caption: string;
  content_type: string;
  width: number;
  height: number;
  in_library: boolean;
};

function mapImage(row: ImageSql): ShopImageRow {
  const size = row.default_size === "small" || row.default_size === "full" ? row.default_size : "medium";
  return {
    id: Number(row.id),
    name: row.name,
    tags: row.tags ?? "",
    defaultSize: size,
    defaultCaption: row.default_caption ?? "",
    contentType: row.content_type,
    width: Number(row.width) || 0,
    height: Number(row.height) || 0,
    inLibrary: Boolean(row.in_library),
  };
}

export async function listShopImages(q: NoteQuery, shopId: string, libraryOnly = true): Promise<ShopImageRow[]> {
  const rows = await q.query<ImageSql>(
    `select ${IMAGE_COLS} from shop_images
      where shop_id = $1 and ($2::boolean = false or in_library = true)
      order by lower(name), id`,
    [shopId, libraryOnly],
  );
  return rows.map(mapImage);
}

export async function shopImageFor(q: NoteQuery, shopId: string, id: number): Promise<ShopImageRow | null> {
  const rows = await q.query<ImageSql>(
    `select ${IMAGE_COLS} from shop_images where id = $1 and shop_id = $2 limit 1`,
    [id, shopId],
  );
  return rows[0] ? mapImage(rows[0]) : null;
}

export async function shopImageBytes(
  q: NoteQuery,
  shopId: string,
  id: number,
  kind: "full" | "thumb",
): Promise<{ contentType: string; bytes: Buffer } | null> {
  const column = kind === "thumb" ? "thumb" : "data";
  const typeColumn = kind === "thumb" ? "thumb_type" : "content_type";
  const rows = await q.query<{ content_type: string; bytes: unknown }>(
    `select ${typeColumn} as content_type, ${column} as bytes from shop_images where id = $1 and shop_id = $2 limit 1`,
    [id, shopId],
  );
  const row = rows[0];
  if (!row) return null;
  const bytes = asBuffer(row.bytes);
  if (!bytes) return null;
  return { contentType: row.content_type || "image/jpeg", bytes };
}

function asBuffer(value: unknown): Buffer | null {
  if (value == null) return null;
  if (Buffer.isBuffer(value)) return value.length ? value : null;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string" && value.startsWith("\\x")) return Buffer.from(value.slice(2), "hex");
  return null;
}

export async function countLibraryImages(q: NoteQuery, shopId: string): Promise<number> {
  const rows = await q.query<{ n: number }>(
    `select count(*)::int as n from shop_images where shop_id = $1 and in_library = true`,
    [shopId],
  );
  return Number(rows[0]?.n) || 0;
}

export async function countOneOffImages(q: NoteQuery, shopId: string): Promise<number> {
  const rows = await q.query<{ n: number }>(
    `select count(*)::int as n from shop_images where shop_id = $1 and in_library = false`,
    [shopId],
  );
  return Number(rows[0]?.n) || 0;
}

export async function countEstimateImages(q: NoteQuery, shopId: string, projectId: number): Promise<number> {
  const rows = await q.query<{ n: number }>(
    `select count(distinct image_id)::int as n from (
       select image_id from estimate_note_attachments where shop_id = $1 and project_id = $2
       union
       select id from shop_images where shop_id = $1 and in_library = false and created_by <> ''
         and id in (
           select image_id from estimate_note_attachments where shop_id = $1 and project_id = $2
         )
     ) used`,
    [shopId, projectId],
  );
  return Number(rows[0]?.n) || 0;
}

export async function insertShopImage(
  q: NoteQuery,
  row: {
    shopId: string;
    name: string;
    tags: string;
    defaultSize: NoteImageSize;
    defaultCaption: string;
    contentType: string;
    byteSize: number;
    width: number;
    height: number;
    data: Buffer;
    thumb: Buffer;
    thumbType: string;
    inLibrary: boolean;
    createdBy: string;
  },
): Promise<number> {
  if (row.inLibrary) {
    const count = await countLibraryImages(q, row.shopId);
    if (!noteImageCountOk(count, NOTE_IMAGE_LIBRARY_MAX)) {
      throw new Error(`The library holds up to ${NOTE_IMAGE_LIBRARY_MAX} images.`);
    }
  }
  const made = await q.query<{ id: number }>(
    `insert into shop_images (
       shop_id, name, tags, default_size, default_caption, content_type, byte_size,
       width, height, data, thumb, thumb_type, in_library, created_by
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     returning id`,
    [
      row.shopId,
      row.name,
      row.tags,
      row.defaultSize,
      row.defaultCaption,
      row.contentType,
      row.byteSize,
      row.width,
      row.height,
      row.data,
      row.thumb,
      row.thumbType,
      row.inLibrary,
      row.createdBy,
    ],
  );
  const id = Number(made[0]?.id);
  if (!id) throw new Error("Could not store that image.");
  return id;
}

export async function deleteShopImage(q: NoteQuery, shopId: string, id: number): Promise<void> {
  const own = await shopImageFor(q, shopId, id);
  if (!own) throw new Error("That image is not in this shop.");
  const used = await q.query<{ n: number }>(
    `select count(*)::int as n from estimate_note_attachments where shop_id = $1 and image_id = $2`,
    [shopId, id],
  );
  if ((Number(used[0]?.n) || 0) > 0) throw new Error("That image is on an estimate. Remove it there first.");
  const sectionTable = await q.query<{ name: string | null }>(
    `select to_regclass('public.estimate_section_images')::text as name`,
  );
  if (sectionTable[0]?.name) {
    const onSection = await q.query<{ n: number }>(
      `select count(*)::int as n from estimate_section_images where shop_id = $1 and image_id = $2`,
      [shopId, id],
    );
    if ((Number(onSection[0]?.n) || 0) > 0) throw new Error("That image is on an estimate. Remove it there first.");
  }
  const token = `%[[img:${id}|%`;
  const noted = await q.query<{ n: number }>(
    `select count(*)::int as n
       from estimate_sections s
       join projects p on p.id = s.project_id
      where (p.user_id = $1 or p.user_id in (select user_id from employees where shop_id = $1))
        and (s.description like $2 or exists (
          select 1 from line_items li
           where li.project_id = p.id and coalesce(li.line_notes, '') like $2
        ))`,
    [shopId, token],
  );
  if ((Number(noted[0]?.n) || 0) > 0) throw new Error("That image is on an estimate. Remove it there first.");
  await q.query(`delete from shop_images where id = $1 and shop_id = $2`, [id, shopId]);
}

export async function updateShopImageMeta(
  q: NoteQuery,
  shopId: string,
  id: number,
  meta: { name: string; tags: string; defaultSize: NoteImageSize; defaultCaption: string; inLibrary?: boolean },
): Promise<void> {
  const own = await shopImageFor(q, shopId, id);
  if (!own) throw new Error("That image is not in this shop.");
  if (meta.inLibrary === true && !own.inLibrary) {
    const count = await countLibraryImages(q, shopId);
    if (!noteImageCountOk(count, NOTE_IMAGE_LIBRARY_MAX)) {
      throw new Error(`The library holds up to ${NOTE_IMAGE_LIBRARY_MAX} images.`);
    }
  }
  await q.query(
    `update shop_images
        set name = $3, tags = $4, default_size = $5, default_caption = $6,
            in_library = coalesce($7, in_library)
      where id = $1 and shop_id = $2`,
    [id, shopId, meta.name, meta.tags, meta.defaultSize, meta.defaultCaption, meta.inLibrary ?? null],
  );
}

export async function listNoteAttachments(q: NoteQuery, shopId: string, projectId: number): Promise<NoteAttachmentRow[]> {
  const rows = await q.query<{
    id: number;
    section_id: number;
    image_id: number;
    caption: string;
    sort_order: number;
    name: string;
  }>(
    `select a.id, a.section_id, a.image_id, a.caption, a.sort_order, i.name
       from estimate_note_attachments a
       join shop_images i on i.id = a.image_id and i.shop_id = a.shop_id
      where a.shop_id = $1 and a.project_id = $2
      order by a.section_id, a.sort_order, a.id`,
    [shopId, projectId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    sectionId: Number(row.section_id),
    imageId: Number(row.image_id),
    caption: row.caption ?? "",
    sortOrder: Number(row.sort_order) || 0,
    name: row.name,
  }));
}

export async function addNoteAttachment(
  q: NoteQuery,
  row: { shopId: string; projectId: number; sectionId: number; imageId: number; caption: string },
): Promise<number> {
  const image = await shopImageFor(q, row.shopId, row.imageId);
  if (!image) throw new Error("That image is not in this shop.");
  const count = await countEstimateImages(q, row.shopId, row.projectId);
  const already = await q.query<{ n: number }>(
    `select count(*)::int as n from estimate_note_attachments
      where shop_id = $1 and project_id = $2 and image_id = $3`,
    [row.shopId, row.projectId, row.imageId],
  );
  if ((Number(already[0]?.n) || 0) === 0 && !noteImageCountOk(count, NOTE_IMAGE_ESTIMATE_MAX)) {
    throw new Error(`An estimate holds up to ${NOTE_IMAGE_ESTIMATE_MAX} images.`);
  }
  const made = await q.query<{ id: number }>(
    `insert into estimate_note_attachments (shop_id, project_id, section_id, image_id, caption, sort_order)
     values ($1, $2, $3, $4, $5,
       coalesce((select max(sort_order) + 1 from estimate_note_attachments where project_id = $2 and section_id = $3), 0))
     returning id`,
    [row.shopId, row.projectId, row.sectionId, row.imageId, row.caption],
  );
  return Number(made[0]?.id);
}

export async function removeNoteAttachment(q: NoteQuery, shopId: string, projectId: number, id: number): Promise<void> {
  const rows = await q.query<{ id: number }>(
    `delete from estimate_note_attachments where id = $1 and shop_id = $2 and project_id = $3 returning id`,
    [id, shopId, projectId],
  );
  if (!rows[0]) throw new Error("That attachment is not on this estimate.");
}

type MoveRow = {
  status: string;
  bid_state: string | null;
  section_id: number;
  description: string;
  proposal_notes: boolean | null;
  line_id: number;
  line_notes: string | null;
  line_description: string;
  purchased: boolean;
};

export async function applyMoveLineNote(
  q: NoteQuery,
  input: { userId: string; projectId: number; sectionId: number; lineId: number },
): Promise<{ movedText: string; sectionNotes: string }> {
  const rows = await q.query<MoveRow>(
    `select p.status, p.bid_state, s.id as section_id, s.description, s.proposal_notes,
            li.id as line_id, li.line_notes, li.description as line_description, li.purchased
       from projects p
       join estimate_sections s on s.project_id = p.id and s.id = $3
       join line_items li on li.project_id = p.id and li.id = $4 and li.estimate_section_id = s.id
      where p.id = $1 and p.user_id = $2
      limit 1`,
    [input.projectId, input.userId, input.sectionId, input.lineId],
  );
  const row = rows[0];
  if (!row) throw new Error("That line is not in this section.");
  assertProposalEditable(row.status, row.bid_state);
  if (row.purchased) throw new Error("That line is purchased and stays as it is.");
  const plan = planMoveLineNote({
    sectionNotes: row.description ?? "",
    lineNotes: row.line_notes ?? "",
    lineDescription: row.line_description ?? "",
  });
  if ("error" in plan) throw new Error(plan.error);
  if (plan.sectionNotes.length > SECTION_DESCRIPTION_MAX) {
    throw new Error(`Section notes stop at ${SECTION_DESCRIPTION_MAX} characters.`);
  }
  await q.query(
    `update estimate_sections
        set description = $4, proposal_notes = true
      where id = $1 and project_id = $2 and user_id = $3`,
    [input.sectionId, input.projectId, input.userId, plan.sectionNotes],
  );
  if (plan.moved === "notes") {
    await q.query(
      `update line_items set line_notes = ''
        where id = $1 and project_id = $2 and user_id = $3 and purchased = false`,
      [input.lineId, input.projectId, input.userId],
    );
  } else {
    await q.query(
      `update line_items set description = ''
        where id = $1 and project_id = $2 and user_id = $3 and purchased = false`,
      [input.lineId, input.projectId, input.userId],
    );
  }
  return { movedText: plan.movedText, sectionNotes: plan.sectionNotes };
}
