-- Banners. A scheduled notice for an audience. A timesheet rule shows only to
-- people who have not entered time for the chosen week. Mutes are per person:
-- a sender, or a notice type. Every banner can be muted.

create table if not exists banner (
  id bigserial primary key,
  shop_id text not null,
  message text not null,
  severity text not null,
  audience text not null,
  audience_role text not null default '',
  audience_department text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_by text not null,
  created_name text not null default '',
  notice_type text not null default 'general',
  rule text not null default '',
  week_start date,
  created_at timestamptz not null default now(),
  check (severity in ('info', 'warning', 'critical')),
  check (audience in ('all', 'role', 'department', 'people')),
  check (notice_type in ('general', 'timesheet')),
  check (rule in ('', 'timesheet')),
  check (ends_at > starts_at)
);

create index if not exists banner_shop_idx on banner (shop_id, starts_at);

create table if not exists banner_person (
  banner_id bigint not null references banner (id) on delete cascade,
  user_id text not null,
  primary key (banner_id, user_id)
);

create table if not exists banner_mute (
  shop_id text not null,
  user_id text not null,
  kind text not null,
  mute_key text not null,
  primary key (shop_id, user_id, kind, mute_key),
  check (kind in ('sender', 'type'))
);

-- New modules start at edit for people already in the shop, and on each role's
-- saved defaults, so the role menu can still turn them off later.
insert into employee_access (employee_id, module_id, access)
select e.id, m.module_id, 'edit'
from employees e
cross join (values ('surveys'), ('banners')) as m(module_id)
where not exists (
  select 1 from employee_access a
  where a.employee_id = e.id and a.module_id = m.module_id
);

do $$
declare
  r record;
  j jsonb;
begin
  if to_regclass('shop_roles') is null then
    return;
  end if;
  for r in select id, defaults from shop_roles loop
    begin
      j := r.defaults::jsonb;
      if jsonb_typeof(j) = 'object' then
        if not (j ? 'surveys') then
          j := j || jsonb_build_object('surveys', 'edit');
        end if;
        if not (j ? 'banners') then
          j := j || jsonb_build_object('banners', 'edit');
        end if;
        update shop_roles set defaults = j::text where id = r.id;
      end if;
    exception when others then
      null;
    end;
  end loop;
end $$;
