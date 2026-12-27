-- Chat images and drawing-page descriptions.
-- Image bytes are sealed in the app. These tables have no prompt and no answer column.
-- Drawing text, once written, lives in ai_chunks under the source document's label.
-- The library tables exist from 0119. Chat tests may apply this file before that,
-- so the library alters wait until those tables are present.

do $$
begin
  if to_regclass('public.ai_shop_settings') is not null then
    alter table ai_shop_settings add column if not exists drawings_enabled boolean not null default false;
  end if;
  if to_regclass('public.ai_folders') is not null then
    alter table ai_folders add column if not exists drawings_enabled boolean not null default false;
  end if;
end $$;

do $$
begin
  if to_regclass('public.ai_threads') is not null
     and to_regclass('public.ai_message_images') is null then
    create table ai_message_images (
      id bigserial primary key,
      shop_id text not null,
      user_id text not null,
      thread_id uuid not null references ai_threads(id) on delete cascade,
      message_id bigint references ai_messages(id) on delete cascade,
      mime text not null,
      ordinal int not null default 0,
      bytes_sealed text not null,
      created_at timestamptz not null default now(),
      check (mime in ('image/png', 'image/jpeg', 'image/webp'))
    );
    create index ai_message_images_owner_idx on ai_message_images (shop_id, user_id, thread_id);
  end if;
end $$;

do $$
begin
  if to_regclass('public.ai_message_images') is not null then
    execute 'alter table ai_message_images enable row level security';
    execute 'alter table ai_message_images force row level security';
    execute 'drop policy if exists ai_message_images_owner on ai_message_images';
    execute $policy$
      create policy ai_message_images_owner on ai_message_images
        using (
          shop_id = current_setting('crok.shop_id', true)
          and user_id = current_setting('crok.user_id', true)
        )
        with check (
          shop_id = current_setting('crok.shop_id', true)
          and user_id = current_setting('crok.user_id', true)
        )
    $policy$;
  end if;
end $$;

do $$
begin
  if to_regclass('public.ai_documents') is not null
     and to_regclass('public.ai_drawing_pages') is null then
    create table ai_drawing_pages (
      id bigserial primary key,
      shop_id text not null,
      document_id bigint not null references ai_documents(id) on delete cascade,
      page_no int not null,
      status text not null,
      model_id text not null default '',
      elapsed_ms int,
      error text not null default '',
      image_sealed text not null default '',
      created_at timestamptz not null default now(),
      unique (document_id, page_no),
      check (status in ('queued', 'done', 'failed')),
      check (page_no >= 1),
      check (char_length(error) <= 200)
    );
    create index ai_drawing_pages_shop_idx on ai_drawing_pages (shop_id, status, id);
  end if;
end $$;

do $$
begin
  if to_regclass('public.ai_drawing_pages') is not null then
    execute 'alter table ai_drawing_pages enable row level security';
    execute 'alter table ai_drawing_pages force row level security';
    execute 'drop policy if exists ai_drawing_pages_shop on ai_drawing_pages';
    execute $policy$
      create policy ai_drawing_pages_shop on ai_drawing_pages
        using (shop_id = current_setting('crok.shop_id', true))
        with check (shop_id = current_setting('crok.shop_id', true))
    $policy$;
  end if;
end $$;
