-- Link Cubby. One cabinet per person per shop. Each item is a pointer
-- (title, url, type). Saving a link grants nothing.
-- 0254 and 0255 are claimed by open pull requests.
-- 0156 is reserved. 0178 is unused. This file is 0256.
--
-- Down path: migrations/down/0256_link_cubby.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists link_cubbies (
  shop_id text not null,
  user_id text not null,
  revision bigint not null default 0,
  theme text not null default 'walnut',
  menu_on boolean not null default true,
  drawers jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (shop_id, user_id),
  constraint link_cubbies_theme_chk check (theme in ('walnut', 'carbon')),
  constraint link_cubbies_drawers_chk check (jsonb_typeof(drawers) = 'array'),
  constraint link_cubbies_revision_chk check (revision >= 0)
);

create index if not exists link_cubbies_user_idx on link_cubbies (user_id);

alter table link_cubbies enable row level security;
alter table link_cubbies force row level security;
drop policy if exists link_cubbies_owner on link_cubbies;
create policy link_cubbies_owner on link_cubbies
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
