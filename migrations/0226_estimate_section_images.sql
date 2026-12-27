-- Section images, and the per-section switch that prints them.
-- print_images defaults off, including for sections already stored and for new ones.
-- The bytes stay in shop_images. This table is the section's ordered list.
-- 0174 creates estimate_sections. 0222 creates shop_images. A check that
-- applies later files first must not fail here. A normal apply already has both.
-- 0156 is reserved. 0178 is unused. 0225 is the estimate bid due date. This is 0226.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  alter table estimate_sections add column if not exists print_images boolean not null default false;
end $$;

do $$
begin
  if to_regclass('public.projects') is null
     or to_regclass('public.estimate_sections') is null
     or to_regclass('public.shop_images') is null then
    return;
  end if;
  create table if not exists estimate_section_images (
    id bigserial primary key,
    shop_id text not null,
    project_id integer not null references projects (id) on delete cascade,
    section_id integer not null references estimate_sections (id) on delete cascade,
    image_id bigint not null references shop_images (id) on delete restrict,
    sort_order integer not null default 0,
    created_at timestamptz not null default now()
  );
  create index if not exists estimate_section_images_section_idx
    on estimate_section_images (shop_id, project_id, section_id, sort_order, id);
end $$;
