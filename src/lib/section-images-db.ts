/**
 * Ordered images on an estimate section. Bytes stay in shop_images.
 * Every read and write takes the caller's shop id.
 */
import type { NoteQuery } from "./note-images-db.ts";

export type SectionImageRow = {
  id: number;
  sectionId: number;
  imageId: number;
  name: string;
  sortOrder: number;
  width: number;
  height: number;
};

type ImageSql = {
  id: number;
  section_id: number;
  image_id: number;
  name: string;
  sort_order: number;
  width: number;
  height: number;
};

function mapRow(row: ImageSql): SectionImageRow {
  return {
    id: Number(row.id),
    sectionId: Number(row.section_id),
    imageId: Number(row.image_id),
    name: row.name,
    sortOrder: Number(row.sort_order) || 0,
    width: Number(row.width) || 0,
    height: Number(row.height) || 0,
  };
}

export async function sectionImageTable(q: NoteQuery): Promise<boolean> {
  const rows = await q.query<{ name: string | null }>(
    `select to_regclass('public.estimate_section_images')::text as name`,
  );
  return Boolean(rows[0]?.name);
}

/** Every section image on one estimate. Publish freezes this list into the snapshot. */
export async function listProjectSectionImageRows(q: NoteQuery, projectId: number): Promise<SectionImageRow[]> {
  if (!(await sectionImageTable(q))) return [];
  const rows = await q.query<ImageSql>(
    `select a.id, a.section_id, a.image_id, a.sort_order, i.name, i.width, i.height
       from estimate_section_images a
       join shop_images i on i.id = a.image_id and i.shop_id = a.shop_id
      where a.project_id = $1
      order by a.section_id, a.sort_order, a.id`,
    [projectId],
  );
  return rows.map(mapRow);
}

export async function listSectionImageRows(q: NoteQuery, shopId: string, projectId: number): Promise<SectionImageRow[]> {
  if (!(await sectionImageTable(q))) return [];
  const rows = await q.query<ImageSql>(
    `select a.id, a.section_id, a.image_id, a.sort_order, i.name, i.width, i.height
       from estimate_section_images a
       join shop_images i on i.id = a.image_id and i.shop_id = a.shop_id
      where a.shop_id = $1 and a.project_id = $2
      order by a.section_id, a.sort_order, a.id`,
    [shopId, projectId],
  );
  return rows.map(mapRow);
}

export async function countSectionImages(q: NoteQuery, shopId: string, projectId: number): Promise<number> {
  if (!(await sectionImageTable(q))) return 0;
  const rows = await q.query<{ n: number }>(
    `select count(*)::int as n from estimate_section_images where shop_id = $1 and project_id = $2`,
    [shopId, projectId],
  );
  return Number(rows[0]?.n) || 0;
}

export async function insertSectionImage(
  q: NoteQuery,
  row: { shopId: string; projectId: number; sectionId: number; imageId: number },
): Promise<number> {
  const made = await q.query<{ id: number }>(
    `insert into estimate_section_images (shop_id, project_id, section_id, image_id, sort_order)
     values (
       $1, $2, $3, $4,
       coalesce((select max(sort_order) + 1 from estimate_section_images where project_id = $2 and section_id = $3), 0)
     )
     returning id`,
    [row.shopId, row.projectId, row.sectionId, row.imageId],
  );
  const id = Number(made[0]?.id);
  if (!id) throw new Error("Could not attach that image.");
  return id;
}

export async function removeSectionImageRow(
  q: NoteQuery,
  shopId: string,
  projectId: number,
  id: number,
): Promise<{ imageId: number } | null> {
  const rows = await q.query<{ image_id: number }>(
    `delete from estimate_section_images
      where id = $1 and shop_id = $2 and project_id = $3
      returning image_id`,
    [id, shopId, projectId],
  );
  const imageId = Number(rows[0]?.image_id);
  return imageId > 0 ? { imageId } : null;
}

export async function orderSectionImages(
  q: NoteQuery,
  shopId: string,
  projectId: number,
  sectionId: number,
  ids: readonly number[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += 1) {
    await q.query(
      `update estimate_section_images set sort_order = $1
        where id = $2 and shop_id = $3 and project_id = $4 and section_id = $5`,
      [i, ids[i], shopId, projectId, sectionId],
    );
  }
}

/** Copy the ordered list onto another section. The shop image rows stay put. */
export async function copySectionImageLinks(
  q: NoteQuery,
  sourceProjectId: number,
  sourceSectionId: number,
  destProjectId: number,
  destSectionId: number,
): Promise<void> {
  if (!(await sectionImageTable(q))) return;
  await q.query(
    `insert into estimate_section_images (shop_id, project_id, section_id, image_id, sort_order)
     select shop_id, $1, $2, image_id, sort_order
       from estimate_section_images
      where project_id = $3 and section_id = $4
      order by sort_order, id`,
    [destProjectId, destSectionId, sourceProjectId, sourceSectionId],
  );
}
