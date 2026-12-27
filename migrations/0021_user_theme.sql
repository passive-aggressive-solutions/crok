create table if not exists user_theme (
  user_id text primary key,
  slot text not null default '1',
  custom text not null default '{}'
);
