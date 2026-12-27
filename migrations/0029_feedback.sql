-- Feedback board (Me page widget + /feedback): bug reports and feature ideas that
-- everyone in a shop can see and +1. Scoped by shop_id like report_defs.
--   kind: 'bug' | 'feature'
--   status: new -> planned / in_progress / done / wont_do / duplicate (admins only)
--   duplicate_of: the item this one was merged into (its votes were copied there)
-- feedback_votes: one +1 per user per item (the author's own vote is added on submit).
create table if not exists feedback_items (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  user_id text not null,
  author_name text not null default '',
  kind text not null check (kind in ('bug', 'feature')),
  body text not null check (char_length(body) between 1 and 1000),
  status text not null default 'new'
    check (status in ('new', 'planned', 'in_progress', 'done', 'wont_do', 'duplicate')),
  duplicate_of uuid references feedback_items (id) on delete set null,
  admin_note text not null default '' check (char_length(admin_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status_at timestamptz
);
create index if not exists feedback_items_shop_idx on feedback_items (shop_id, status, created_at desc);
create index if not exists feedback_items_user_idx on feedback_items (user_id, created_at desc);

create table if not exists feedback_votes (
  item_id uuid not null references feedback_items (id) on delete cascade,
  user_id text not null,
  created_at timestamptz not null default now(),
  primary key (item_id, user_id)
);
create index if not exists feedback_votes_user_idx on feedback_votes (user_id);
