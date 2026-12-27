-- Contract review rows. One row per published revision.
-- A published estimate with no estimate sign-off gets a review here.
-- An approved or rejected sign-off is left as it is. Accept still honors those rows.
-- This file does not insert shop roles and does not write estimate_signoffs.
-- 0156 is reserved. 0178 is unused. 0204 is contract review settings. This is 0205.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists contract_reviews (
  id serial primary key,
  shop_id text not null,
  project_id int not null references projects(id) on delete cascade,
  revision_id int not null references estimate_revisions(id) on delete cascade,
  status text not null default 'open',
  amount double precision not null default 0,
  eng_inhouse_hours double precision not null default 0,
  eng_onsite_hours double precision not null default 0,
  shop_hours double precision not null default 0,
  proposal_number text not null default '',
  project_name text not null default '',
  customer_name text not null default '',
  scope text not null default 'new_job',
  answers jsonb not null default '{}'::jsonb,
  bid_due date,
  engineering_on date,
  install_on date,
  shop_est_on date,
  credit_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (revision_id),
  constraint contract_reviews_status_chk check (status in ('open', 'locked', 'void')),
  constraint contract_reviews_scope_chk check (scope = 'new_job')
);

create index if not exists contract_reviews_project_idx on contract_reviews (project_id);
create index if not exists contract_reviews_shop_idx on contract_reviews (shop_id);

-- Pending published revisions only. A shop that turned contract review off is skipped.
-- Hours are EN + EN OT, SU/DB + SU/DB OT, and SH + shop wire. Standby hours are left out.
do $pending$
declare
  has_hours boolean;
begin
  if to_regclass('public.estimate_revisions') is null or to_regclass('public.projects') is null then
    return;
  end if;
  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'line_items'
       and column_name in ('eng_hours', 'eng_ot_hours', 'su_db_hours', 'su_db_ot_hours', 'shop_hours', 'shop_wire_hours')
     group by table_name
    having count(*) = 6
  ) into has_hours;

  if has_hours then
    insert into contract_reviews (
      shop_id, project_id, revision_id, amount, eng_inhouse_hours, eng_onsite_hours, shop_hours,
      proposal_number, project_name, customer_name
    )
    select shop.shop_id, r.project_id, r.id, r.baseline,
           coalesce(h.eng, 0), coalesce(h.field, 0), coalesce(h.shop, 0),
           p.number, p.name, p.client
      from estimate_revisions r
      join projects p on p.id = r.project_id
      left join estimate_signoffs s on s.revision_id = r.id
      left join lateral (
        select coalesce(sum(li.qty * (coalesce(li.eng_hours, 0) + coalesce(li.eng_ot_hours, 0))), 0) as eng,
               coalesce(sum(li.qty * (coalesce(li.su_db_hours, 0) + coalesce(li.su_db_ot_hours, 0))), 0) as field,
               coalesce(sum(li.qty * (coalesce(li.shop_hours, 0) + coalesce(li.shop_wire_hours, 0))), 0) as shop
          from line_items li
         where li.project_id = p.id
      ) h on true
      join lateral (
        select coalesce(
          (select btrim(e.shop_id) from employees e
            where e.user_id = p.user_id and btrim(coalesce(e.shop_id, '')) <> ''
            order by e.id limit 1),
          p.user_id
        ) as shop_id
      ) shop on true
     where p.status = 'estimate' and r.status = 'published' and s.id is null
       and r.rev = (select max(x.rev) from estimate_revisions x where x.project_id = r.project_id)
       and coalesce(
         (select required from contract_review_settings where shop_id = shop.shop_id),
         (select required from contract_review_settings where shop_id = '*'),
         true
       ) = true
       and not exists (select 1 from contract_reviews c where c.revision_id = r.id);
  else
    insert into contract_reviews (
      shop_id, project_id, revision_id, amount, proposal_number, project_name, customer_name
    )
    select shop.shop_id, r.project_id, r.id, r.baseline, p.number, p.name, p.client
      from estimate_revisions r
      join projects p on p.id = r.project_id
      left join estimate_signoffs s on s.revision_id = r.id
      join lateral (
        select coalesce(
          (select btrim(e.shop_id) from employees e
            where e.user_id = p.user_id and btrim(coalesce(e.shop_id, '')) <> ''
            order by e.id limit 1),
          p.user_id
        ) as shop_id
      ) shop on true
     where p.status = 'estimate' and r.status = 'published' and s.id is null
       and r.rev = (select max(x.rev) from estimate_revisions x where x.project_id = r.project_id)
       and coalesce(
         (select required from contract_review_settings where shop_id = shop.shop_id),
         (select required from contract_review_settings where shop_id = '*'),
         true
       ) = true
       and not exists (select 1 from contract_reviews c where c.revision_id = r.id);
  end if;
end
$pending$;
