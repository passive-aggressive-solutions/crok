-- Admin-defined storage pockets (Estimating, Engineering, Jobs, Accounting, …).
create table if not exists vault_pockets (
  id serial primary key,
  slug text not null unique,
  label text not null,
  sort_order int not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now()
);

alter table vault_files add column if not exists pocket_id int references vault_pockets(id);

insert into vault_pockets (slug, label, sort_order) values
  ('estimating', 'Estimating', 10),
  ('engineering', 'Engineering', 20),
  ('jobs', 'Jobs', 30),
  ('accounting', 'Accounting', 40)
on conflict (slug) do nothing;
