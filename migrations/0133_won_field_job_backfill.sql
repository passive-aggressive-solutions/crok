-- Won used to store a job number and leave the field job unopened.
-- Estimates already marked won, with that job number saved (the original
-- estimate number is still on the row), get a field job for the number they
-- already have. Nothing is renumbered. Running this again changes nothing.

do $$
declare
  n int;
  opened int;
begin
  if to_regclass('public.projects') is null or to_regclass('public.field_jobs') is null then
    raise notice 'won field job backfill skipped: tables missing';
    return;
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'projects' and column_name = 'estimate_number'
  ) then
    raise notice 'won field job backfill skipped: estimate_number is not on projects';
    return;
  end if;

  create temp table _crok_0133_cand on commit drop as
  select p.id,
         p.user_id,
         p.number as job_number,
         btrim(p.estimate_number) as estimate_number,
         coalesce(p.name, '') as name,
         coalesce(p.client, '') as client,
         coalesce(
           (select e.shop_id from employees e
             where e.user_id = p.user_id and nullif(btrim(e.shop_id), '') is not null
             order by e.id
             limit 1),
           nullif(btrim(p.user_id), '')
         ) as shop_id,
         case
           when to_regclass('public.estimate_revisions') is null then 0
           else coalesce((
             select r.rev from estimate_revisions r
              where r.project_id = p.id
              order by case when r.status = 'purchased' then 0 else 1 end, r.rev desc
              limit 1
           ), 0)
         end as source_rev
    from projects p
   where p.status = 'won'
     and nullif(btrim(p.estimate_number), '') is not null
     and nullif(btrim(p.number), '') is not null
     and coalesce(
           (select e.shop_id from employees e
             where e.user_id = p.user_id and nullif(btrim(e.shop_id), '') is not null
             order by e.id
             limit 1),
           nullif(btrim(p.user_id), '')
         ) is not null
     and not exists (
       select 1 from field_jobs j
        where j.number = p.number
          and coalesce(nullif(btrim(j.shop_id), ''), j.user_id) = coalesce(
                (select e.shop_id from employees e
                  where e.user_id = p.user_id and nullif(btrim(e.shop_id), '') is not null
                order by e.id
                limit 1),
                nullif(btrim(p.user_id), '')
              )
     )
     and not exists (
       select 1 from field_jobs j
        where j.source_ref = btrim(p.estimate_number)
          and coalesce(nullif(btrim(j.shop_id), ''), j.user_id) = coalesce(
                (select e.shop_id from employees e
                  where e.user_id = p.user_id and nullif(btrim(e.shop_id), '') is not null
                order by e.id
                limit 1),
                nullif(btrim(p.user_id), '')
              )
     );

  select count(*) into n from _crok_0133_cand;
  raise notice 'won estimates with a job number and no field job: %', n;

  create temp table _crok_0133_new (id int) on commit drop;

  with ins as (
    insert into field_jobs (
      user_id, number, name, client, industry, source_ref, source_rev, snapshot, year, shop_id, source_project_id
    )
    select c.user_id,
           c.job_number,
           c.name,
           c.client,
           'General',
           c.estimate_number,
           c.source_rev,
           '{}',
           extract(year from (now() at time zone 'America/New_York'))::int,
           c.shop_id,
           c.id
      from _crok_0133_cand c
    on conflict do nothing
    returning id
  )
  insert into _crok_0133_new select id from ins;

  select count(*) into opened from _crok_0133_new;
  raise notice 'won field jobs opened: %', opened;

  if to_regclass('public.field_folders') is not null then
    insert into field_folders (job_id, name, locked)
    select n.id, f.name, f.locked
      from _crok_0133_new n
      cross join (values
        ('Contract', true),
        ('Drawings', true),
        ('Photos', true),
        ('Correspondence', true),
        ('Safety', true),
        ('From storage', true),
        ('Daily reports', true),
        ('RFIs', false),
        ('Closeout', false)
      ) as f(name, locked);
  end if;

  if to_regclass('public.field_my_jobs') is not null then
    insert into field_my_jobs (user_id, job_id)
    select j.user_id, n.id
      from _crok_0133_new n
      join field_jobs j on j.id = n.id
    on conflict do nothing;
  end if;

  if to_regclass('public.job_cost_codes') is not null then
    insert into job_cost_codes (field_job_id, code, description, sort_order, created_by)
    select j.id, c.code, c.description, c.sort_order, j.user_id
      from _crok_0133_new n
      join field_jobs j on j.id = n.id
      join lateral (
        select code, description, sort_order::double precision as sort_order
          from industry_cost_codes
         where to_regclass('public.industry_cost_codes') is not null
           and shop_id = j.shop_id
           and industry = 'General'
           and exists (
             select 1 from industry_seed_custom s
              where s.shop_id = j.shop_id and s.industry = 'General' and s.kind = 'codes'
           )
        union all
        select d.code, d.description, d.sort_order::double precision
          from (values
            ('01-0000', 'General conditions', 1),
            ('02-4100', 'Demolition', 2),
            ('03-3000', 'Cast-in-place concrete', 3),
            ('06-1000', 'Rough carpentry', 4),
            ('07-5000', 'Membrane roofing', 5),
            ('08-1000', 'Doors and frames', 6),
            ('09-2900', 'Gypsum board', 7),
            ('09-9000', 'Painting and coating', 8),
            ('31-0000', 'Earthwork', 9)
          ) as d(code, description, sort_order)
         where not exists (
           select 1 from industry_seed_custom s
            where s.shop_id = j.shop_id and s.industry = 'General' and s.kind = 'codes'
         )
      ) c on true
    on conflict do nothing;
  end if;

  if to_regclass('public.field_files') is not null and to_regclass('public.field_folders') is not null then
    insert into field_files (job_id, folder_id, filename, body, size, created_by)
    select fo.job_id, fo.id, d.filename, d.body, char_length(d.body), j.user_id
      from _crok_0133_new n
      join field_jobs j on j.id = n.id
      join field_folders fo on fo.job_id = n.id and fo.parent_id is null
      join lateral (
        select folder, filename, body
          from industry_seed_docs
         where to_regclass('public.industry_seed_docs') is not null
           and shop_id = j.shop_id
           and industry = 'General'
           and exists (
             select 1 from industry_seed_custom s
              where s.shop_id = j.shop_id and s.industry = 'General' and s.kind = 'docs'
           )
        union all
        select d.folder, d.filename, d.body
          from (values
            ('Safety', 'job-hazard-analysis.txt', E'Job hazard analysis\n\nTask:\nHazards:\nControls:\nPPE:\nReviewed by / date:\n'),
            ('Daily reports', 'daily-report-template.txt', E'Daily report\n\nDate:\nWeather:\nCrew on site:\nWork completed:\nDeliveries:\nIssues / delays:\n'),
            ('Closeout', 'closeout-checklist.txt', E'Closeout checklist\n\n[ ] Punch list complete\n[ ] As-builts\n[ ] O&M manuals\n[ ] Warranties\n[ ] Final lien waivers\n')
          ) as d(folder, filename, body)
         where not exists (
           select 1 from industry_seed_custom s
            where s.shop_id = j.shop_id and s.industry = 'General' and s.kind = 'docs'
         )
      ) d on lower(fo.name) = lower(d.folder);
  end if;

  if to_regclass('public.industry_job_seeds') is not null then
    insert into industry_job_seeds (field_job_id, shop_id, industry, cost_codes, documents)
    select j.id,
           j.shop_id,
           'General',
           coalesce((select count(*) from job_cost_codes c where c.field_job_id = j.id), 0),
           coalesce((select count(*) from field_files f where f.job_id = j.id), 0)
      from _crok_0133_new n
      join field_jobs j on j.id = n.id
    on conflict do nothing;
  end if;
end $$;
