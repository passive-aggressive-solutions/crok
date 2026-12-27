-- Accreditation logos (ISO 9001, safety, trade certs) on printed / PDF estimates.
-- Library is per shop and managed by Owner / Admin only (enforced in src/lib/accreditation.ts).
-- Image bytes live on disk under data/accreditation (like data/logos); the row keeps the key.
-- Estimates keep an optional override: accred_logo_ids (JSON id list) and accred_placement.
-- NULL on either means "follow the admin default". Additive and idempotent.

create table if not exists accreditation_logos (
  id serial primary key,
  shop_id text not null,
  name text not null,
  content_type text not null,
  storage_key text not null,
  byte_size int not null default 0,
  sort_order int not null default 0,
  is_default boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists accreditation_logos_shop_idx on accreditation_logos (shop_id, sort_order);

create table if not exists accreditation_prefs (
  shop_id text primary key,
  placement text not null default 'footer' check (placement in ('header', 'footer')),
  updated_at timestamptz not null default now()
);

do $$
begin
  if to_regclass('projects') is not null then
    alter table projects add column if not exists accred_logo_ids text;
    alter table projects add column if not exists accred_placement text;
  end if;
end $$;
