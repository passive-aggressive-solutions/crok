-- Requested signers on a contract review, and one spelling for tier role keys.
-- Shop roles keep hyphen slugs (business-manager). Tiers store underscores
-- (business_manager). Matching still folds either spelling. This pass rewrites
-- keys that were saved with a hyphen, a space, or the short operations alias.
-- 0156 is reserved. 0178 is unused. 0219 is the assembly block zero mode. This is 0220.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table contract_reviews add column if not exists sig1_user_id text;
alter table contract_reviews add column if not exists sig2_user_id text;

update contract_review_tiers as t
   set sig1_roles = next.sig1,
       sig2_roles = next.sig2
  from (
    select id,
           (
             select coalesce(jsonb_agg(key order by key), '[]'::jsonb)
               from (
                 select distinct case
                   when folded = 'dir_of_operations' then 'director_of_operations'
                   else folded
                 end as key
                   from (
                     select regexp_replace(lower(btrim(value)), '[\s.\-]+', '_', 'g') as folded
                       from jsonb_array_elements_text(src.sig1_roles) as value
                   ) raw
                  where folded <> ''
               ) mapped
           ) as sig1,
           (
             select coalesce(jsonb_agg(key order by key), '[]'::jsonb)
               from (
                 select distinct case
                   when folded = 'dir_of_operations' then 'director_of_operations'
                   else folded
                 end as key
                   from (
                     select regexp_replace(lower(btrim(value)), '[\s.\-]+', '_', 'g') as folded
                       from jsonb_array_elements_text(src.sig2_roles) as value
                   ) raw
                  where folded <> ''
               ) mapped
           ) as sig2
      from contract_review_tiers src
  ) as next
 where t.id = next.id
   and (t.sig1_roles is distinct from next.sig1 or t.sig2_roles is distinct from next.sig2);
