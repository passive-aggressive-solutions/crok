create table if not exists chat_prefs (
  user_id text primary key,
  show_active boolean not null default true,
  ring boolean not null default true,
  default_media text not null default 'video'
);
