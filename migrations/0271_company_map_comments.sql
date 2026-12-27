-- Company map favorite comments and thumbs. Additive only. Two new tables,
-- each shop scoped with forced row security. Nothing here reads or changes an
-- existing table. The star ratings in company_map_ratings stay as they are.
--
-- company_map_favorite_comments  Any number of comments per person per favorite.
--                      Removing a favorite removes its comments.
-- company_map_comment_votes  One thumb per person per comment: 1 is thumbs up,
--                      -1 is thumbs down. No row means no vote. Removing a
--                      comment removes its votes.
--
-- A person adds a comment only as themselves and votes only as themselves. The
-- app lets the author or a moderator (Owner, Admin, manager, developer) edit
-- or delete a comment, so those two policies are shop scoped, the same as the
-- favorites table.
--
-- 0156 is reserved. 0178 is unused. This file is 0271.
--
-- Down path: migrations/down/0271_company_map_comments.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists company_map_favorite_comments (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  favorite_id uuid not null references company_map_favorites (id) on delete cascade,
  user_id text not null,
  user_name text not null default '',
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_map_comment_body_len check (char_length(btrim(body)) between 1 and 1000)
);

create index if not exists company_map_comments_shop_idx
  on company_map_favorite_comments (shop_id, favorite_id, created_at);

create table if not exists company_map_comment_votes (
  shop_id text not null,
  comment_id uuid not null references company_map_favorite_comments (id) on delete cascade,
  user_id text not null,
  vote smallint not null,
  updated_at timestamptz not null default now(),
  primary key (comment_id, user_id),
  constraint company_map_comment_vote_chk check (vote in (-1, 1))
);

create index if not exists company_map_comment_votes_shop_idx on company_map_comment_votes (shop_id, comment_id);

alter table company_map_favorite_comments enable row level security;
alter table company_map_favorite_comments force row level security;
drop policy if exists company_map_comments_read on company_map_favorite_comments;
create policy company_map_comments_read on company_map_favorite_comments
  for select
  using (shop_id = current_setting('crok.shop_id', true));
drop policy if exists company_map_comments_insert on company_map_favorite_comments;
create policy company_map_comments_insert on company_map_favorite_comments
  for insert
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
drop policy if exists company_map_comments_update on company_map_favorite_comments;
create policy company_map_comments_update on company_map_favorite_comments
  for update
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
drop policy if exists company_map_comments_delete on company_map_favorite_comments;
create policy company_map_comments_delete on company_map_favorite_comments
  for delete
  using (shop_id = current_setting('crok.shop_id', true));

alter table company_map_comment_votes enable row level security;
alter table company_map_comment_votes force row level security;
drop policy if exists company_map_votes_read on company_map_comment_votes;
create policy company_map_votes_read on company_map_comment_votes
  for select
  using (shop_id = current_setting('crok.shop_id', true));
drop policy if exists company_map_votes_insert on company_map_comment_votes;
create policy company_map_votes_insert on company_map_comment_votes
  for insert
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
drop policy if exists company_map_votes_update on company_map_comment_votes;
create policy company_map_votes_update on company_map_comment_votes
  for update
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
drop policy if exists company_map_votes_delete on company_map_comment_votes;
create policy company_map_votes_delete on company_map_comment_votes
  for delete
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
