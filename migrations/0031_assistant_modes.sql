-- Assistant help levels 0-10 become four modes: off / noob / novice / expert.
-- Additive and idempotent: adds assistant_prefs.mode (old level column kept for one
-- release so an older build still reads and writes), and a per-user, per-screen
-- assistant_seen table. The app creates the same shape lazily (ensureAssistant).
--
-- Mapping keeps what each user chose. A higher old number meant MORE help
-- (1 = Quiet, 10 = Verbose and the default), so:
--   0 -> off, 1-3 -> expert, 4-7 -> novice, 8-10 -> noob, no row -> noob.
create table if not exists assistant_prefs (
  user_id text not null,
  module_id text not null,
  level int not null default 10,
  primary key (user_id, module_id)
);

alter table assistant_prefs add column if not exists mode text;

update assistant_prefs set mode = case
    when level <= 0 then 'off'
    when level <= 3 then 'expert'
    when level <= 7 then 'novice'
    else 'noob'
  end
where mode is null;

alter table assistant_prefs alter column mode set default 'noob';
alter table assistant_prefs alter column level set default 10;
update assistant_prefs set mode = 'noob' where mode is null;
alter table assistant_prefs alter column mode set not null;

do $$
begin
  alter table assistant_prefs add constraint assistant_prefs_mode_chk
    check (mode in ('off', 'noob', 'novice', 'expert'));
exception when duplicate_object then null;
end $$;

-- Help is now keyed by the screens.ts module. Material, Assembly and Diagnostics
-- live in the estimate module; their old rows seed estimate when it has none.
insert into assistant_prefs (user_id, module_id, level, mode)
  select distinct on (user_id) user_id, 'estimate', level, mode
    from assistant_prefs
   where module_id in ('material', 'manufacture', 'diagnostics')
   order by user_id, case module_id when 'material' then 0 when 'manufacture' then 1 else 2 end
on conflict (user_id, module_id) do nothing;

-- Single-user shop (the owner, 2026-10-11): start on Noob everywhere.
update assistant_prefs set mode = 'noob', level = 10 where mode <> 'noob';

-- Per screen: greeting shown, tour finished or skipped, "don't show again here".
create table if not exists assistant_seen (
  user_id text not null,
  screen_id text not null,
  greeted_version int not null default 0,
  tour_version int not null default 0,
  hidden boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, screen_id)
);
