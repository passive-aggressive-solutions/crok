-- Section notes on the printed proposal, and the shop image library those notes use.
-- proposal_notes defaults off, including for sections already stored and for new ones.
-- A by-section blurb that already prints stays on description. The flag only leads
-- the itemized schedule when someone turns it on.
-- shop_images and estimate_note_attachments carry shop_id, so a company export
-- includes them with the other shop tables. Image bytes are bytea, the same
-- store as accreditation logos, and the export writes those bytes as files.
-- 0174 creates estimate_sections. A check that applies later files first
-- must not fail here. A normal apply already has the table.
-- 0156 is reserved. 0178 is unused. 0221 is the assembly MISC base refresh. This is 0222.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  alter table estimate_sections add column if not exists proposal_notes boolean not null default false;
end $$;

create table if not exists shop_images (
  id bigserial primary key,
  shop_id text not null,
  name text not null,
  tags text not null default '',
  default_size text not null default 'medium'
    check (default_size in ('small', 'medium', 'full')),
  default_caption text not null default '',
  content_type text not null,
  byte_size integer not null,
  width integer not null,
  height integer not null,
  data bytea not null,
  thumb bytea not null,
  thumb_type text not null default 'image/jpeg',
  in_library boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists shop_images_shop_idx
  on shop_images (shop_id, in_library, lower(name));

do $$
begin
  if to_regclass('public.projects') is null or to_regclass('public.estimate_sections') is null or to_regclass('public.shop_images') is null then
    return;
  end if;
  create table if not exists estimate_note_attachments (
    id bigserial primary key,
    shop_id text not null,
    project_id integer not null references projects (id) on delete cascade,
    section_id integer not null references estimate_sections (id) on delete cascade,
    image_id bigint not null references shop_images (id) on delete restrict,
    caption text not null default '',
    sort_order integer not null default 0,
    created_at timestamptz not null default now()
  );
  create index if not exists estimate_note_attachments_project_idx
    on estimate_note_attachments (shop_id, project_id, section_id, sort_order, id);
end $$;
